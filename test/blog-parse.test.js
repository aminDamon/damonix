'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseBlogReply } = require('../src/main/blog-parse');
const { validateBlogOutput } = require('../src/shared/blog-schema');

const meta = '{"mode":"write","title":"T","slug":"t-1","metaDescription":"m","keywords":["k"]}';

test('body travels outside the JSON: quotes, braces and newlines need no escaping', () => {
  const body = '## Intro\n\nHe said "hi" and {not json} \ done.\n\n```js\nconst a = {};\n```';
  const r = parseBlogReply(`note\nBLOG_BRIEF: {"mode":"write","topic":"x"}\nBLOG_ARTICLE: ${meta}\nBLOG_BODY:\n${body}\nBLOG_BODY_END\n`);
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.articles.length, 1);
  assert.strictEqual(r.articles[0].body, body);
  assert.deepStrictEqual(r.brief, { mode: 'write', topic: 'x' });
  assert.strictEqual(r.cleaned, 'note');
  assert.ok(validateBlogOutput(r.articles[0]).ok);
});

test('several articles are paired by order; legacy inline body still works', () => {
  const m2 = meta.replace('t-1', 't-2');
  const r = parseBlogReply(`BLOG_ARTICLE: ${meta}\nBLOG_BODY:\nfirst\nBLOG_BODY_END\nBLOG_ARTICLE: ${m2}\nBLOG_BODY:\nsecond\nBLOG_BODY_END`);
  assert.deepStrictEqual(r.articles.map((a) => a.body), ['first', 'second']);
  const legacy = parseBlogReply(`BLOG_ARTICLE: ${meta.replace('}', ',"body":"old style"}')}`);
  assert.strictEqual(legacy.articles[0].body, 'old style');
  assert.strictEqual(legacy.declared, 1);
});

test('structural errors: unclosed body, invalid json, orphan body; outer markdown fence is unwrapped', () => {
  assert.ok(parseBlogReply(`BLOG_ARTICLE: ${meta}\nBLOG_BODY:\ntext with no end`).errors.some((e) => /not closed/.test(e)));
  assert.ok(parseBlogReply('BLOG_ARTICLE: {"mode": broken}').errors.some((e) => /not valid JSON/.test(e)));
  assert.ok(parseBlogReply('BLOG_BODY:\nx\nBLOG_BODY_END').errors.some((e) => /no matching BLOG_ARTICLE/.test(e)));
  const f = parseBlogReply(`BLOG_ARTICLE: ${meta}\nBLOG_BODY:\n\`\`\`markdown\n## A\n\ntext\n\`\`\`\nBLOG_BODY_END`);
  assert.strictEqual(f.articles[0].body, '## A\n\ntext');
});
