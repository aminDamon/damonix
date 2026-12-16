// Startup check: are the external tools the app shells out to installed? Returns a list of problems with an install
// hint each. `which` is injectable for tests.
const fs = require('fs');
const { execFile } = require('child_process');

const HINTS = {
  claude: 'Claude Code CLI is not installed. Install Node.js, then run: npm install -g @anthropic-ai/claude-code (https://docs.claude.com/claude-code)',
  codex: 'Codex CLI is not installed (needed for the Codex provider). Run: npm install -g @openai/codex',
  python: 'Python 3 is not installed (needed for the scraper). Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH".',
  node: 'Node.js is not on PATH. Install it from https://nodejs.org/ (it also provides npm and npx).',
  npm: 'npm is not on PATH. It ships with Node.js: https://nodejs.org/',
  npx: 'npx is not on PATH. It ships with Node.js: https://nodejs.org/',
  git: 'Git is not installed. Install it from https://git-scm.com/downloads (needed for the github agent and review diffs).',
};

// What stops working without each tool (shown in the UI so the user knows what is unavailable).
const AFFECTS = {
  claude: 'All agents (Claude Code provider)',
  codex: 'All agents (Codex provider)',
  python: 'Web scraper / blog research',
  node: 'Playwright MCP and npm tooling',
  npm: 'Package and tool installation',
  npx: 'Playwright MCP and package tools',
  git: 'GitHub agent, review diffs',
};

/** Resolves true when `cmd` (a bare name or a path) can be found on PATH. */
function onPath(cmd) {
  return new Promise((resolve) => {
    if (/[\\/]/.test(cmd)) { resolve(fs.existsSync(cmd)); return; }
    execFile(process.platform === 'win32' ? 'where' : 'which', [cmd], { windowsHide: true, timeout: 5000 }, (err) => resolve(!err));
  });
}

async function firstOnPath(names, which) {
  for (const n of names) if (await which(n)) return true;
  return false;
}

/**
 * @param {{claudeBin?:string, codexBin?:string, provider?:string, platform?:string, which?:(cmd:string)=>Promise<boolean>}} opts
 * @returns {Promise<{id:string,label:string,hint:string,affects:string}[]>} missing tools (empty = all fine)
 */
async function checkTools({ claudeBin, codexBin, provider, platform = process.platform, which = onPath } = {}) {
  const win = platform === 'win32';
  const checks = [
    // The CLI of the active provider is required; the other one is only reported when it is the one in use.
    { id: 'claude', label: 'Claude Code CLI', names: [claudeBin || 'claude'], needed: !provider || provider === 'claude' }, // API-key providers need neither CLI
    { id: 'codex', label: 'Codex CLI', names: which === onPath ? [require('./providers/codex-runtime').commandFor(codexBin || 'codex').bin] : [codexBin || 'codex'], needed: provider === 'codex' },
    { id: 'python', label: 'Python 3', names: win ? ['python', 'py', 'python3'] : ['python3', 'python'], needed: true },
    { id: 'node', label: 'Node.js', names: ['node'], needed: true },
    { id: 'npm', label: 'npm', names: ['npm'], needed: true },
    { id: 'npx', label: 'npx', names: ['npx'], needed: true },
    { id: 'git', label: 'Git', names: ['git'], needed: true },
  ];
  const results = await Promise.all(checks.filter((c) => c.needed).map(async (c) => ({ c, ok: await firstOnPath(c.names, which) })));
  return results.filter((r) => !r.ok).map(({ c }) => ({ id: c.id, label: c.label, hint: HINTS[c.id], affects: AFFECTS[c.id] }));
}

module.exports = { checkTools, onPath, HINTS, AFFECTS };
