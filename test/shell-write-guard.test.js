'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verdict } = require('../src/main/shell-write-guard-hook');

const bash = (command) => verdict({ tool_name: 'Bash', tool_input: { command } });
const ps = (command) => verdict({ tool_name: 'PowerShell', tool_input: { command } });

test('shell-write-guard: blocks shell edits of project source files', () => {
  const blocked = [
    'sed -i "s/a/b/" src/x.ts',
    "perl -pi -e 's/a/b/' x.js",
    "cat > src/app.tsx <<'EOF'\nhi\nEOF",
    'echo hi >> README.md',
    'printf x | tee -a docs/a.md',
    "cd /d/boby && python - <<'EOF'\nfrom pathlib import Path\np = Path('apps/web/a.tsx'); p.write_text('x')\nEOF",
    `node -e "require('fs').writeFileSync('src/a.json','{}')"`,
    'echo x > "D:\\boby\\apps\\web\\page.tsx"',
  ];
  for (const c of blocked) assert.match(bash(c) || '', /^Blocked: /, c);
  assert.match(bash('sed -i "s/a/b/" src/x.ts'), /Edit/);
  assert.match(bash('sed -i "s/a/b/" src/x.ts'), /damonix:allow-shell-write/);
});

test('shell-write-guard: blocks whole-file dumps of project files (use Read)', () => {
  for (const c of ['cat src/main/index.js', 'cd /d/shimi && cat apps/web/app/home.css', 'Get-Content -Raw src/a.ts']) {
    assert.match(bash(c) || '', /Read tool/, c);
  }
  // a slice is cheap enough
  for (const c of ["cd /d/boby && sed -n '1,200p' apps/web/page.tsx", 'head -n 300 src/x.ts', 'Get-Content -TotalCount 40 src/a.ts']) {
    assert.equal(bash(c), null, c);
  }
});

test('shell-write-guard: scratch dirs and variable paths are not project files', () => {
  for (const c of [
    "cd /tmp/shots2 && sed 's|a|b|' trace2.mjs > trace3.mjs && node trace3.mjs",
    "cd $env:TEMP; 'x' | Out-File probe.ts",
    'echo "{}" > "$S/lcp.json"',
    'printf x | tee "$D/after.txt"',
    "sed -i 's/a/b/' /tmp/fa.orig.html",
    'echo x > ~/notes.md',
  ]) assert.equal(bash(c), null, c);
  // an absolute project path after cd into a temp dir is still the project
  assert.match(bash('cd /tmp && echo x > /d/boby/apps/web/a.tsx') || '', /^Blocked/);
});

test('shell-write-guard: lets real commands, scratch writes and pipelines through', () => {
  const allowed = [
    'npm run build > build.log 2>&1',
    'npm test 2>&1 | tail -20',
    'git status --short',
    'git diff > /tmp/p.diff',
    'grep -n foo src/x.ts',
    'cat src/x.ts | grep foo',
    "cat > /tmp/s.py <<'EOF'\nprint(1)\nEOF",
    `node -e "require('fs').writeFileSync('/tmp/a.json','{}')"`,
    'python scripts/build.py',
    'tail -n 50 dev.log',
    'node -e "const a = 1; if (a > 2) console.log(a)"',
    'node -e "[1].map((x) => x)"',
    'echo x > /dev/null',
    'ls dist > dist/out.txt',
    'type node',
    'echo node_modules >> .gitignore',
    "cat > src/gen.ts <<'EOF' # damonix:allow-shell-write generated client\nx\nEOF",
  ];
  for (const c of allowed) assert.equal(bash(c), null, c);
});

test('shell-write-guard: PowerShell writes', () => {
  assert.match(ps('Set-Content -Encoding utf8 -Path src\\a.ts -Value x') || '', /PowerShell write/);
  assert.match(ps('"x" | Out-File -Encoding utf8 docs\\notes.md') || '', /PowerShell write/);
  assert.equal(ps('Get-Content a.log | Out-File $env:TEMP\\x.txt'), null);
  assert.equal(ps('npm run build'), null);
});

test('shell-write-guard: other tools and bad input fail open', () => {
  assert.equal(verdict({ tool_name: 'Read', tool_input: { file_path: 'a.ts' } }), null);
  assert.equal(verdict(null), null);
  assert.equal(verdict({ tool_name: 'Bash', tool_input: {} }), null);
});
