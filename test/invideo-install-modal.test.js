const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// InvideoInstallModal.jsx is JSX (no loader is configured for node --test), so instead of importing the
// component we extract its pure, JSX-free gate/error helpers (canStartInstall, ERROR_TEXT, errorText) and
// evaluate just that source in isolation. This still exercises the real logic shipped in the component.
const SRC_PATH = path.join(__dirname, '..', 'src', 'renderer', 'components', 'InvideoInstallModal.jsx');
const src = fs.readFileSync(SRC_PATH, 'utf8');

function extractBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start !== -1, `marker not found: ${startMarker}`);
  const end = text.indexOf(endMarker, start);
  assert.ok(end !== -1, `end marker not found: ${endMarker}`);
  return text.slice(start, end);
}

const errorTextBlock = extractBetween(src, "const ERROR_TEXT = {", "const EMPTY =");
const gateBlock = extractBetween(src, "export function canStartInstall", "export { ERROR_TEXT };");

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(
  errorTextBlock.replace('const ERROR_TEXT = {', 'var ERROR_TEXT = {') +
    gateBlock
      .replace('export function canStartInstall', 'function canStartInstall')
      .replace('export function errorText', 'function errorText'),
  sandbox,
);

const { canStartInstall, errorText, ERROR_TEXT } = sandbox;

test('canStartInstall gates install/try-again on not-installed or failed only', () => {
  assert.equal(canStartInstall('not-installed'), true);
  assert.equal(canStartInstall('failed'), true);
  assert.equal(canStartInstall('installing'), false);
  assert.equal(canStartInstall('installed'), false);
  assert.equal(canStartInstall(undefined), false);
});

test('errorText maps every known installer error code to a human message', () => {
  const knownCodes = [
    'node-missing', 'node-too-old', 'npm-missing', 'npm-failed', 'timeout', 'cancelled',
    'verify-failed', 'verify-not-runnable', 'verify-bad-output', 'verify-version-mismatch',
    'spawn-failed', 'bad-install-dir',
  ];
  for (const code of knownCodes) {
    assert.equal(typeof ERROR_TEXT[code], 'string');
    assert.ok(ERROR_TEXT[code].length > 0);
    assert.equal(errorText(code), ERROR_TEXT[code]);
  }
});

test('errorText falls back to a generic message for unknown or missing codes', () => {
  const fallback = 'Something went wrong during the install.';
  assert.equal(errorText('some-unrecognised-code'), fallback);
  assert.equal(errorText(undefined), fallback);
  assert.equal(errorText(null), fallback);
});
