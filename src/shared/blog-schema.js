'use strict';
// Blog agent: input/output JSON format (v1) and dependency-free validators (CommonJS).
//
// INPUT  { version?: 1, mode: 'suggest'|'write'|'format', topic (suggest/write), language?, audience?, tone?, keywords?[], notes?,
//          targetWords? (write), outline?[] (write), sourceFiles?[] (write), outputFile? (write) }
//        The blog agent states the brief it works from as a `BLOG_BRIEF: {json}` line; the orchestrator validates it with
//        validateBlogInput and feeds targetWords / keywords / language to checkBlogQuality.
// OUTPUT suggest -> { mode:'suggest', ideas:[{ title, summary, angle?, keywords? }] }
//        write   -> { mode:'write', title, slug, metaDescription, body(markdown), keywords?, outputFile?, wordCount? }
//                   On the wire the body is NOT inside the JSON: it travels as a raw `BLOG_BODY:` ... `BLOG_BODY_END` block
//                   (see src/main/blog-parse.js) and is merged back before validation.
//        format  -> { mode:'format', format:{...project blog page description...} }
//
// validateBlogInput / validateBlogOutput return { ok, errors: [{ path, code, message }], value }.
// `value` is the sanitized copy (trimmed strings, defaults applied) and is only set when ok.
// checkBlogQuality(article, ctx) is the code-based quality gate for a schema-valid write article (see below).

const BLOG_SCHEMA_VERSION = 1;
const MODES = Object.freeze(['suggest', 'write', 'format']);

const BLOG_LIMITS = Object.freeze({
  TOPIC_MAX: 300,
  LANGUAGE_MAX: 20,
  AUDIENCE_MAX: 200,
  TONE_MAX: 100,
  NOTES_MAX: 2000,
  KEYWORDS_MAX: 20,
  KEYWORD_LEN_MAX: 60,
  OUTLINE_MAX: 30,
  OUTLINE_ITEM_MAX: 200,
  SOURCE_FILES_MAX: 10,
  PATH_MAX: 1024,
  WORDS_MIN: 100,
  WORDS_MAX: 5000,
  WORDS_DEFAULT: 800,
  IDEAS_MIN: 1,
  IDEAS_MAX: 10,
  IDEA_TITLE_MAX: 150,
  IDEA_SUMMARY_MAX: 500,
  IDEA_ANGLE_MAX: 300,
  TITLE_MAX: 150,
  SLUG_MAX: 100,
  META_MAX: 160,
  FORMAT_MAX_CHARS: 8000, // serialized project blog format (mode 'format')
  BODY_MAX_BYTES: 200 * 1024, // UTF-8 bytes of the markdown body
  INPUT_MAX_BYTES: 32 * 1024, // whole serialized input
  OUTPUT_MAX_BYTES: 256 * 1024, // whole serialized output
});

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const INPUT_KEYS = ['version', 'mode', 'topic', 'language', 'audience', 'tone', 'keywords', 'notes',
  'targetWords', 'outline', 'sourceFiles', 'outputFile'];
const WRITE_ONLY_INPUT = ['targetWords', 'outline', 'sourceFiles', 'outputFile'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bytes = (s) => Buffer.byteLength(s, 'utf8');

function makeCtx() {
  const errors = [];
  return { errors, err: (path, code, message) => errors.push({ path, code, message }) };
}

function jsonSize(obj) {
  try { return bytes(JSON.stringify(obj)); } catch { return Infinity; }
}

// Required/optional trimmed string with a max length (characters). Returns the value or undefined.
function str(ctx, obj, key, max, { required = false, path = key } = {}) {
  const v = obj[key];
  if (v === undefined || v === null) {
    if (required) ctx.err(path, 'REQUIRED', `${path} is required`);
    return undefined;
  }
  if (typeof v !== 'string') { ctx.err(path, 'TYPE', `${path} must be a string`); return undefined; }
  const t = v.trim();
  if (v.includes('\0')) { ctx.err(path, 'BAD_VALUE', `${path} must not contain NUL`); return undefined; }
  if (!t) {
    if (required) ctx.err(path, 'REQUIRED', `${path} must not be empty`);
    return undefined;
  }
  if (t.length > max) { ctx.err(path, 'TOO_LONG', `${path} is longer than ${max} characters`); return undefined; }
  return t;
}

function strList(ctx, obj, key, maxItems, maxLen, { dedupe = false } = {}) {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) { ctx.err(key, 'TYPE', `${key} must be an array of strings`); return undefined; }
  if (v.length > maxItems) { ctx.err(key, 'TOO_MANY', `${key} has more than ${maxItems} items`); return undefined; }
  const out = [];
  const seen = new Set();
  v.forEach((item, i) => {
    const p = `${key}[${i}]`;
    if (typeof item !== 'string') { ctx.err(p, 'TYPE', `${p} must be a string`); return; }
    const t = item.trim();
    if (!t) return; // drop blanks silently
    if (t.length > maxLen) { ctx.err(p, 'TOO_LONG', `${p} is longer than ${maxLen} characters`); return; }
    if (dedupe) {
      const k = t.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
    }
    out.push(t);
  });
  return out;
}

// Project-relative path: no absolute, drive letter, "..", NUL, empty segments, or Windows ADS (":").
function relPath(ctx, v, path) {
  if (typeof v !== 'string') { ctx.err(path, 'TYPE', `${path} must be a string`); return undefined; }
  const t = v.trim().replace(/\\/g, '/');
  if (!t || t.length > BLOG_LIMITS.PATH_MAX) {
    ctx.err(path, 'BAD_PATH', `${path} must be 1-${BLOG_LIMITS.PATH_MAX} characters`); return undefined;
  }
  if (t.includes('\0') || t.startsWith('/') || /^[a-zA-Z]:/.test(t) || t.includes(':')) {
    ctx.err(path, 'BAD_PATH', `${path} must be a relative project path`); return undefined;
  }
  const segs = t.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) {
    ctx.err(path, 'BAD_PATH', `${path} has an empty, "." or ".." segment`); return undefined;
  }
  return t;
}

function checkMode(ctx, obj) {
  const m = obj.mode;
  if (m === undefined || m === null || m === '') { ctx.err('mode', 'REQUIRED', 'mode is required (suggest | write)'); return undefined; }
  if (!MODES.includes(m)) { ctx.err('mode', 'BAD_MODE', `mode must be one of: ${MODES.join(', ')}`); return undefined; }
  return m;
}

function checkVersion(ctx, obj) {
  if (obj.version === undefined) return;
  if (obj.version !== BLOG_SCHEMA_VERSION) ctx.err('version', 'BAD_VERSION', `version must be ${BLOG_SCHEMA_VERSION}`);
}

function validateBlogInput(input) {
  const ctx = makeCtx();
  if (!isObj(input)) {
    ctx.err('', 'TYPE', 'input must be a JSON object');
    return { ok: false, errors: ctx.errors, value: null };
  }
  if (jsonSize(input) > BLOG_LIMITS.INPUT_MAX_BYTES) {
    ctx.err('', 'TOO_LARGE', `input is larger than ${BLOG_LIMITS.INPUT_MAX_BYTES} bytes`);
    return { ok: false, errors: ctx.errors, value: null };
  }
  for (const k of Object.keys(input)) {
    if (!INPUT_KEYS.includes(k)) ctx.err(k, 'UNKNOWN_FIELD', `unknown field: ${k}`);
  }
  checkVersion(ctx, input);
  const mode = checkMode(ctx, input);
  const L = BLOG_LIMITS;
  const value = { version: BLOG_SCHEMA_VERSION, mode };

  const topic = str(ctx, input, 'topic', L.TOPIC_MAX, { required: mode !== 'format' });
  if (topic) value.topic = topic;
  const language = str(ctx, input, 'language', L.LANGUAGE_MAX);
  value.language = language || 'fa';
  const audience = str(ctx, input, 'audience', L.AUDIENCE_MAX);
  if (audience) value.audience = audience;
  const tone = str(ctx, input, 'tone', L.TONE_MAX);
  if (tone) value.tone = tone;
  const notes = str(ctx, input, 'notes', L.NOTES_MAX);
  if (notes) value.notes = notes;
  const kw = strList(ctx, input, 'keywords', L.KEYWORDS_MAX, L.KEYWORD_LEN_MAX, { dedupe: true });
  value.keywords = kw || [];

  if (mode === 'suggest' || mode === 'format') {
    for (const k of WRITE_ONLY_INPUT) {
      if (input[k] !== undefined) ctx.err(k, 'NOT_ALLOWED', `${k} is only allowed in write mode`);
    }
  } else if (mode === 'write') {
    const tw = input.targetWords;
    if (tw === undefined || tw === null) value.targetWords = L.WORDS_DEFAULT;
    else if (!Number.isInteger(tw)) ctx.err('targetWords', 'TYPE', 'targetWords must be an integer');
    else if (tw < L.WORDS_MIN || tw > L.WORDS_MAX) ctx.err('targetWords', 'RANGE', `targetWords must be ${L.WORDS_MIN}-${L.WORDS_MAX}`);
    else value.targetWords = tw;

    value.outline = strList(ctx, input, 'outline', L.OUTLINE_MAX, L.OUTLINE_ITEM_MAX) || [];

    const sf = input.sourceFiles;
    if (sf !== undefined && sf !== null) {
      if (!Array.isArray(sf)) ctx.err('sourceFiles', 'TYPE', 'sourceFiles must be an array of paths');
      else if (sf.length > L.SOURCE_FILES_MAX) ctx.err('sourceFiles', 'TOO_MANY', `sourceFiles has more than ${L.SOURCE_FILES_MAX} items`);
      else {
        const seen = new Set();
        const out = [];
        sf.forEach((p, i) => {
          const r = relPath(ctx, p, `sourceFiles[${i}]`);
          if (r && !seen.has(r.toLowerCase())) { seen.add(r.toLowerCase()); out.push(r); }
        });
        value.sourceFiles = out;
      }
    } else value.sourceFiles = [];

    if (input.outputFile !== undefined && input.outputFile !== null) {
      const r = relPath(ctx, input.outputFile, 'outputFile');
      if (r) value.outputFile = r;
    }
  }

  if (ctx.errors.length) return { ok: false, errors: ctx.errors, value: null };
  return { ok: true, errors: [], value };
}

function validateBlogOutput(output, { expectedMode } = {}) {
  const ctx = makeCtx();
  if (!isObj(output)) {
    ctx.err('', 'TYPE', 'output must be a JSON object');
    return { ok: false, errors: ctx.errors, value: null };
  }
  if (jsonSize(output) > BLOG_LIMITS.OUTPUT_MAX_BYTES) {
    ctx.err('', 'TOO_LARGE', `output is larger than ${BLOG_LIMITS.OUTPUT_MAX_BYTES} bytes`);
    return { ok: false, errors: ctx.errors, value: null };
  }
  const mode = checkMode(ctx, output);
  if (mode && expectedMode && mode !== expectedMode) {
    ctx.err('mode', 'MODE_MISMATCH', `output mode "${mode}" does not match requested mode "${expectedMode}"`);
  }
  const L = BLOG_LIMITS;
  const value = { mode };

  if (mode === 'suggest') {
    const ideas = output.ideas;
    if (!Array.isArray(ideas)) ctx.err('ideas', 'REQUIRED', 'ideas must be an array');
    else if (ideas.length < L.IDEAS_MIN) ctx.err('ideas', 'REQUIRED', `ideas needs at least ${L.IDEAS_MIN} item`);
    else if (ideas.length > L.IDEAS_MAX) ctx.err('ideas', 'TOO_MANY', `ideas has more than ${L.IDEAS_MAX} items`);
    else {
      value.ideas = [];
      ideas.forEach((idea, i) => {
        const p = `ideas[${i}]`;
        if (!isObj(idea)) { ctx.err(p, 'TYPE', `${p} must be an object`); return; }
        const o = {};
        o.title = str(ctx, idea, 'title', L.IDEA_TITLE_MAX, { required: true, path: `${p}.title` });
        o.summary = str(ctx, idea, 'summary', L.IDEA_SUMMARY_MAX, { required: true, path: `${p}.summary` });
        const angle = str(ctx, idea, 'angle', L.IDEA_ANGLE_MAX, { path: `${p}.angle` });
        if (angle) o.angle = angle;
        const kw = strList(ctx, idea, 'keywords', L.KEYWORDS_MAX, L.KEYWORD_LEN_MAX, { dedupe: true });
        o.keywords = kw || [];
        value.ideas.push(o);
      });
    }
    // Suggest mode must not carry a finished article.
    for (const k of ['body', 'slug', 'metaDescription']) {
      if (output[k] !== undefined) ctx.err(k, 'NOT_ALLOWED', `${k} is only allowed in write mode`);
    }
    if (output.format !== undefined) ctx.err('format', 'NOT_ALLOWED', 'format is only allowed in format mode');
  } else if (mode === 'write') {
    value.title = str(ctx, output, 'title', L.TITLE_MAX, { required: true });
    const slug = str(ctx, output, 'slug', L.SLUG_MAX, { required: true });
    if (slug) {
      if (!SLUG_RE.test(slug)) ctx.err('slug', 'BAD_SLUG', 'slug must be lowercase a-z, 0-9 and single hyphens');
      else value.slug = slug;
    }
    value.metaDescription = str(ctx, output, 'metaDescription', L.META_MAX, { required: true });

    const body = output.body;
    if (typeof body !== 'string' || !body.trim()) ctx.err('body', 'REQUIRED', 'body (markdown) is required');
    else if (body.includes('\0')) ctx.err('body', 'BAD_VALUE', 'body must not contain NUL');
    else if (bytes(body) > L.BODY_MAX_BYTES) ctx.err('body', 'TOO_LARGE', `body is larger than ${L.BODY_MAX_BYTES} bytes`);
    else {
      value.body = body;
      value.wordCount = countWords(body);
    }

    value.keywords = strList(ctx, output, 'keywords', L.KEYWORDS_MAX, L.KEYWORD_LEN_MAX, { dedupe: true }) || [];
    if (output.outputFile !== undefined && output.outputFile !== null) {
      const r = relPath(ctx, output.outputFile, 'outputFile');
      if (r) value.outputFile = r;
    }
    if (output.ideas !== undefined) ctx.err('ideas', 'NOT_ALLOWED', 'ideas is only allowed in suggest mode');
    if (output.format !== undefined) ctx.err('format', 'NOT_ALLOWED', 'format is only allowed in format mode');
  } else if (mode === 'format') {
    const f = output.format;
    if (!isObj(f)) ctx.err('format', 'REQUIRED', 'format must be a JSON object');
    else if (Object.keys(f).length === 0) ctx.err('format', 'REQUIRED', 'format must not be empty');
    else if (JSON.stringify(f).length > L.FORMAT_MAX_CHARS) ctx.err('format', 'TOO_LARGE', `format is larger than ${L.FORMAT_MAX_CHARS} characters`);
    else value.format = f;
    for (const k of ['body', 'slug', 'metaDescription', 'ideas']) {
      if (output[k] !== undefined) ctx.err(k, 'NOT_ALLOWED', `${k} is not allowed in format mode`);
    }
  }

  if (ctx.errors.length) return { ok: false, errors: ctx.errors, value: null };
  return { ok: true, errors: [], value };
}

// ---- Markdown analysis + code-based quality gate (write mode) -----------------------------------------------------

// Splits a markdown body into prose lines (fenced code removed), headings and fence state.
function analyzeMarkdown(body) {
  const lines = String(body || '').replace(/\r\n?/g, '\n').split('\n');
  const prose = [];
  const headings = [];
  let inFence = false;
  for (const ln of lines) {
    if (/^\s{0,3}(```|~~~)/.test(ln)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(ln);
    if (h) headings.push({ level: h[1].length, text: h[2].trim(), idx: prose.length });
    prose.push(ln);
  }
  return { prose, headings, unclosedFence: inFence };
}

// Prose text: no fenced code, link targets and bare URLs removed.
function proseText(prose) {
  return prose.join('\n')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ');
}

// Word count of the readable text (code blocks, URLs and markdown punctuation do not count).
function countWords(body) {
  const { prose } = analyzeMarkdown(body);
  return proseText(prose).split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[\s‌]+/g, ' ').trim();
const PLACEHOLDER_RES = [/lorem ipsum|\[(?:insert|your|add|link|image|source|todo)[^\]]*\]|\[(?:\.\.\.|…)\]/i, /\b(?:TODO|TBD|XXX)\b/]; // second one is case-sensitive on purpose
const findPlaceholder = (...texts) => {
  for (const t of texts) for (const re of PLACEHOLDER_RES) { const m = re.exec(t || ''); if (m) return m; }
  return null;
};

/**
 * Code-based quality gate for a schema-valid write-mode article (the `value` of validateBlogOutput).
 * ctx: { targetWords?, keywords?[], language? } (usually from the validated BLOG_BRIEF; a check that needs a value
 * is skipped when it is missing). Returns { ok, blocking, warnings, issues, stats }, issue = { code, level, message }.
 * `ok` is true when nothing is blocking. Blocking = objectively broken (wrong length/language, leftover placeholders,
 * broken markdown, H1 repeating the title, repeated paragraphs); warnings = SEO / structure advice.
 */
function checkBlogQuality(article, ctx = {}) {
  const issues = [];
  const add = (level, code, message) => issues.push({ code, level, message });
  const a = isObj(article) ? article : {};
  const body = typeof a.body === 'string' ? a.body : '';
  const { prose, headings, unclosedFence } = analyzeMarkdown(body);
  const text = proseText(prose);
  const words = countWords(body);
  const links = (body.match(/\]\(https?:\/\/[^)\s]+\)/g) || []).length + (text.match(/https?:\/\/\S+/g) || []).length;
  const L = BLOG_LIMITS;

  // Length
  const target = Number.isInteger(ctx.targetWords) ? ctx.targetWords : null;
  if (target) {
    const ratio = words / target;
    if (ratio < 0.6) add('blocking', 'TOO_SHORT', `article has ${words} words, target is ${target} (min ~${Math.round(target * 0.6)})`);
    else if (ratio > 1.5) add('blocking', 'TOO_LONG', `article has ${words} words, target is ${target} (max ~${Math.round(target * 1.5)})`);
    else if (ratio < 0.8 || ratio > 1.25) add('warning', 'LENGTH_OFF_TARGET', `article has ${words} words, target is ${target}`);
  } else if (words < L.WORDS_MIN) add('blocking', 'TOO_SHORT', `article has only ${words} words (min ${L.WORDS_MIN})`);

  // Markdown structure
  if (unclosedFence) add('blocking', 'UNCLOSED_CODE_FENCE', 'a fenced code block is never closed');
  const titleN = norm(a.title);
  const h1s = headings.filter((h) => h.level === 1);
  if (h1s.some((h) => norm(h.text) === titleN)) add('blocking', 'H1_DUPLICATES_TITLE', 'body has an H1 equal to the title (the title is rendered separately)');
  else if (h1s.length) add('warning', 'H1_IN_BODY', 'body contains an H1; use ## for section headings');
  const sections = headings.filter((h) => h.level >= 2);
  if (words >= 400 && sections.length < 2) add('warning', 'FEW_HEADINGS', 'a long article should have at least 2 section headings (##)');
  let prev = 0;
  for (const h of headings) {
    if (prev && h.level > prev + 1) { add('warning', 'HEADING_LEVEL_SKIP', `heading "${h.text}" jumps from H${prev} to H${h.level}`); break; }
    prev = h.level;
  }
  const emptyOnes = headings.filter((h) => {
    let i = h.idx + 1;
    while (i < prose.length && !prose[i].trim()) i++;
    return i >= prose.length || /^\s{0,3}#{1,6}\s+/.test(prose[i]);
  });
  if (emptyOnes.length) add('warning', 'EMPTY_SECTION', `empty section under: ${emptyOnes.slice(0, 3).map((h) => `"${h.text}"`).join(', ')}`);

  // Leftovers / broken output
  const ph = findPlaceholder(body, a.title, a.metaDescription);
  if (ph) add('blocking', 'PLACEHOLDER_TEXT', `leftover placeholder text: "${ph[0]}"`);
  if (/\]\(\s*#?\s*\)/.test(body)) add('blocking', 'EMPTY_LINK', 'a markdown link has an empty or "#" target');
  const seen = new Set();
  let dup = null;
  for (const para of text.split(/\n\s*\n/)) {
    const p = norm(para);
    if (p.length < 40 || /^#{1,6}\s/.test(p)) continue;
    if (seen.has(p)) { dup = para.trim().slice(0, 50); break; }
    seen.add(p);
  }
  if (dup) add('blocking', 'DUPLICATE_PARAGRAPH', `the same paragraph appears twice: "${dup}..."`);

  // Language (only fa / en are checked)
  const lang = String(ctx.language || '').toLowerCase().split('-')[0];
  if (lang === 'fa' || lang === 'en') {
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (letters >= 50) {
      const re = lang === 'fa' ? /[؀-ۿ]/g : /[A-Za-z]/g;
      const share = (text.match(re) || []).length / letters;
      if (share < 0.5) add('blocking', 'LANGUAGE_MISMATCH', `article should be in "${lang}" but only ${Math.round(share * 100)}% of its letters are`);
    }
  }

  // SEO / metadata
  if (a.metaDescription && a.metaDescription.length < 70) add('warning', 'META_SHORT', `metaDescription has ${a.metaDescription.length} characters (aim for 70-${L.META_MAX})`);
  if (a.title && a.title.length < 10) add('warning', 'TITLE_SHORT', `title has only ${a.title.length} characters`);
  if (a.outputFile && !/^blog\//.test(a.outputFile)) add('blocking', 'OUTPUT_PATH', 'outputFile must be inside the "blog/" folder');
  if (words >= 300 && links === 0) add('warning', 'NO_SOURCES', 'no links: sources from the research should be cited');
  const kws = (Array.isArray(ctx.keywords) && ctx.keywords.length ? ctx.keywords : a.keywords) || [];
  const primary = norm(kws[0]);
  if (primary) {
    const count = norm(text).split(primary).length - 1;
    if (count === 0) add('warning', 'KEYWORD_MISSING', `primary keyword "${kws[0]}" never appears in the body`);
    else if (words > 0 && (count * primary.split(' ').length) / words > 0.04) add('warning', 'KEYWORD_STUFFING', `primary keyword "${kws[0]}" is over-used (${count}x in ${words} words)`);
    if (!norm(`${a.title} ${a.metaDescription}`).includes(primary)) add('warning', 'KEYWORD_NOT_IN_META', `primary keyword "${kws[0]}" is missing from title and metaDescription`);
  }

  const blocking = issues.filter((i) => i.level === 'blocking');
  const warnings = issues.filter((i) => i.level === 'warning');
  return { ok: blocking.length === 0, blocking, warnings, issues, stats: { words, headings: headings.length, links } };
}

// One-line summary of quality issues, e.g. "[TOO_SHORT] ...; [NO_SOURCES] ...".
function formatQualityIssues(issues) {
  return (issues || []).map((i) => `[${i.code}] ${i.message}`).join('; ');
}

// One-line summary for logs / agent feedback.
function formatBlogErrors(errors) {
  return (errors || []).map((e) => `${e.path || '(root)'}: ${e.message}`).join('; ');
}

module.exports = {
  BLOG_SCHEMA_VERSION,
  BLOG_MODES: MODES,
  BLOG_LIMITS,
  validateBlogInput,
  validateBlogOutput,
  formatBlogErrors,
  countWords,
  checkBlogQuality,
  formatQualityIssues,
};
