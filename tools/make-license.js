// Mints a license key for a paying customer.
//   node tools/make-license.js <email> [expiryISO]
// Requires private-key.pem (from gen-keys.js). Prints the key to give to the customer.
const crypto = require('crypto');
const fs = require('fs');

const [email, exp] = process.argv.slice(2);
if (!email) {
  console.error('Usage: node tools/make-license.js <email> [expiryISO]');
  process.exit(1);
}
const b64url = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const payload = Buffer.from(JSON.stringify({ email, plan: 'pro', exp: exp || null }));
const sig = crypto.sign(null, payload, crypto.createPrivateKey(fs.readFileSync('private-key.pem')));
console.log(`${b64url(payload)}.${b64url(sig)}`);
