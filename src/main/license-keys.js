'use strict';
/**
 * Ed25519 PUBLIC keys the app trusts for license tokens (SPKI PEM). The matching private keys exist only in the
 * server environment (DAMON_LICENSE_KEY_K1/_K2). Filled from the server's `publicKeysPem()` (generated on the server 2026-11-24); two slots (k1/k2) allow key rotation without breaking tokens already issued.
 * Until a key is set the client cannot verify any token and so never grants a license (fail closed).
 * Unpackaged (dev/test) runs may override a slot with DAMON_LICENSE_PUBKEY_K1 / _K2.
 */
const LICENSE_PUBLIC_KEYS = Object.freeze({
  k1: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEATulYUre5hoQEllPL/V5cury7/evc24oyRpFxzT9HYyU=\n-----END PUBLIC KEY-----\n',
  k2: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAEOO1Tq/S9Dw84xWnBqnPGra3LW+E0/mKGEVlW1MN+Lg=\n-----END PUBLIC KEY-----\n',
});

function licensePublicKeys({ env = process.env, packaged = false } = {}) {
  if (packaged) return { ...LICENSE_PUBLIC_KEYS };
  return { k1: env.DAMON_LICENSE_PUBKEY_K1 || LICENSE_PUBLIC_KEYS.k1, k2: env.DAMON_LICENSE_PUBKEY_K2 || LICENSE_PUBLIC_KEYS.k2 };
}

module.exports = { LICENSE_PUBLIC_KEYS, licensePublicKeys };
