// In-memory stand-in for window.damon.agentCard so the employee card works in a plain browser (no Electron).
// The real content comes from src/main/agent-catalog.js through IPC; this is sample data for the UI preview only.
const DEMO_SKILLS = [
  { id: 'systematic-debugging', name: 'systematic-debugging', title: 'Systematic debugging', description: 'Four-phase root-cause process for bugs and failing tests, before any fix is proposed.', author: 'Jesse Vincent (obra)', url: 'https://github.com/obra/superpowers', license: 'MIT' },
  { id: 'verification-before-completion', name: 'verification-before-completion', title: 'Verification before completion', description: 'Run the checks and read the output before reporting that something works.', author: 'Jesse Vincent (obra)', url: 'https://github.com/obra/superpowers', license: 'MIT' },
  { id: 'frontend-design', name: 'frontend-design', title: 'Frontend design', description: 'Distinctive, intentional UI instead of templated defaults when building screens.', author: 'Anthropic', url: 'https://github.com/anthropics/skills', license: 'Apache-2.0' },
  { id: 'react-best-practices', name: 'react-best-practices', title: 'React & Next.js best practices', description: 'Vercel’s React / Next.js performance rules for writing and refactoring components.', author: 'Vercel', url: 'https://github.com/vercel-labs/agent-skills', license: 'MIT' },
  { id: 'copy-editing', name: 'copy-editing', title: 'Copy editing', description: 'Tighten and proofread existing text without rewriting it from scratch.', author: 'Corey Haines', url: 'https://github.com/coreyhaines31/marketingskills', license: 'MIT' },
];

export function createAgentCardStub() {
  const installed = {}; // agentId -> Set(name)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const of = (agentId) => (installed[agentId] = installed[agentId] || new Set());
  return {
    get: async (agentId) => {
      const router = agentId === 'aminDamon';
      return {
        ok: true,
        result: {
          agentId,
          overview: `**${agentId}** is one of the employees on the floor (browser preview: sample text).\n\n### What it does\n- Works on the tasks aminDamon routes to it\n- Reports back with a summary of what changed\n\n### Good to know\n- The desktop app shows the real description and the skills suggested for this employee`,
          facts: { model: 'claude-sonnet-5', effort: 'medium', tools: router ? [] : ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'], mcp: router ? 'none' : 'servers', browser: 'none' },
          skillsSupported: !router,
          skills: router ? [] : DEMO_SKILLS.map((s) => {
            const installed = of(agentId).has(s.name);
            return { ...s, installed, scope: installed ? 'agent' : undefined };
          }),
          extra: [],
        },
      };
    },
    installSkill: async (agentId, skillId) => {
      await wait(900);
      if (skillId === 'copy-editing') return { ok: false, error: 'Download failed (browser preview: this one always fails, to show the error state).' };
      of(agentId).add(skillId);
      return { ok: true, message: 'installed' };
    },
    removeSkill: async (agentId, name) => { await wait(300); of(agentId).delete(name); return { ok: true, message: 'removed' }; },
  };
}
