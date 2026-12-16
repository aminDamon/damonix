'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { validateBlogInput, validateBlogOutput, BLOG_LIMITS } = require('../src/shared/blog-schema');

const codes = (r) => r.errors.map((e) => `${e.path}:${e.code}`);

test('input: mode and topic are required', () => {
  assert.deepStrictEqual(codes(validateBlogInput({})), ['mode:REQUIRED', 'topic:REQUIRED']);
  assert.ok(codes(validateBlogInput({ mode: 'x', topic: 't' })).includes('mode:BAD_MODE'));
  assert.strictEqual(validateBlogInput(null).ok, false);
});

test('input: suggest defaults and write-only fields rejected', () => {
  const r = validateBlogInput({ mode: 'suggest', topic: ' سئو ', keywords: ['a', 'A', ' '] });
  assert.ok(r.ok);
  assert.strictEqual(r.value.topic, 'سئو');
  assert.deepStrictEqual(r.value.keywords, ['a']);
  assert.ok(codes(validateBlogInput({ mode: 'suggest', topic: 't', targetWords: 500 })).includes('targetWords:NOT_ALLOWED'));
});

test('input: write validates words, paths, size', () => {
  const ok = validateBlogInput({ mode: 'write', topic: 't', sourceFiles: ['docs/a.md'], outputFile: 'blog/a.md' });
  assert.ok(ok.ok);
  assert.strictEqual(ok.value.targetWords, BLOG_LIMITS.WORDS_DEFAULT);
  assert.ok(codes(validateBlogInput({ mode: 'write', topic: 't', targetWords: 10 })).includes('targetWords:RANGE'));
  assert.ok(codes(validateBlogInput({ mode: 'write', topic: 't', outputFile: '../x.md' })).includes('outputFile:BAD_PATH'));
  assert.ok(codes(validateBlogInput({ mode: 'write', topic: 't', sourceFiles: ['C:/x'] })).includes('sourceFiles[0]:BAD_PATH'));
  assert.ok(codes(validateBlogInput({ mode: 'write', topic: 't', notes: 'x'.repeat(40000) })).includes(':TOO_LARGE'));
  assert.ok(codes(validateBlogInput({ mode: 'write', topic: 't', foo: 1 })).includes('foo:UNKNOWN_FIELD'));
});

test('output: suggest', () => {
  const r = validateBlogOutput({ mode: 'suggest', ideas: [{ title: 'a', summary: 'b' }] }, { expectedMode: 'suggest' });
  assert.ok(r.ok);
  assert.ok(codes(validateBlogOutput({ mode: 'suggest', ideas: [] })).includes('ideas:REQUIRED'));
  assert.ok(codes(validateBlogOutput({ mode: 'write' }, { expectedMode: 'suggest' })).includes('mode:MODE_MISMATCH'));
  assert.ok(codes(validateBlogOutput({ mode: 'suggest', ideas: [{ title: 'a' }] })).includes('ideas[0].summary:REQUIRED'));
});

test('output: write', () => {
  const good = { mode: 'write', title: 'T', slug: 'my-post', metaDescription: 'm', body: 'one two three' };
  const r = validateBlogOutput(good);
  assert.ok(r.ok);
  assert.strictEqual(r.value.wordCount, 3);
  assert.ok(codes(validateBlogOutput({ ...good, slug: 'Bad Slug' })).includes('slug:BAD_SLUG'));
  assert.ok(codes(validateBlogOutput({ ...good, metaDescription: 'x'.repeat(161) })).includes('metaDescription:TOO_LONG'));
  assert.ok(codes(validateBlogOutput({ ...good, body: 'x'.repeat(BLOG_LIMITS.BODY_MAX_BYTES + 1) })).some((c) => c.endsWith('TOO_LARGE')));
  assert.ok(codes(validateBlogOutput({ mode: 'write' })).includes('body:REQUIRED'));
});

test('input: format mode needs no topic and rejects write-only fields', () => {
  assert.ok(validateBlogInput({ mode: 'format' }).ok);
  assert.ok(codes(validateBlogInput({ mode: 'format', outline: ['a'] })).includes('outline:NOT_ALLOWED'));
  assert.ok(codes(validateBlogInput({ mode: 'write' })).includes('topic:REQUIRED'));
});

test('output: format mode', () => {
  assert.ok(validateBlogOutput({ mode: 'format', format: { language: 'fa' } }, { expectedMode: 'format' }).ok);
  assert.ok(codes(validateBlogOutput({ mode: 'format' })).includes('format:REQUIRED'));
  assert.ok(codes(validateBlogOutput({ mode: 'format', format: {} })).includes('format:REQUIRED'));
  assert.ok(codes(validateBlogOutput({ mode: 'format', format: { a: 'x'.repeat(BLOG_LIMITS.FORMAT_MAX_CHARS) } })).includes('format:TOO_LARGE'));
  assert.ok(codes(validateBlogOutput({ mode: 'format', format: { a: 1 }, body: 'x' })).includes('body:NOT_ALLOWED'));
  assert.ok(codes(validateBlogOutput({ mode: 'write', title: 'T', slug: 's', metaDescription: 'm', body: 'b', format: {} })).includes('format:NOT_ALLOWED'));
});

const { countWords, checkBlogQuality } = require('../src/shared/blog-schema');
const prose = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const art = (over = {}) => ({ title: 'A decent title', slug: 'a-title', metaDescription: 'x'.repeat(100), keywords: [], body: `## Intro\n\n${prose(40)} [src](https://e.com)\n\n## More\n\n${prose(60)}`, ...over });
const qcodes = (r) => r.issues.map((i) => i.code);

test('countWords ignores code blocks, urls and markdown symbols', () => {
  assert.strictEqual(countWords('## Head\n\none two [x](https://e.com/a/b)\n\n```\nnot counted\n```\n\n- three'), 5);
  assert.strictEqual(countWords('a\n```js\nconst x = 1;\n```\nb'), 2);
});

test('quality: clean article passes, length is checked against targetWords', () => {
  assert.strictEqual(checkBlogQuality(art(), { targetWords: 100, language: 'en' }).ok, true);
  assert.ok(qcodes(checkBlogQuality(art(), { targetWords: 1000 })).includes('TOO_SHORT'));
  assert.ok(checkBlogQuality(art(), { targetWords: 40 }).blocking.some((i) => i.code === 'TOO_LONG'));
  assert.ok(checkBlogQuality(art({ body: 'tiny' })).blocking.some((i) => i.code === 'TOO_SHORT'));
});

test('quality: blocking structure/leftover problems', () => {
  const ctx = { targetWords: 100 };
  assert.ok(qcodes(checkBlogQuality(art({ body: `# A decent title\n\n${prose(100)}` }), ctx)).includes('H1_DUPLICATES_TITLE'));
  assert.ok(qcodes(checkBlogQuality(art({ body: `## A\n\n${prose(100)} TODO` }), ctx)).includes('PLACEHOLDER_TEXT'));
  assert.ok(qcodes(checkBlogQuality(art({ body: `## A\n\n${prose(100)}\n\n\`\`\`js\ncode` }), ctx)).includes('UNCLOSED_CODE_FENCE'));
  assert.ok(qcodes(checkBlogQuality(art({ body: `## A\n\n${prose(100)} [x](#)` }), ctx)).includes('EMPTY_LINK'));
  const p = `This paragraph is long enough to be compared twice. ${prose(20)}`;
  assert.ok(qcodes(checkBlogQuality(art({ body: `## A\n\n${p}\n\n${p}\n\n${prose(60)}` }), ctx)).includes('DUPLICATE_PARAGRAPH'));
  assert.ok(qcodes(checkBlogQuality(art({ outputFile: 'docs/x.md' }), ctx)).includes('OUTPUT_PATH'));
});

test('quality: language check (fa/en) and warnings', () => {
  assert.ok(qcodes(checkBlogQuality(art(), { targetWords: 100, language: 'fa' })).includes('LANGUAGE_MISMATCH'));
  const fa = `## مقدمه\n\n${'این یک متن فارسی برای آزمایش است '.repeat(20)}`;
  assert.ok(!qcodes(checkBlogQuality(art({ body: fa }), { language: 'fa' })).includes('LANGUAGE_MISMATCH'));
  const w = checkBlogQuality(art({ metaDescription: 'short', body: `## A\n\n${prose(100)}` }), { keywords: ['seo'] });
  assert.ok(['META_SHORT', 'KEYWORD_MISSING', 'KEYWORD_NOT_IN_META'].every((c) => w.warnings.some((i) => i.code === c)));
  assert.ok(qcodes(checkBlogQuality(art({ body: `## A\n\n### B\n\n${prose(100)}` }), {})).includes('EMPTY_SECTION'));
});
