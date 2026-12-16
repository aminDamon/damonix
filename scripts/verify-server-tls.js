#!/usr/bin/env node
'use strict';
/**
 * Live check of the Damon server's TLS certificate against the pin shipped in src/main/server-pin.js.
 *
 *   node scripts/verify-server-tls.js [host] [port]      (defaults to the pinned origin)
 *
 * Checks, against the real server:
 *   1. Handshake succeeds with the pinned PEM as the ONLY trusted CA (same trust model as the app).
 *   2. The IP/host in the URL matches the certificate SAN (default checkServerIdentity, not disabled).
 *   3. The SHA-256 of the cert the server presents equals the SHA-256 of the pinned PEM.
 *   4. Control: the same handshake WITHOUT the pin (system CAs) must be rejected (self-signed).
 *   5. Control: plain HTTP to the TLS port must not be served.
 * Exit code 0 only when every check passes; prints one evidence line per check.
 */
const tls = require('tls');
const crypto = require('crypto');
const http = require('http');
const { PINNED_SERVER } = require('../src/main/server-pin');

const u = new URL(PINNED_SERVER.origin);
const host = process.argv[2] || u.hostname;
const port = Number(process.argv[3] || u.port || 443);
const pinnedDer = new crypto.X509Certificate(PINNED_SERVER.certPem).raw;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').toUpperCase().match(/../g).join(':');

function connect(opts) {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port, servername: undefined, timeout: 10000, ...opts }, () => {
      resolve({ ok: true, authorized: sock.authorized, authError: sock.authorizationError, cert: sock.getPeerX509Certificate(), proto: sock.getProtocol(), cipher: sock.getCipher().name });
      sock.end();
    });
    sock.on('error', (e) => resolve({ ok: false, error: e.code || e.message }));
    sock.on('timeout', () => { resolve({ ok: false, error: 'timeout' }); sock.destroy(); });
  });
}

function plainHttp() {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: '/health', timeout: 5000 }, (res) => { res.resume(); resolve(`served status ${res.statusCode}`); });
    req.on('error', (e) => resolve(`rejected (${e.code || e.message})`));
    req.on('timeout', () => { req.destroy(); resolve('rejected (no response)'); });
  });
}

(async () => {
  const results = [];
  const check = (name, pass, detail) => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}: ${detail}`); };
  console.log(`target ${host}:${port}  pinned sha256 ${sha256(pinnedDer)}`);

  const pinned = await connect({ ca: [PINNED_SERVER.certPem] });
  check('handshake with pinned CA only', pinned.ok && pinned.authorized, pinned.ok ? `authorized=${pinned.authorized} ${pinned.proto} ${pinned.cipher}${pinned.authError ? ' err=' + pinned.authError : ''}` : pinned.error);
  if (pinned.ok) {
    const live = sha256(pinned.cert.raw);
    check('live cert sha256 == pinned sha256', live === sha256(pinnedDer), live);
    check('host matches certificate SAN', pinned.cert.checkIP ? !!pinned.cert.checkIP(host) || !!pinned.cert.checkHost(host) : true, `subjectAltName=${pinned.cert.subjectAltName}`);
    check('cert currently valid', Date.now() >= Date.parse(pinned.cert.validFrom) && Date.now() <= Date.parse(pinned.cert.validTo), `${pinned.cert.validFrom} -> ${pinned.cert.validTo}`);
  }

  const unpinned = await connect({});
  check('control: no pin (system CAs) is rejected', !unpinned.ok || !unpinned.authorized, unpinned.ok ? `authorized=${unpinned.authorized} ${unpinned.authError || ''}` : unpinned.error);
  const plain = await plainHttp();
  check('control: plain HTTP on TLS port not served', !plain.startsWith('served'), plain);

  const allOk = results.every(Boolean);
  console.log(allOk ? 'RESULT: OK' : 'RESULT: FAILED');
  process.exit(allOk ? 0 : 1);
})();
