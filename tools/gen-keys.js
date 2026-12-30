// Generates an Ed25519 keypair for license signing.
//   node tools/gen-keys.js
// - private-key.pem : KEEP SECRET (git-ignored). Used by make-license.js.
// - public-key.pem  : paste its contents into PUBLIC_KEY_PEM in src/core/license.ts.
const crypto = require('crypto');
const fs = require('fs');

if (fs.existsSync('private-key.pem')) {
  console.error('private-key.pem already exists; refusing to overwrite.');
  process.exit(1);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync('private-key.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
fs.writeFileSync('public-key.pem', publicKey.export({ type: 'spki', format: 'pem' }));
console.log('Wrote private-key.pem (secret) and public-key.pem. Now update PUBLIC_KEY_PEM in src/core/license.ts.');
