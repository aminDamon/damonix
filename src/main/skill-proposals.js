'use strict';

const fs = require('fs');
const path = require('path');
const catalog = require('./agent-catalog');
const InstallStore = require('./install-store');
const installer = require('./installer');
const { projectKey, scopedInstalled } = require('./agent-skills');
const skillsManager = require('./skills-manager');

function existingSkill({ ctx, projectPath, name, agent, shared }) {
  const profile = ctx.profileFor?.(agent);
  const tools = profile?.tools;
  if (Array.isArray(tools) && !tools.includes('Read') && !tools.includes('Bash')) return false;
  if (scopedInstalled(ctx.accountSkillsRoot, projectPath, ctx.agentSkillsDir, agent).some((s) => s.name.toLowerCase() === name)) return true;

  const provider = ctx.providerId;
  if (provider !== 'codex' && !(provider === 'claude' && profile?.skills)) return false;
  const projectSkills = projectPath && (provider === 'codex' || profile.project !== false);
  const items = shared || skillsManager.list({ home: ctx.home, projectPath }, { actor: 'user' });
  return items.some((s) => s.provider === provider && s.enabled && s.name.toLowerCase() === name &&
    (s.scope === 'user' || projectSkills));
}

function readSkillGaps(text) {
  const gaps = [];
  for (const [, json] of String(text || '').matchAll(/^[ \t]*SKILL_GAP:[ \t]*(\{[^\r\n]{1,1300}\})[ \t]*$/gm)) {
    try {
      const { name, impact, reason, manualWork } = JSON.parse(json);
      if (typeof name !== 'string' || !skillsManager.NAME_RE.test(name) ||
          !['blocked', 'optional', 'manual'].includes(impact) ||
          typeof reason !== 'string' || !reason.trim() ||
          (impact === 'manual' && (typeof manualWork !== 'string' || !manualWork.trim()))) continue;
      gaps.push({ name, impact, reason: reason.trim().slice(0, 400), manualWork: typeof manualWork === 'string' ? manualWork.trim().slice(0, 400) : '' });
    } catch { /* malformed work report */ }
    if (gaps.length >= 5) break;
  }
  return gaps;
}

function prepareSkill({ raw, gap, store, ctx, projectPath, targets, responsible }) {
  const name = typeof raw.name === 'string' ? raw.name.trim().toLowerCase() : '';
  const direct = !gap;
  const reject = (reason) => ({ note: direct ? `📦 Skill “${name || 'unnamed'}”: ${reason}.` : '' });
  try { skillsManager.assertName(name); } catch { return reject('a valid skill name is required'); }
  if (!projectPath) return reject('an active project is required');
  const requested = Array.isArray(raw.agents) ? raw.agents.slice(0, 12) : [];
  const agents = gap ? [gap.agent] : requested.length ? requested.filter((id) => targets.includes(id))
    : responsible.length ? responsible : targets.filter((id) => catalog.findSkill(id, name));
  if (!agents.length) return reject('specify the employee who should receive it');

  const sources = raw.source ? [raw] : Array.isArray(raw.sources) ? raw.sources.slice(0, 5) : [];
  const builtIn = Object.keys(catalog.AGENT_SKILLS).map((id) => catalog.findSkill(id, name)).find(Boolean);
  const candidates = [];
  const explicitSource = raw.source && InstallStore.parseSource(raw.source);
  if (builtIn?.bundled && !raw.source) return reject('it ships with Damonix: install it from the employee card (Skills tab)');
  if (builtIn && !builtIn.bundled && (!raw.source || (explicitSource?.canonical === builtIn.source &&
      (!raw.version || raw.version === builtIn.ref) && (!raw.subdir || raw.subdir === builtIn.subdir)))) {
    candidates.push({ source: builtIn.source, version: builtIn.ref, subdir: builtIn.subdir });
  }
  for (const source of sources) {
    const candidate = store.normalizeProposal({ ...source, kind: 'skill', name });
    if (!candidate?.version) continue;
    const { source: canonical, version, subdir } = candidate;
    if (candidates.some((c) => c.source === canonical && c.version === version && (!subdir || c.subdir === subdir))) continue;
    candidates.push({ source: canonical, version, subdir });
  }
  const history = store.skillProposalState(ctx.accountKey, name);
  const shared = skillsManager.list({ home: ctx.home, projectPath }, { actor: 'user' });
  const project = projectKey(projectPath);
  const choices = [];
  const reason = gap?.reason || (typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 400) : '');

  for (const agent of new Set(agents)) {
    if (!targets.includes(agent)) continue;
    const alreadyProject = existingSkill({ ctx, projectPath, name, agent, shared });
    const alreadyAccount = existingSkill({ ctx, projectPath: null, name, agent, shared });
    if (alreadyProject && (!direct || raw.scope !== 'account')) continue;
    for (const scope of ['agent-project', 'agent-account']) {
      if (scope === 'agent-project' ? alreadyProject : alreadyAccount) continue;
      const matches = (install) => install.scope === scope && install.agents?.[0] === agent &&
        (scope === 'agent-account' || projectKey(install.projectPath) === project);
      const hasRecord = (records) => records.some((r) => r.choices ? r.choices.some((c) => matches(c.install)) : matches(r));
      const alreadyOffered = !direct && scope === 'agent-project' && (hasRecord(history.declined) ||
        history.declined.some((r) => r.status === 'failed' && r.scope === 'agent-account' &&
          r.agents?.[0] === agent && projectKey(r.requestedProjectPath) === project));
      if (alreadyOffered || hasRecord(history.pending)) continue;
      for (const candidate of candidates) {
        const install = { kind: 'skill', name, ...candidate, agents: [agent], scope, projectPath: scope === 'agent-project' ? project : null };
        const trusted = isCatalogChoice(install, builtIn);
        const allowlisted = trusted || InstallStore.isAllowed(InstallStore.parseSource(install.source), history.allowlist);
        if (!direct && !allowlisted) continue;
        const target = path.join(installer.skillsRootFor(install, ctx), name);
        if (!fs.existsSync(target)) choices.push({ id: String(choices.length), install, allowlisted });
      }
    }
  }
  if (!choices.length || (!direct && !choices.some((c) => c.install.scope === 'agent-project'))) {
    return reject('no new option is available for the selected employee and project. Check existing installs, pending proposals and the source version');
  }
  return { proposal: { ...choices[0].install, requestedProjectPath: projectPath, choices, reason, manualWork: gap?.manualWork || '' } };
}

function isCatalogChoice(install, skill) {
  return !!skill && install.source === skill.source && install.version === skill.ref && install.subdir === skill.subdir;
}

function choiceManifest(install) {
  if (install.kind !== 'skill') return {};
  for (const agent of Object.keys(catalog.AGENT_SKILLS)) {
    const skill = catalog.findSkill(agent, install.name);
    if (isCatalogChoice(install, skill)) return { trustedSources: [skill.source], manifest: skill.manifest };
  }
  return {};
}

module.exports = { readSkillGaps, prepareSkill, choiceManifest, existingSkill };
