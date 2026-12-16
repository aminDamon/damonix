'use strict';
// Generates an Ed25519 license keypair for one kid (k1 or k2).
//   node server/scripts/gen-license-keys.js k1
// Prints (1) the server env lines (PRIVATE key: put in /etc/damon-server/env only, never commit) and
// (2) the PUBLIC key to paste into src/main/license-keys.js (then rebuild the exe).
const crypto = require('node:crypto');

const kid = (process.argv[2] || 'k1').toLowerCase();
if (!['k1', 'k2'].includes(kid)) { console.error('kid must be k1 or k2'); process.exit(1); }
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const privB64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const K = kid.toUpperCase();
console.log('# --- server env (/etc/damon-server/env) ---');
console.log(`DAMON_LICENSE_SIGNING_KID=${kid}`);
console.log(`DAMON_LICENSE_KEY_${K}=${privB64}`);
console.log('\n# --- client: src/main/license-keys.js ---');
console.log(`${kid}: ${JSON.stringify(pubPem)},`);
