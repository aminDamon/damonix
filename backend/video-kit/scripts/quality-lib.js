'use strict';
// Pre-delivery quality gate for the Damonix video kit (Remotion). Pure logic, no dependencies (Node >= 18).
// Static rules scan the composition source; media rules read ffprobe output. CLI: check-quality.js.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SRC_EXT = /\.(tsx|jsx|ts|js|mjs|cjs)$/;
const MEDIA_EXT = /\.(mp4|mov|webm|mkv|m4v)$/i;
const MAX_SRC_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', 'build', 'coverage']);
// Packages a composition may import. Everything else is "outside the kit".
const ALLOWED_PACKAGES = [/^react$/, /^react-dom(\/.*)?$/, /^remotion$/, /^@remotion\/google-fonts(\/.*)?$/, /^@remotion\/cli\/config$/];
const KIT_FILES = ['easing', 'config', 'theme']; // kit modules (besides components/) a composition may import
const RAW_TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'label', 'textarea', 'input', 'button', 'text', 'tspan', 'li', 'b', 'i', 'strong', 'em']);
const TEXTY = 'text|str|string|title|subtitle|label|caption|children|phrase|message|content|word|line|name';
// Embedded real app components: files under <src>/embedded/ (and the app files they import) are the app's own code,
// so the kit's component/easing/text rules do not apply to them. They only get the "embedded-motion" rule, because
// they must not animate on their own clock (the scene wrapper drives motion from useCurrentFrame()).
const EMBEDDED_DIR = 'embedded';
const MOTION_PACKAGES = /^(?:framer-motion|motion(?:\/.*)?|react-spring|@react-spring\/.*|gsap|animejs|react-transition-group|@formkit\/auto-animate)$/;
const TAILWIND_MOTION = /(?<![\w-])(?:transition(?:-[\w[\]./:]+)?|animate-[\w[\]./:]+|duration-[\w[\]./:]+|delay-[\w[\]./:]+|ease-[\w[\]./:]+)(?![\w-])/;
const DEFAULT_FPS = 30;
const DEFAULT_RESOLUTIONS = [[1920, 1080], [1080, 1920], [1080, 1080]];

// ---------------------------------------------------------------- source helpers

/** Blanks comments (keeping offsets/newlines) and collects `vq-ignore[: rule, ...]` directives (same + next line). */
function stripComments(src) {
  const ignores = new Map();
  let out = '';
  let i = 0;
  let line = 1;
  const n = src.length;
  const newlines = (s) => (s.match(/\n/g) || []).length;
  const addIgnore = (text, ln) => {
    const m = /vq-ignore(?::|\s|$)\s*([\w,\s-]*)/.exec(text);
    if (!m) return;
    const rules = m[1].split(/[\s,]+/).filter(Boolean);
    for (const l of [ln, ln + 1]) {
      const set = ignores.get(l) || new Set();
      (rules.length ? rules : ['all']).forEach((r) => set.add(r));
      ignores.set(l, set);
    }
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = src.indexOf('\n', i);
      if (j < 0) j = n;
      addIgnore(src.slice(i, j), line);
      out += ' '.repeat(j - i);
      i = j;
      continue;
    }
    if (c === '/' && d === '*') {
      let j = src.indexOf('*/', i + 2);
      j = j < 0 ? n : j + 2;
      const chunk = src.slice(i, j);
      addIgnore(chunk, line);
      out += chunk.replace(/[^\n]/g, ' ');
      line += newlines(chunk);
      i = j;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') j++;
        if (src[j] === '\n' && c !== '`') break;
        j++;
      }
      j = Math.min(j + 1, n);
      const chunk = src.slice(i, j);
      out += chunk;
      line += newlines(chunk);
      i = j;
      continue;
    }
    if (c === '\n') line++;
    out += c;
    i++;
  }
  return { code: out, ignores };
}

const lineOf = (code, idx) => (code.slice(0, idx).match(/\n/g) || []).length + 1;

/** Index just past a quoted string starting at i. */
function skipString(code, i) {
  const q = code[i];
  let j = i + 1;
  while (j < code.length && code[j] !== q) {
    if (code[j] === '\\') j++;
    j++;
  }
  return j + 1;
}

/** Text between the parens of a call whose "(" is at `open`; null when unbalanced. */
function callArgs(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '"' || c === "'" || c === '`') {
      i = skipString(code, i) - 1;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return code.slice(open + 1, i);
  }
  return null;
}

/** JSX opening tags: [{name, attrs, index}]. Skips generics/comparisons (`<` glued to an identifier). */
function findTags(code) {
  const tags = [];
  const re = /<([A-Za-z][\w.]*)/g;
  let m;
  while ((m = re.exec(code))) {
    const prev = code[m.index - 1];
    if (prev && /[\w)\]$]/.test(prev)) continue;
    let depth = 0;
    let end = -1;
    for (let i = m.index + m[0].length; i < code.length; i++) {
      const c = code[i];
      if (c === '"' || c === "'" || c === '`') {
        i = skipString(code, i) - 1;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) continue;
    tags.push({ name: m[1], attrs: code.slice(m.index + m[0].length, end), index: m.index, end });
  }
  return tags;
}

/** Raw value text of a JSX attribute (`{expr}` without braces, or the string literal), or null. */
function getAttr(attrs, name) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*`).exec(attrs);
  if (!m) return null;
  let i = m.index + m[0].length;
  const c = attrs[i];
  if (c === '{') {
    let depth = 0;
    for (let j = i; j < attrs.length; j++) {
      if (attrs[j] === '"' || attrs[j] === "'" || attrs[j] === '`') {
        j = skipString(attrs, j) - 1;
        continue;
      }
      if (attrs[j] === '{') depth++;
      else if (attrs[j] === '}' && --depth === 0) return attrs.slice(i + 1, j).trim();
    }
    return null;
  }
  if (c === '"' || c === "'") return attrs.slice(i + 1, skipString(attrs, i) - 1);
  return null;
}

const hasAttr = (attrs, name) => new RegExp(`(?:^|\\s)${name}\\s*=`).test(attrs);

function parseImports(code) {
  const out = [];
  const re = /import\s+(type\s+)?([\s\S]*?)\s*from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(code))) {
    if (m[4]) {
      out.push({ names: [], source: m[4], index: m.index });
      continue;
    }
    if (m[1]) continue; // import type: erased at build time
    const names = [];
    const clause = m[2];
    const braces = /\{([\s\S]*?)\}/.exec(clause);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const p = part.trim().replace(/^type\s+/, '');
        if (!p) continue;
        const as = /\bas\s+(\w+)$/.exec(p);
        names.push(as ? as[1] : p);
      }
    }
    const rest = clause.replace(/\{[\s\S]*?\}/, '');
    const star = /\*\s*as\s+(\w+)/.exec(rest);
    if (star) names.push(star[1]);
    const def = /^\s*(\w+)\s*,?/.exec(rest.replace(/\*\s*as\s+\w+/, ''));
    if (def && def[1]) names.push(def[1]);
    out.push({ names, source: m[3], index: m.index });
  }
  return out;
}

// ---------------------------------------------------------------- kit metadata

function readKitMeta(kitSrc) {
  const read = (f) => {
    for (const ext of ['.ts', '.tsx', '.js']) {
      const p = path.join(kitSrc, f + ext);
      if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
    }
    return '';
  };
  const easing = read('easing');
  const body = /EASE\s*=\s*\{([\s\S]*?)\}\s*as const|EASE\s*=\s*\{([\s\S]*?)\};/.exec(easing);
  const easeNames = new Set();
  if (body) for (const m of (body[1] || body[2]).matchAll(/^\s*(\w+)\s*:/gm)) easeNames.add(m[1]);
  const index = fs.existsSync(path.join(kitSrc, 'components', 'index.ts')) ? fs.readFileSync(path.join(kitSrc, 'components', 'index.ts'), 'utf8') : '';
  const components = new Set([...index.matchAll(/export\s*\{\s*(\w+)/g)].map((m) => m[1]));
  const config = read('config');
  const fpsM = /\bFPS\s*=\s*(\d+)/.exec(config);
  const resolutions = [...config.matchAll(/width:\s*(\d+),\s*height:\s*(\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  return {
    easeNames,
    components,
    fps: fpsM ? Number(fpsM[1]) : DEFAULT_FPS,
    resolutions: resolutions.length ? resolutions : DEFAULT_RESOLUTIONS,
    ok: easeNames.size > 0 && components.size > 0,
  };
}

// ---------------------------------------------------------------- static checks

function listSourceFiles(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) listSourceFiles(full, out);
    else if (SRC_EXT.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(full);
  }
  return out;
}

/** parseImports plus re-exports (export ... from), dynamic import() and require(): everything an embedded file can pull in. */
function moduleSources(code) {
  const out = parseImports(code);
  const re = /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[\s\S]*?\})\s*from\s*['"]([^'"]+)['"]|\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(code))) out.push({ names: [], source: m[1] || m[2], index: m.index });
  return out;
}

/** True when the file sits in <srcRoot>/embedded/ (the allowlisted folder for real app components). */
function isEmbeddedFile(file, srcRoot) {
  const rel = path.relative(srcRoot, file).split(path.sep);
  return rel.length > 1 && rel[0] === EMBEDDED_DIR;
}

/** embedded-motion: an embedded app component must not animate or read time/randomness on its own. */
function scanEmbeddedMotion(code, imports, add) {
  for (const imp of imports) {
    if (MOTION_PACKAGES.test(imp.source)) add('embedded-motion', imp.index, `embedded component imports "${imp.source}": it animates on its own clock; render a static state and animate in the scene wrapper with useCurrentFrame() + interpolate + EASE.*`);
  }
  for (const m of code.matchAll(/\b(?:transition|animation|transitionTimingFunction|animationTimingFunction|transitionDuration|animationDuration)\s*:|@keyframes|\b(?:transition|animation)-(?:timing-function|duration)\s*:/g)) {
    add('embedded-motion', m.index, 'CSS transition/animation inside an embedded component is not frame-deterministic; remove it or override it from the scene wrapper');
  }
  for (const m of code.matchAll(/\b(?:className|class)\s*=\s*(?:"[^"]*"|'[^']*'|\{[^}]*\})/g)) {
    const t = TAILWIND_MOTION.exec(m[0]);
    if (t) add('embedded-motion', m.index, `Tailwind motion class "${t[0]}" in an embedded component is not frame-deterministic`);
  }
  const clocks = [
    [/\brequestAnimationFrame\s*\(/g, 'requestAnimationFrame'],
    [/(?<![.\w])(?:setTimeout|setInterval)\s*\(/g, 'setTimeout/setInterval'],
    [/\bDate\.now\s*\(/g, 'Date.now()'],
    [/\bnew\s+Date\s*\(\s*\)/g, 'new Date()'],
    [/\bperformance\.now\s*\(/g, 'performance.now()'],
    [/\bMath\.random\s*\(/g, 'Math.random()'],
    [/\.animate\s*\(/g, 'Element.animate() (Web Animations API)'],
    [/\buseFrame\s*\(/g, 'useFrame() (three.js render loop; 3D motion must come from useCurrentFrame())'],
    [/\.(?:getElapsedTime|getDelta)\s*\(|\bnew\s+(?:[\w$]+\.)*Clock\s*\(|\{[^}]*\bClock\b[^}]*\}\s*from\s*['"]three['"]/g, 'a three.js Clock (3D motion must come from useCurrentFrame())'],
  ];
  for (const [re, what] of clocks) {
    for (const m of code.matchAll(re)) add('embedded-motion', m.index, `${what} in an embedded component makes frames non-deterministic; pass a fixed value from the scene wrapper`);
  }
}

/** True when a path (relative to the project src root) points into the allowlisted <src>/embedded/ folder. */
function isEmbeddedRel(relProj) {
  const seg = relProj.split(path.sep);
  return seg[0] === EMBEDDED_DIR && !path.isAbsolute(relProj);
}

/**
 * embedded-scope: a real app component (imported from the allowlisted <src>/embedded/ folder) must be rendered
 * lexically inside a kit <Scene>, and that Scene must also contain a kit <Transition>. `tags` come from findTags.
 */
function scanEmbeddedScope(code, tags, embeddedNames, add) {
  if (!embeddedNames.size) return;
  const nodes = [];
  const events = tags.map((t) => ({ pos: t.index, open: t }));
  for (const m of code.matchAll(/<\/([A-Za-z][\w.]*)\s*>/g)) events.push({ pos: m.index, close: m[1] });
  events.sort((a, b) => a.pos - b.pos);
  const stack = [];
  for (const ev of events) {
    if (ev.open) {
      const node = { name: ev.open.name, index: ev.open.index, parent: stack[stack.length - 1] || null, end: code.length };
      nodes.push(node);
      if (ev.open.attrs.trimEnd().endsWith('/')) node.end = ev.open.end;
      else stack.push(node);
    } else {
      let k = stack.length - 1;
      while (k >= 0 && stack[k].name !== ev.close) k--;
      if (k < 0) continue;
      stack[k].end = ev.pos;
      stack.length = k;
    }
  }
  const within = (n, anc) => { for (let p = n.parent; p; p = p.parent) if (p === anc) return true; return false; };
  const noTransition = new Set();
  for (const n of nodes) {
    if (!embeddedNames.has(n.name.split('.')[0])) continue;
    let scene = n.parent;
    while (scene && scene.name !== 'Scene') scene = scene.parent;
    if (!scene) {
      add('embedded-scope', n.index, `<${n.name}> is a real app component from ${EMBEDDED_DIR}/ and must be rendered inside a kit <Scene>`);
    } else if (!noTransition.has(scene) && !nodes.some((x) => (x.name === 'Transition' || x.name === 'CinematicTransition') && within(x, scene))) {
      noTransition.add(scene);
      add('embedded-scope', n.index, `the <Scene> holding <${n.name}> (from ${EMBEDDED_DIR}/) must also contain a kit <Transition>`);
    }
  }
}

/** Resolves a relative import to an existing source file (or null). */
function resolveSourceFile(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const exts = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs'];
  const cands = [...exts.map((e) => base + e), ...exts.slice(1).map((e) => path.join(base, 'index' + e))];
  for (const c of cands) {
    try { if (fs.statSync(c).isFile() && SRC_EXT.test(c)) return c; } catch { /* next */ }
  }
  return null;
}

function kitOwnedRel(rel) {
  const r = rel.split(path.sep).join('/').replace(SRC_EXT, '');
  return r === 'components' || r.startsWith('components/') || KIT_FILES.includes(r);
}

/** Static scan of one file. `add(rule, idx, message, severity?)` collects findings. */
function scanFile(file, srcRoot, kitSrc, kit, state, mode = 'full') {
  const raw = fs.readFileSync(file, 'utf8');
  const { code, ignores } = stripComments(raw);
  const rel = path.relative(state.baseDir, file) || path.basename(file);
  const isJsx = /\.(tsx|jsx)$/.test(file);
  const add = (rule, idx, message, severity = 'error') => {
    const line = lineOf(code, idx);
    const ig = ignores.get(line);
    const f = { rule, file: rel, line, message, severity };
    if (ig && (ig.has(rule) || ig.has('all'))) state.ignored.push(f);
    else state.findings.push(f);
  };

  if (mode === 'embedded') {
    scanEmbeddedMotion(code, moduleSources(code), add);
    return;
  }

  // --- motion: creative choices are free (linear for scrolls/tickers, spring/overshoot, inline Easing.*, custom curves);
  // only what breaks the render is an error: a non-existent kit ease (compile error) and CSS-clock motion (not frame-deterministic).
  for (const m of code.matchAll(/\bEASE\.(\w+)/g)) {
    if (!kit.easeNames.has(m[1])) add('easing', m.index, `EASE.${m[1]} does not exist in the kit (available: ${[...kit.easeNames].join(', ')}); use one of them, an inline Easing.* curve or spring()`);
  }
  for (const m of code.matchAll(/\b(?:transition|animation|transitionTimingFunction|animationTimingFunction|transitionDuration|animationDuration)\s*:|@keyframes|\b(?:transition|animation)-(?:timing-function|duration)\s*:/g)) {
    add('css-motion', m.index, 'CSS transition/animation breaks frame-deterministic rendering; derive motion from useCurrentFrame() (interpolate / spring)');
  }

  // --- imports: only kit, remotion, react, fonts or the project's own files
  const imports = parseImports(code);
  const badSources = new Set();
  const embeddedNames = new Set(); // names imported from the allowlisted <src>/embedded/ folder
  for (const imp of imports) {
    const s = imp.source;
    if (s.startsWith('.')) {
      const target = path.resolve(path.dirname(file), s);
      const relKit = path.relative(kitSrc, target);
      const insideKit = !relKit.startsWith('..') && !path.isAbsolute(relKit);
      const relProj = path.relative(srcRoot, target);
      const insideProject = !relProj.startsWith('..') && !path.isAbsolute(relProj);
      if (insideKit && kitOwnedRel(relKit)) continue;
      if (insideProject && isEmbeddedRel(relProj)) {
        imp.names.forEach((n) => embeddedNames.add(n)); // the allowlist: real app components enter ONLY through here
        continue;
      }
      if (insideProject) continue; // the project's own files (also when the project lives inside the kit src)
      add('component', imp.index, `import "${s}" is outside the kit (allowed: the kit components/easing/config/theme, this project's own files and the allowlisted ${EMBEDDED_DIR}/ folder; real app components must be re-exported from ${EMBEDDED_DIR}/, never imported directly)`);
      imp.names.forEach((n) => badSources.add(n));
    } else if (!ALLOWED_PACKAGES.some((re) => re.test(s))) {
      add('component', imp.index, `package "${s}" is not part of the kit (allowed: react, remotion, @remotion/google-fonts)`);
      imp.names.forEach((n) => badSources.add(n));
    }
  }

  // --- JSX: components, kit contracts
  const known = new Set(['Fragment']);
  imports.forEach((i) => i.names.forEach((n) => known.add(n)));
  for (const m of code.matchAll(/(?:function|const|let|var|class)\s+([A-Z]\w*)/g)) known.add(m[1]);
  if (isJsx) {
    for (const t of findTags(code)) {
      const base = t.name.split('.')[0];
      if (/^[a-z]/.test(t.name)) {
        if (RAW_TEXT_TAGS.has(t.name)) add('component', t.index, `raw <${t.name}> text element; render text with the kit SafeText component`);
        continue;
      }
      if (!known.has(base) && !known.has(t.name)) add('component', t.index, `<${t.name}> is not a kit, remotion or project component`);
      else if (badSources.has(base)) continue;
      if (t.name === 'Scene' && ['fps', 'width', 'height'].some((a) => hasAttr(t.attrs, a))) add('format', t.index, 'Scene must not set fps/width/height; they come from the Composition');
      if (t.name === 'Composition') {
        const fps = getAttr(t.attrs, 'fps');
        const w = getAttr(t.attrs, 'width');
        const h = getAttr(t.attrs, 'height');
        if (fps === null || fps !== 'FPS') add('format', t.index, `Composition fps must be {FPS} from config.ts (got ${fps === null ? 'nothing' : fps})`);
        for (const [k, v] of [['width', w], ['height', h]]) {
          if (v === null || !/^RESOLUTIONS\s*\[/.test(v)) add('format', t.index, `Composition ${k} must come from RESOLUTIONS[...] in config.ts (got ${v === null ? 'nothing' : v})`);
        }
      }
    }
    scanEmbeddedScope(code, findTags(code), embeddedNames, add);
  }

  // --- Persian-safe text: no letter/word-by-letter reveal, no letter-spacing
  const typing = [
    [/\.split\(\s*(?:''|""|``)\s*\)/g, 'splitting text into letters (.split(""))'],
    [new RegExp(`\\bArray\\.from\\(\\s*(?:${TEXTY})\\b`, 'gi'), 'Array.from(text) letter split'],
    [new RegExp(`\\[\\s*\\.\\.\\.\\s*(?:${TEXTY})\\s*\\]`, 'gi'), 'spreading a string into letters'],
    [/\.(?:slice|substring|substr)\(\s*0\s*,[^)]*\b(?:frame|progress|interpolate|chars?|count|visible|typed|index|idx|n)\b[^)]*\)/g, 'revealing a growing slice of the text (typewriter)'],
    [/typewriter/gi, 'typewriter effect'],
    [/\btyping(?:Effect|Text|Animation)?\b/g, 'typing animation'],
  ];
  for (const [re, what] of typing) {
    for (const m of code.matchAll(re)) add('persian-text', m.index, `${what}: letter-by-letter reveal breaks Persian letter joining; fade/slide the whole phrase with SafeText`);
  }
  for (const m of code.matchAll(/\.split\(\s*(?:' '|" "|\/\\s\+?\/)\s*\)/g)) add('persian-text', m.index, 'splitting text into words: use the kit KineticText / CaptionTrack (or SafeText for the whole phrase)', 'warning');
  for (const m of code.matchAll(/\b(?:letterSpacing|letter-spacing)\s*:\s*([^,}\n;]+)/g)) {
    if (!/^['"]?0(?:px|em|rem)?['"]?\s*$/.test(m[1].trim())) add('persian-text', m.index, `letterSpacing ${m[1].trim()} breaks joined Persian glyphs; keep it 0`);
  }
}

function checkStatic(opts) {
  const srcRoot = path.resolve(opts.src);
  const kitSrc = path.resolve(opts.kitSrc);
  const kit = readKitMeta(kitSrc);
  const state = { findings: [], ignored: [], baseDir: opts.baseDir || process.cwd() };
  if (!kit.ok) {
    state.findings.push({ rule: 'tooling', file: kitSrc, line: 0, severity: 'error', message: 'cannot read the kit (src/easing.ts EASE and src/components/index.ts); pass --kit <kit src dir>' });
    return { kit, ...state, files: 0 };
  }
  const files = listSourceFiles(srcRoot).filter((f) => !(path.relative(kitSrc, f).split(path.sep)[0] !== '..' && kitOwnedRel(path.relative(kitSrc, f))));
  const scanned = new Set(files.map((f) => path.resolve(f)));
  const embeddedQueue = [];
  for (const f of files) {
    try {
      if (fs.statSync(f).size > MAX_SRC_BYTES) continue;
      const emb = isEmbeddedFile(f, srcRoot);
      scanFile(f, srcRoot, kitSrc, kit, state, emb ? 'embedded' : 'full');
      if (emb) embeddedQueue.push(f);
    } catch (e) {
      state.findings.push({ rule: 'tooling', file: path.relative(state.baseDir, f), line: 0, severity: 'error', message: `cannot scan file: ${e.message}` });
    }
  }
  // app files imported (transitively, by relative path) from src/embedded/ are the real components: motion rule only
  for (let k = 0; k < embeddedQueue.length && scanned.size < 500; k++) {
    const from = embeddedQueue[k];
    let imports = [];
    try { imports = moduleSources(stripComments(fs.readFileSync(from, 'utf8')).code); } catch { continue; }
    for (const imp of imports) {
      if (!imp.source.startsWith('.')) continue;
      const target = resolveSourceFile(from, imp.source);
      if (!target || scanned.has(path.resolve(target))) continue;
      const relKit = path.relative(kitSrc, target);
      if (!relKit.startsWith('..') && !path.isAbsolute(relKit) && kitOwnedRel(relKit)) continue;
      scanned.add(path.resolve(target));
      try {
        if (fs.statSync(target).size > MAX_SRC_BYTES) continue;
        scanFile(target, srcRoot, kitSrc, kit, state, 'embedded');
        embeddedQueue.push(target);
      } catch (e) {
        state.findings.push({ rule: 'tooling', file: path.relative(state.baseDir, target), line: 0, severity: 'error', message: `cannot scan file: ${e.message}` });
      }
    }
  }
  // Transitions are a creative choice: any number and mix of types/durations per video is allowed (no "transition" rule).
  return { kit, ...state, files: scanned.size };
}

// ---------------------------------------------------------------- media checks (ffprobe)

function findFfprobe(opts) {
  const isExe = (p) => {
    try {
      execFileSync(p, ['-version'], { stdio: 'ignore', timeout: 15000 });
      return true;
    } catch {
      return false;
    }
  };
  const cands = [opts.ffprobe, process.env.FFPROBE_PATH].filter(Boolean);
  for (const c of cands) if (isExe(c)) return c;
  if (isExe('ffprobe')) return 'ffprobe';
  const root = opts.kitRoot;
  if (root) {
    const base = path.join(root, 'node_modules', '@remotion');
    try {
      for (const d of fs.readdirSync(base)) {
        if (!d.startsWith('compositor-')) continue;
        for (const exe of ['ffprobe.exe', 'ffprobe']) {
          const p = path.join(base, d, exe);
          if (fs.existsSync(p) && isExe(p)) return p;
        }
      }
    } catch {
      /* no kit install */
    }
  }
  return null;
}

function probeFile(bin, file) {
  const out = execFileSync(bin, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000 });
  return JSON.parse(out);
}

const parseRate = (s) => {
  const [a, b] = String(s || '0/1').split('/').map(Number);
  return b ? a / b : a || 0;
};

function summarizeProbe(json) {
  const streams = (json && json.streams) || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = streams.find((s) => s.codec_type === 'audio');
  return {
    video: v ? { width: v.width, height: v.height, fps: parseRate(v.avg_frame_rate && v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : v.r_frame_rate), codec: v.codec_name } : null,
    audio: a ? { codec: a.codec_name, duration: Number(a.duration) || null } : null,
  };
}

/** items: [{file, role: 'final'|'scene', info: summarizeProbe()}] -> findings. */
function checkMedia(items, kit, opts = {}) {
  const findings = [];
  const err = (file, message, rule = 'format', severity = 'error') => findings.push({ rule, file, line: 0, severity, message });
  const withVideo = [];
  for (const it of items) {
    if (!it.info.video) {
      err(it.file, 'no video stream found');
      continue;
    }
    withVideo.push(it);
    const { width, height, fps } = it.info.video;
    if (!kit.resolutions.some(([w, h]) => w === width && h === height)) err(it.file, `resolution ${width}x${height} is not one of the kit resolutions (${kit.resolutions.map(([w, h]) => `${w}x${h}`).join(', ')})`);
    if (Math.abs(fps - kit.fps) > 0.01) err(it.file, `fps ${Number(fps.toFixed(3))} differs from the kit FPS ${kit.fps}`);
  }
  if (withVideo.length > 1) {
    const ref = withVideo[0];
    for (const it of withVideo.slice(1)) {
      const a = ref.info.video;
      const b = it.info.video;
      if (a.width !== b.width || a.height !== b.height) err(it.file, `resolution ${b.width}x${b.height} differs from ${path.basename(ref.file)} (${a.width}x${a.height})`);
      if (Math.abs(a.fps - b.fps) > 0.01) err(it.file, `fps ${Number(b.fps.toFixed(3))} differs from ${path.basename(ref.file)} (${Number(a.fps.toFixed(3))})`);
      if (a.codec !== b.codec) err(it.file, `video codec ${b.codec} differs from ${path.basename(ref.file)} (${a.codec})`);
    }
  }
  for (const it of items.filter((i) => i.role === 'final')) {
    if (!it.info.audio) err(it.file, 'no audio stream (ffprobe); every delivered video needs at least background music', 'audio', opts.allowSilent ? 'warning' : 'error');
  }
  return findings;
}

function collectMedia(opts) {
  const files = [];
  const addDir = (p) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) if (e.isFile() && MEDIA_EXT.test(e.name)) files.push(path.join(p, e.name));
  };
  for (const s of opts.scenes || []) {
    if (fs.existsSync(s) && fs.statSync(s).isDirectory()) addDir(s);
    else files.push(s); // a missing file is reported later as "does not exist"
  }
  const final = opts.final ? path.resolve(opts.final) : null;
  return { scenes: [...new Set(files.map((f) => path.resolve(f)))].filter((f) => f !== final), final };
}

// ---------------------------------------------------------------- orchestration

/**
 * opts: {src, kitSrc, kitRoot?, final?, scenes?: string[], staticOnly?, allowSilent?, ffprobe?, probe?: (file)=>json, baseDir?}
 * returns {errors, warnings, ignored, stats}
 */
function runChecks(opts) {
  const kitSrc = path.resolve(opts.kitSrc);
  const kitRoot = opts.kitRoot || path.dirname(kitSrc);
  const st = checkStatic({ ...opts, kitSrc });
  let findings = [...st.findings];
  const stats = { sourceFiles: st.files, mediaFiles: 0 };

  if (!opts.staticOnly) {
    const { scenes, final } = collectMedia(opts);
    if (!final && scenes.length === 0) {
      findings.push({ rule: 'audio', file: '', line: 0, severity: 'error', message: 'no video to verify: pass --final <deliverable.mp4> (and --scenes <dir>), or --static-only to skip media checks explicitly' });
    } else {
      const items = [];
      let probe = opts.probe;
      if (!probe) {
        const bin = findFfprobe({ ...opts, kitRoot });
        if (!bin) findings.push({ rule: 'tooling', file: '', line: 0, severity: 'error', message: 'ffprobe not found (PATH, --ffprobe, FFPROBE_PATH or the kit @remotion/compositor-*); the audio stream cannot be verified' });
        else probe = (f) => probeFile(bin, f);
      }
      if (probe) {
        const targets = [...scenes.map((f) => ({ file: f, role: 'scene' })), ...(final ? [{ file: final, role: 'final' }] : [])];
        for (const t of targets) {
          if (!fs.existsSync(t.file)) {
            findings.push({ rule: t.role === 'final' ? 'audio' : 'format', file: t.file, line: 0, severity: 'error', message: `${t.role === 'final' ? 'final video' : 'scene file'} does not exist` });
            continue;
          }
          try {
            items.push({ ...t, info: summarizeProbe(probe(t.file)) });
          } catch (e) {
            findings.push({ rule: 'tooling', file: t.file, line: 0, severity: 'error', message: `ffprobe failed: ${String(e.message).split('\n')[0]}` });
          }
        }
        stats.mediaFiles = items.length;
        findings = findings.concat(checkMedia(items, st.kit, opts));
      }
    }
  }
  return {
    errors: findings.filter((f) => f.severity === 'error'),
    warnings: findings.filter((f) => f.severity === 'warning'),
    ignored: st.ignored,
    stats,
  };
}

module.exports = { EMBEDDED_DIR, isEmbeddedFile, runChecks, checkStatic, checkMedia, summarizeProbe, stripComments, findTags, getAttr, callArgs, parseImports, readKitMeta, collectMedia, findFfprobe };
