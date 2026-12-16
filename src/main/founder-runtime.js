'use strict';
/**
 * Founder mode runtime (main process): connects founder-store.js to the agent manager, the skill/MCP installers and the
 * orchestrator. index.js creates ONE runtime and hands `hooks(...)` to runPrompt for every prompt of a founder project.
 *
 *   hooks()      the `founder` option of runPrompt (orchestrator.js): registry sync, company context, staff ops +
 *                training, observing employee replies (LEARNED lines, stats), the reviewer employee.
 *   explain()    "Explain me" of the employee card: a one-off turn in a throw-away chat where the employee introduces
 *                itself (10-15 lines) from its role, tools, skills and what it has learned. Cached until it learns more.
 *   reflect()    the consolidation ("reflection") turn that rewrites aminDamon's project brief and cleans every memory.
 *                Runs in the background every few tasks (founder-store reflectionDue) or when the user asks for it.
 * One-off turns run in a separate chat id ("founder-tmp:<uuid>") that is killed afterwards, so they never touch the
 * context of a real chat.
 */
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { LIMITS, HEAVY_SKILLS, founderDefaults } = require('./founder-store');
const memory = require('./founder-memory');
const { reflectPrompt, explainPrompt } = require('./founder-prompts');
const { extractJsonObject, extractChanges } = require('./orchestrator');
const { parseChangedPaths } = require('./review-diff');
const os = require('os');
const connectors = require('./founder-connectors');
const { MCP_CONNECTORS } = require('../shared/constants');

const TMP_PREFIX = 'founder-tmp:';
// 3D template of a founder employee -> the built-in agent whose curated catalog skills fit the same kind of role.
const TEMPLATE_PEER = { engineer: 'coding', architect: 'flow', analyst: 'analyze', reviewer: 'reviewer', security: 'security', writer: 'docs', creative: 'video', marketer: 'marketing', researcher: 'analyze', operator: 'github', manager: 'flow', support: 'asking' };
// An employee saying it could not do part of the job for lack of a tool (proactive management: aminDamon must fix it).
const CAPABILITY_GAP_RE = /\b(?:bash|powershell|shell|terminal|command[s]?|web ?(?:search|fetch)|browser|tool)\b[^.\n]{0,40}\b(?:is |are )?(?:disabled|not available|unavailable|not allowed|missing|not enabled)\b|\b(?:can(?:no|')t|could(?: not|n't)|unable to|no way to)\s+(?:run|execute|access|fetch|browse|install|test|verify by running)\b/i;
const ONE_SHOT_TIMEOUT_MS = 180000;
const WRITE_OR_SHELL = ['Edit', 'Write', 'MultiEdit', 'Bash', 'PowerShell'];
const VERIFY_RE = /^[ \t]*\**VERIFY:\**[ \t]*(.+?)[ \t]*$/gim; // an employee's "VERIFY: <command>" line (employeeRules)

function createFounderRuntime({
  founders, // () => FounderStore of the signed-in account
  manager,
  agentCatalog,
  agentSkills,
  skillsRoot, // (projectPath) => folder that holds <employee>/<skill>/SKILL.md for this project
  installSkill, // async ({ projectPath, employee, skill }) => { ok, message }
  proposeMcp, // async ({ sessionId, taskId, projectPath, employee, proposal }) => { notes, installed }
  providerTools = () => ['Read', 'Grep', 'Glob'],
  providerModels = () => ({ models: [], efforts: ['low', 'medium', 'high'] }), // (providerId) => what aminDamon may pick from
  oneShotModel = () => null, // model for one-off turns (explain / reflect), null = provider default
  trash = async (p) => fs.rmSync(p, { recursive: true, force: true }),
  gate = () => {}, // throws when a paid one-off turn is not allowed right now (license)
  log = (...a) => console.warn('[founder]', ...a),
  homeDir = os.homedir(), // where ~/.claude.json (the user's connector registrations) lives
} = {}) {
  const reflecting = new Set(); // project keys with a reflection running
  const classicExplains = new Map(); // `${projectPath}::${agent}::${lang}` -> text (built-in agents, in memory only)

  /**
   * Cost policy (founder-store HEAVY_SKILLS): process-heavy skills already installed on an employee are taken off. The
   * folder is MOVED to <skillsRoot>/.retired/<employee>/ (reversible, never deleted; ".retired" can never be an employee
   * id). A folder that cannot be moved stays listed and is tried again on the next sync.
   */
  function retireHeavySkills(projectPath) {
    const fsStore = founders();
    for (const e of fsStore.employees(projectPath)) {
      for (const skill of (e.skills || []).filter((s) => HEAVY_SKILLS.has(s))) {
        try {
          const dir = path.join(skillsRoot(projectPath), e.id, skill);
          if (fs.existsSync(dir)) {
            const to = path.join(skillsRoot(projectPath), '.retired', e.id, `${skill}-${Date.now()}`);
            fs.mkdirSync(path.dirname(to), { recursive: true });
            fs.renameSync(dir, to);
          }
          fsStore.recordSkill(projectPath, e.id, skill, false);
          fsStore.note?.(projectPath, `Took the process-heavy skill “${skill}” off ${e.id} (cost policy; a short repo playbook replaces it).`);
        } catch (err) { log(`could not retire skill ${skill} of ${e.id}: ${err.message}`); }
      }
    }
  }

  /**
   * A per-route model/effort pick (an upgrade with its upgrade_reason) lasts for the task it was made for: at the start of
   * the next task every employee of this chat goes back to its hire default. aminDamon re-picks when the new task needs it.
   */
  // sessionId -> Map(employee id -> Set(taskId)): model/effort choices that came from aminDamon's route (orchestrator
  // applyPick). They are reset when the LAST task that made them ends (two tasks of one chat can run at once). A model
  // the user picked by hand in the chat's model picker is never recorded here, so it is never touched.
  const routePicks = new Map();
  function releaseRoutePicks(sessionId, taskId) {
    const byAgent = routePicks.get(sessionId);
    if (!byAgent) return;
    for (const [id, tasks] of [...byAgent]) {
      tasks.delete(taskId);
      if (tasks.size) continue;
      byAgent.delete(id);
      if (!manager.registry.dynamicDef(sessionId, id)?.founder) continue;
      try {
        manager.setModelChoice?.(sessionId, id, null);
        manager.setEffortChoice?.(sessionId, id, null);
      } catch { /* best effort */ }
    }
    if (!byAgent.size) routePicks.delete(sessionId);
  }

  /** Register this project's employees for one chat (and drop the ones that left or changed). */
  function syncSession(sessionId, projectPath) {
    try { retireHeavySkills(projectPath); } catch (err) { log(`skill policy failed: ${err.message}`); }
    const reg = manager.registry;
    const defs = founders().registryDefs(projectPath);
    const wanted = new Map(defs.map((d) => [d.id, d]));
    for (const id of reg.dynamicIds(sessionId)) {
      const cur = reg.dynamicDef(sessionId, id);
      const next = wanted.get(id);
      const same = next && cur.founder && cur.prompt === next.prompt.slice(0, 20000) && JSON.stringify(cur.tools) === JSON.stringify(next.tools)
        && (cur.model || null) === (next.model || null) && (cur.effort || null) === (next.effort || null)
        && JSON.stringify(cur.cabinet || null) === JSON.stringify(next.cabinet || null);
      if (same) { wanted.delete(id); continue; }
      // Per-route picks are sticky for the chat: a new hire default (or a leaver) must not stay shadowed by an old pick.
      if (cur.founder && (!next || (cur.model || null) !== (next.model || null))) manager.setModelChoice?.(sessionId, id, null);
      if (cur.founder && (!next || (cur.effort || null) !== (next.effort || null))) manager.setEffortChoice?.(sessionId, id, null);
      reg.unregister(sessionId, id);
      try { manager.resetAgent?.(sessionId, id); } catch { /* not running */ }
    }
    for (const def of wanted.values()) {
      try { reg.register(sessionId, def, { max: LIMITS.EMPLOYEES }); } catch (err) { log(`could not register ${def.id}: ${err.message}`); }
    }
  }

  /** Run file/installer side effects of applyOps. Returns notes for aminDamon. */
  async function runEffects(ctx, effects) {
    const notes = [];
    const { projectPath } = ctx;
    for (const fx of effects) {
      try {
        if (fx.type === 'skill_write') {
          const dir = path.join(skillsRoot(projectPath), fx.employee, fx.skill);
          fs.mkdirSync(dir, { recursive: true });
          const front = `---\nname: ${fx.skill}\ndescription: ${fx.description.replace(/\r?\n/g, ' ')}\n---\n\n`;
          fs.writeFileSync(path.join(dir, 'SKILL.md'), front + fx.body.trim() + '\n', 'utf8');
          founders().recordSkill(projectPath, fx.employee, fx.skill, true);
          notes.push(`skill "${fx.skill}" written for ${fx.employee}.`);
        } else if (fx.type === 'skill_install') {
          const res = await installSkill({ projectPath, employee: fx.employee, skill: fx.skill });
          if (res.ok) founders().recordSkill(projectPath, fx.employee, fx.skill, true);
          notes.push(`skill "${fx.skill}" for ${fx.employee}: ${res.ok ? (res.already ? 'already installed' : 'installed') : `failed — ${res.message}`}.`);
        } else if (fx.type === 'skill_remove') {
          const dir = path.join(skillsRoot(projectPath), fx.employee, fx.skill);
          if (fs.existsSync(dir)) await trash(dir);
          founders().recordSkill(projectPath, fx.employee, fx.skill, false);
          notes.push(`skill "${fx.skill}" removed from ${fx.employee}.`);
        } else if (fx.type === 'mcp_propose') {
          if (fx.userAction) founders().requestAction(projectPath, fx.userAction, fx.employee);
          const r = await (ctx.proposeMcp || proposeMcp)({ ...ctx, employee: fx.employee, proposal: fx.proposal });
          if (r.installed) founders().recordMcp(projectPath, fx.employee, r.name || fx.proposal.name);
          notes.push(...(r.notes || []));
        } else if (fx.type === 'connector_grant') {
          const c = MCP_CONNECTORS[fx.name];
          if (!connectors.registrationOf(homeDir, c)) {
            founders().requestAction(projectPath, `Connect ${c.label} once: open the video agent's profile -> MCP -> Connect ${c.label} (or run "claude mcp add --transport http --scope user ${c.name} ${c.url}" and log in with /mcp). Then tell aminDamon to grant it again.`, fx.employee);
            notes.push(`${c.name} for ${fx.employee}: not granted, the user has not connected ${c.label} yet (a user action was recorded).`);
          } else {
            founders().recordMcp(projectPath, fx.employee, c.name);
            // A running process was started without it: respawn on the next route so the tools are there.
            if (ctx.sessionId) {
              try {
                if (typeof manager.refreshAgentTools === 'function') manager.refreshAgentTools(ctx.sessionId, fx.employee); // keeps its conversation
                else manager.resetAgent?.(ctx.sessionId, fx.employee);
              } catch { /* not running */ }
            }
            notes.push(`${c.name} connected to ${fx.employee}: its tools are mcp__${c.name}__* (uses the user's own ${c.label} login and credits).`);
          }
        } else if (fx.type === 'employee_gone') {
          // its process stops at the next sync; skills stay on disk so a rehire gets them back
        }
      } catch (err) {
        notes.push(`${fx.type} for ${fx.employee}: ${err.message}`);
      }
    }
    return notes;
  }

  /** What each employee of this chat runs now, so aminDamon can keep it instead of picking again. */
  function currentSettings(sessionId, provider, models) {
    if (typeof manager.effectiveModel !== 'function' || typeof manager.effectiveEffort !== 'function') return '';
    const label = (model, effort) => `${model || 'default model'} / ${effort || 'default effort'}`;
    const lines = manager.registry.dynamicIds(sessionId).flatMap((id) => {
      const def = manager.registry.dynamicDef(sessionId, id);
      if (!def?.founder) return [];
      const now = label(manager.effectiveModel(sessionId, id), manager.effectiveEffort(sessionId, id));
      const otherProvider = def.model && (provider === 'codex' ? !models.includes(def.model) : /^gpt-/i.test(def.model));
      const hired = label(otherProvider ? founderDefaults(def, provider, models).model : def.model, def.effort);
      return [`- ${id}: ${now}${now === hired ? '' : ` (hire default: ${hired})`}`];
    });
    return lines.length ? `\n\nCURRENT model / effort per employee (kept when you omit them):\n${lines.join('\n')}` : '';
  }

  /** The `founder` option of runPrompt for one task. */
  function hooks({ sessionId, taskId, projectPath, providerId, proposeMcp: askMcp = null }) {
    const gaps = []; // capability gaps reported by employees during this task
    const api = {
      sync: () => syncSession(sessionId, projectPath),
      // aminDamon's route set this employee's model/effort for this task (orchestrator applyPick): it lasts for this task.
      routePicked: (agent) => {
        if (!routePicks.has(sessionId)) routePicks.set(sessionId, new Map());
        const byAgent = routePicks.get(sessionId);
        if (!byAgent.has(agent)) byAgent.set(agent, new Set());
        byAgent.get(agent).add(taskId);
      },
      // The task ended (orchestrator runPrompt, always): its per-route upgrades end with it (back to hire defaults).
      done: () => releaseRoutePicks(sessionId, taskId),
      context: () => {
        const block = founders().directorContext(projectPath);
        founders().markActionsSeen(projectPath);
        const { models = [], efforts = [] } = providerModels(providerId) || {};
        const keep = 'Omit "model"/"effort" on a route to keep the employee\'s current setting; set them only when this task justifies an upgrade (see Models and effort).';
        const pick = models.length
          ? `\n\nMODELS YOU MAY PICK (${providerId === 'codex' ? 'available catalog' : 'any of them, weakest first'}): ${models.join(providerId === 'codex' ? ', ' : ' < ')}. Efforts: ${efforts.join(' < ')}. ${keep}`
          : (efforts.length ? `\n\nEfforts you may pick: ${efforts.join(' < ')} (models: from the catalog you are given, if any). ${keep}` : '');
        const conn = providerId === 'codex' ? '' : `\n\nCONNECTORS (remote MCP servers; grant with {"op":"mcp_add","id":"<employee>","name":"<connector>","source":"connector"}):\n${connectors.statusLines(homeDir).join('\n')}`;
        return block + pick + conn + currentSettings(sessionId, providerId, models);
      },
      applyDecision: async (o) => {
        const fsStore = founders();
        const notes = [];
        const summary = [];
        let staffChanged = false;
        if (Array.isArray(o.staff) && o.staff.length) {
          const pm = providerModels(providerId) || {};
          const r = fsStore.applyOps(projectPath, o.staff, { provider: providerId, tools: providerTools(providerId), catalog: (n) => agentCatalog.anySkill(n), models: pm.models && pm.models.length ? pm.models : null, efforts: pm.efforts && pm.efforts.length ? pm.efforts : undefined });
          notes.push(...r.notes);
          summary.push(...r.summary);
          staffChanged = r.changed.hired.length + r.changed.fired.length + r.changed.edited.length > 0 || r.summary.length > 0;
          if (r.effects.length) notes.push(...await runEffects({ sessionId, taskId, projectPath, proposeMcp: askMcp }, r.effects));
          syncSession(sessionId, projectPath);
          if (!r.notes.length && r.summary.length) notes.push(`done: ${r.summary.length} change(s).`);
          // Proactive equipment: a new hire without any skill gets fitting catalog suggestions (the role's built-in
          // counterpart's curated list), so aminDamon can add them in his next reply.
          const equipped = new Set(o.staff.filter((x) => x && /^skill_(add|write)$/.test(String(x.op || ''))).map((x) => String(x.id || x.employee || '').toLowerCase()));
          for (const id of r.changed.hired) {
            if (equipped.has(id)) continue;
            const e = fsStore.employee(projectPath, id);
            const counterpart = TEMPLATE_PEER[e?.avatar?.template] || 'coding';
            const fit = (agentCatalog.skillsFor?.(counterpart) || []).map((x) => x.name).filter((n) => !HEAVY_SKILLS.has(n)).slice(0, 5);
            const verify = WRITE_OR_SHELL.some((t) => (e?.tools || []).includes(t)) ? ' For a role that changes code, a short skill_write playbook with the exact narrow verify commands of this repo is worth more than any catalog skill.' : '';
            if (fit.length || verify) notes.push(`${id} has no skills yet.${fit.length ? ` Catalog skills that fit this role: ${fit.join(', ')}. Add one only if it clearly helps the routine work (skill_add).` : ''}${verify}`);
          }
        }
        if (Array.isArray(o.learn) && o.learn.length) {
          const r = fsStore.learnDirector(projectPath, o.learn.slice(0, 8), taskId);
          if (r.added || r.reinforced) notes.push(`you learned ${r.added} new lesson(s)${r.reinforced ? `, reinforced ${r.reinforced}` : ''}.`);
          if (r.added) summary.push(`🧠 aminDamon learned ${r.added} new thing(s) about this project`);
        }
        if (o.coach && typeof o.coach === 'object' && !Array.isArray(o.coach)) {
          for (const [id, lessons] of Object.entries(o.coach).slice(0, 10)) {
            const r = fsStore.learnEmployee(projectPath, id, (Array.isArray(lessons) ? lessons : [lessons]).slice(0, 6), taskId);
            if (!r) { notes.push(`coach: no employee "${id}".`); continue; }
            if (r.added || r.reinforced) {
              notes.push(`coached ${id}: ${r.added} new, ${r.reinforced} reinforced.`);
              summary.push(`🎓 Coached **${id}**`);
            }
          }
        }
        return { notes, summary, staffChanged };
      },
      observe: (agent, text) => {
        const { text: cleaned, lessons } = memory.extractLearned(text);
        const gap = CAPABILITY_GAP_RE.exec(cleaned);
        if (gap) {
          const def = manager.registry.dynamicDef(sessionId, agent);
          gaps.push(`${agent} reported it could not do part of the job ("${gap[0].trim().slice(0, 80)}"); its tools: ${(def?.tools || []).join(', ') || 'none'}. Give it what the work needs (edit "tools", a skill or an MCP server), or route that part to someone equipped, then finish the job yourself instead of handing it to the user.`);
        }
        const fsStore = founders();
        if (lessons.length) fsStore.learnEmployee(projectPath, agent, lessons, taskId);
        // Area map (training that saves turns): the files of its CHANGES list and the commands of its VERIFY: lines.
        try {
          const files = parseChangedPaths(extractChanges(cleaned));
          const verify = [...cleaned.matchAll(VERIFY_RE)].map((m) => m[1].replace(/^`+|`+$/g, '').trim()).filter((c) => c && c.length <= 300);
          if (files.length || verify.length) fsStore.recordArea(projectPath, agent, { files, verify });
        } catch (err) { log(`area map failed: ${err.message}`); }
        fsStore.recordWork(projectPath, agent, { ok: true });
        return cleaned;
      },
      failed: (agent) => founders().recordWork(projectPath, agent, { ok: false }),
      // Company rule chosen by the user: a file-writing employee may only work once a reviewer ("reviews": true) is on staff.
      routeBlock: (target) => {
        const def = manager.registry.dynamicDef(sessionId, target);
        if (!def?.founder) return null;
        const writes = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].some((t) => def.tools.includes(t));
        if (!writes || founders().reviewerId(projectPath)) return null;
        return `RULE: "${target}" can change files, but nobody on staff reviews changes. Hire (or mark with an edit) a read-only reviewer with "reviews": true FIRST, in the same reply as this route.`;
      },
      reviewerId: () => {
        const id = founders().reviewerId(projectPath);
        return id && manager.registry.dynamicDef(sessionId, id)?.founder ? id : null;
      },
      reviewResult: (authors, approved) => {
        for (const a of new Set(authors)) founders().recordReview(projectPath, a, approved);
      },
      // New performance flags raised DURING this task (rework, failures), shown to aminDamon once on his next turn.
      attention: (() => {
        let shown = null;
        return () => {
          const flags = founders().healthFlags(projectPath).filter((f) => f.signal !== 'idle');
          if (shown === null) { shown = new Set(flags.map((f) => `${f.id}:${f.signal}`)); return ''; } // the task-start block already had these
          const fresh = flags.filter((f) => !shown.has(`${f.id}:${f.signal}`));
          fresh.forEach((f) => shown.add(`${f.id}:${f.signal}`));
          const lines = [...fresh.map((f) => f.text), ...gaps.splice(0)];
          return lines.length ? `MANAGEMENT ATTENTION (new in this task):\n${lines.map((l) => `- ${l}`).join('\n')}` : '';
        };
      })(),
    };
    api.attention(); // remember the flags that already exist at task start (they are in the company block)
    return api;
  }

  /** One turn of a throw-away agent in a throw-away chat. Returns its reply text. */
  async function oneShot(projectPath, def, message) {
    const sid = `${TMP_PREFIX}${randomUUID()}`;
    try {
      await manager.createSession(sid, projectPath);
      manager.registry.register(sid, { ...def, tools: [], project: false, model: def.model || oneShotModel() || null });
      const out = await manager.sendToAgent(sid, def.id, message, ONE_SHOT_TIMEOUT_MS);
      return String(out || '').trim();
    } finally {
      try { manager.killSession(sid); } catch { /* already gone */ }
      manager.registry.clearSession(sid);
      try { manager.forgetResumeId?.(sid, def.id); } catch { /* best effort */ }
    }
  }

  /** Facts an agent explains itself from. */
  function explainFacts(projectPath, agentId) {
    const st = founders().get(projectPath);
    const founder = !!st?.enabled;
    if (agentId === 'aminDamon') {
      if (founder) {
        return {
          who: 'aminDamon, the founder and CEO of this project\'s company',
          rev: st.director.rev || 0,
          facts: {
            mode: 'Founder mode: you started alone and run the whole company (hire, fire, departments, skills, MCP, user actions).',
            projectBrief: st.director.brief || '(not written yet: no reflection has run)',
            whatYouLearned: memory.render(st.director.memory, { max: 25, chars: 5000 }) || '(nothing yet)',
            tasksHandled: st.director.tasks, reflections: st.director.reflections || 0,
            departments: st.departments.map((d) => ({ name: d.name, members: st.employees.filter((e) => e.department === d.id).map((e) => `${e.id} (${e.title})`) })),
            openUserActions: st.actions.filter((a) => a.status === 'open').map((a) => a.text),
            recentCompanyEvents: st.log.slice(0, 10).map((l) => l.text),
          },
        };
      }
      return { who: 'aminDamon, the director who routes every request to the right specialist', rev: 0, facts: { overview: agentCatalog.overviewFor('aminDamon'), mode: 'Classic team: a fixed team of built-in specialists; you route, you do not do the work.' } };
    }
    const e = founder ? st.employees.find((x) => x.id === agentId) : null;
    if (e) {
      const dept = st.departments.find((d) => d.id === e.department);
      return {
        who: `${e.id}, ${e.title}`,
        rev: e.rev || 0,
        facts: {
          role: e.role, department: dept ? dept.name : 'General', hiredAt: new Date(e.hiredAt).toISOString().slice(0, 10),
          colleagues: st.employees.filter((x) => x.id !== e.id && x.department === e.department).map((x) => `${x.id} (${x.title})`),
          yourInstructions: e.prompt, tools: e.tools, model: e.model || 'default', effort: e.effort || 'default',
          isTheReviewer: !!e.reviews, skills: e.skills, mcpServers: e.mcp,
          whatYouLearned: memory.render(e.memory, { max: 20, chars: 4000 }) || '(nothing yet: you are new here)',
          trackRecord: e.stats,
        },
      };
    }
    return { who: agentId, rev: 0, facts: { overview: agentCatalog.overviewFor(agentId) || `Built-in agent "${agentId}".`, mode: 'Classic team (built-in specialist; it does not keep a per-project memory in this mode).' } };
  }

  /** "Explain me": cached per agent + language until the agent's memory/setup changes (or force). */
  async function explain(projectPath, agentId, lang = 'fa', force = false) {
    const st = founders().get(projectPath);
    const founder = !!st?.enabled;
    if (founder && agentId !== 'aminDamon' && !st.employees.some((e) => e.id === agentId)) throw new Error(`No employee "${agentId}" in this project.`);
    const { who, rev, facts } = explainFacts(projectPath, agentId);
    const owner = !founder ? null : agentId === 'aminDamon' ? st.director : st.employees.find((e) => e.id === agentId);
    const ckey = `${projectPath}::${agentId}::${lang}`;
    if (!force) {
      if (owner?.explain && owner.explain.lang === lang && owner.explain.rev === rev) return { text: owner.explain.text, cached: true, at: owner.explain.at };
      if (!founder && classicExplains.has(ckey)) return { text: classicExplains.get(ckey), cached: true };
    }
    gate();
    const text = await oneShot(projectPath, {
      id: 'explainer', role: `speaking as ${agentId}`,
      prompt: `You are ${who}. You are about to introduce yourself to the user. Speak as yourself, warmly and concretely.`,
    }, explainPrompt({ who, lang, facts }));
    const clean = text.replace(/^```\w*\n?|\n?```$/g, '').trim();
    if (!clean) throw new Error('The employee did not answer.');
    if (founder) founders().setExplain(projectPath, agentId, { text: clean, lang });
    else classicExplains.set(ckey, clean);
    return { text: clean, cached: false, at: Date.now() };
  }

  /** Consolidate the project's memory (background or on request). Returns { ok, message }. */
  async function reflect(projectPath) {
    const key = founders().keyOf(projectPath);
    if (reflecting.has(key)) return { ok: false, message: 'A reflection is already running for this project.' };
    const input = founders().reflectionInput(projectPath);
    if (!input) return { ok: false, message: 'Founder mode was never used in this project.' };
    if (!input.director.length && !Object.values(input.employees).some((e) => e.memory.length)) return { ok: false, message: 'Nothing to reflect on yet.' };
    reflecting.add(key);
    try {
      gate();
      const raw = await oneShot(projectPath, {
        id: 'reflector', role: 'memory consolidation for aminDamon',
        prompt: 'You consolidate a project team\'s long-term memory. Reply with JSON only.',
      }, reflectPrompt(input));
      const obj = extractJsonObject(raw);
      if (!obj || typeof obj !== 'object') return { ok: false, message: 'The reflection reply was not valid JSON.' };
      const ok = founders().applyReflection(projectPath, obj);
      return ok ? { ok: true, message: 'Memory consolidated.' } : { ok: false, message: 'The reflection could not be applied.' };
    } catch (err) {
      return { ok: false, message: err.message };
    } finally {
      reflecting.delete(key);
    }
  }

  /** After a founder prompt finished: count it and start a background reflection when one is due. */
  function afterTask(projectPath) {
    let due = false;
    try { due = founders().recordTask(projectPath); } catch (err) { log('recordTask failed:', err.message); }
    if (due) reflect(projectPath).then((r) => { if (!r.ok) log('reflection skipped:', r.message); }).catch((err) => log('reflection failed:', err.message));
    return due;
  }

  const isTmpSession = (sid) => typeof sid === 'string' && sid.startsWith(TMP_PREFIX);

  return { hooks, syncSession, explain, reflect, afterTask, oneShot, isTmpSession, runEffects };
}

module.exports = { createFounderRuntime, TMP_PREFIX };
