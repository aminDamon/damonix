'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { projectKey, validateBlogConfig, isBlogEnabled } = require('../src/main/blog-config');

test('legacy projects (no config) keep blog disabled', () => {
  assert.strictEqual(isBlogEnabled({}, 'D:\\p'), false);
  assert.strictEqual(isBlogEnabled(undefined, 'D:\\p'), false);
});

test('enabled only when config.enabled === true', () => {
  const k = projectKey('D:\\p');
  assert.strictEqual(isBlogEnabled({ blogByProject: { [k]: { enabled: true } } }, 'D:\\p'), true);
  assert.strictEqual(isBlogEnabled({ blogByProject: { [k]: { enabled: false } } }, 'D:\\p'), false);
  assert.strictEqual(isBlogEnabled({ blogByProject: { [k]: { enabled: 'yes' } } }, 'D:\\p'), false);
});

test('validateBlogConfig', () => {
  assert.ok(validateBlogConfig({ enabled: true }).ok);
  assert.ok(!validateBlogConfig([]).ok);
  assert.ok(!validateBlogConfig({}).ok);
  assert.ok(!validateBlogConfig({ enabled: true, x: 'a'.repeat(5000) }).ok);
});

test('projectKey ignores trailing slash', () => {
  assert.strictEqual(projectKey('D:\\p\\'), projectKey('D:\\p'));
});

test('blog json format: per-project, validated, independent of enabled', () => {
  const { validateBlogFormat, getFormat, withFormat, MAX_FORMAT_CHARS } = require('../src/main/blog-config');
  assert.strictEqual(validateBlogFormat([]).ok, false);
  assert.strictEqual(validateBlogFormat({}).ok, false);
  assert.strictEqual(validateBlogFormat({ a: 'x'.repeat(MAX_FORMAT_CHARS) }).ok, false);
  assert.strictEqual(validateBlogFormat({ sections: ['intro'] }).ok, true);
  const s1 = { blogFormatByProject: withFormat({}, 'D:\p', { a: 1 }) };
  assert.deepStrictEqual(getFormat(s1, 'D:\p'), { a: 1 });
  assert.strictEqual(getFormat(s1, 'D:\other'), null);
  assert.strictEqual(isBlogEnabled(s1, 'D:\p'), false);
  assert.strictEqual(getFormat({ blogFormatByProject: withFormat(s1, 'D:\p', null) }, 'D:\p'), null);
});
