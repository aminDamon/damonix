'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { optimizeImage, cleanupOldAttachments, removeSessionAttachments, chatImagePaths } = require('../src/main/image-attach');

test('Codex image arguments use only existing uploads from the current chat', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-codex-images-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const here = path.join(root, 'chat-a', 'img-1-ab.png');
  const elsewhere = path.join(root, 'chat-b', 'img-2-cd.png');
  for (const file of [here, elsewhere]) {
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, '');
  }
  const message = `Look at the attachments.\n[Attached images]\n- ${here}\n- ${elsewhere}\n- ${here}\n\n[Attached files]\n- test.js`;
  assert.deepStrictEqual(chatImagePaths(root, 'chat-a', message), [here]);
});

const fakeNI = (w, h, outLen) => ({
  createFromBuffer: () => ({
    isEmpty: () => false,
    getSize: () => ({ width: w, height: h }),
    resize: () => ({ toJPEG: () => Buffer.alloc(outLen), toPNG: () => Buffer.alloc(outLen) }),
  }),
});

test('optimizeImage: small image untouched', () => {
  const buf = Buffer.alloc(1000);
  const r = optimizeImage(buf, 'image/png', fakeNI(800, 600, 10));
  assert.strictEqual(r.resized, false);
  assert.strictEqual(r.buf, buf);
});

test('optimizeImage: large image downscaled; jpeg stays jpg, webp becomes png', () => {
  const buf = Buffer.alloc(5000);
  const j = optimizeImage(buf, 'image/jpeg', fakeNI(3000, 2000, 100));
  assert.deepStrictEqual([j.resized, j.ext, j.buf.length], [true, 'jpg', 100]);
  assert.strictEqual(optimizeImage(buf, 'image/webp', fakeNI(3000, 2000, 100)).ext, 'png');
});

test('optimizeImage: gif, errors and non-shrinking results keep the original', () => {
  const buf = Buffer.alloc(50);
  assert.strictEqual(optimizeImage(buf, 'image/gif', fakeNI(9000, 9000, 1)).resized, false);
  assert.strictEqual(optimizeImage(buf, 'image/png', fakeNI(9000, 9000, 500)).resized, false);
  assert.strictEqual(optimizeImage(buf, 'image/png', { createFromBuffer: () => { throw new Error('x'); } }).resized, false);
});

test('cleanup removes old files and empty folders; removeSessionAttachments deletes a chat folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'att-'));
  fs.mkdirSync(path.join(root, 'a'));
  fs.mkdirSync(path.join(root, 'b'));
  fs.writeFileSync(path.join(root, 'a', 'old.png'), 'x');
  fs.writeFileSync(path.join(root, 'b', 'new.png'), 'x');
  const old = new Date(Date.now() - 10 * 24 * 3600 * 1000);
  fs.utimesSync(path.join(root, 'a', 'old.png'), old, old);
  assert.strictEqual(cleanupOldAttachments(root), 1);
  assert.ok(!fs.existsSync(path.join(root, 'a')));
  assert.ok(fs.existsSync(path.join(root, 'b', 'new.png')));
  removeSessionAttachments(root, 'b');
  assert.ok(!fs.existsSync(path.join(root, 'b')));
  fs.rmSync(root, { recursive: true, force: true });
});
