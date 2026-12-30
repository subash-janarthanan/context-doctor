import * as crypto from 'crypto';

/**
 * Offline license verification using an Ed25519 signature.
 *
 * Key format:  base64url(JSON payload) + "." + base64url(signature)
 * Payload:     { "email": string, "plan": "pro", "exp": ISO-date | null }
 *
 * You (the vendor) keep the PRIVATE key; the extension ships only the PUBLIC key.
 * Generate a keypair with `node tools/gen-keys.js`, and mint keys with
 * `node tools/make-license.js <email> [expiryISO]` after a customer pays.
 *
 * Trade-off: offline keys cannot be revoked remotely. If you need revocation or
 * seat limits, add an online check against your payment provider's license API
 * (consult their current documentation) and keep this as the offline fallback.
 */

/**
 * REPLACE with the contents of public-key.pem produced by tools/gen-keys.js.
 * While this is the placeholder, no license key will validate.
 */
export const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
REPLACE_WITH_YOUR_PUBLIC_KEY
-----END PUBLIC KEY-----`;

export interface LicenseInfo {
  valid: boolean;
  email?: string;
  plan?: string;
  expires?: string | null;
  reason?: string;
}

function b64urlToBuffer(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export function verifyLicense(key: string, publicKeyPem: string = PUBLIC_KEY_PEM, now: Date = new Date()): LicenseInfo {
  const parts = key.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Malformed key' };
  }
  try {
    const payloadBuf = b64urlToBuffer(parts[0]);
    const sig = b64urlToBuffer(parts[1]);
    const ok = crypto.verify(null, payloadBuf, crypto.createPublicKey(publicKeyPem), sig);
    if (!ok) {
      return { valid: false, reason: 'Signature mismatch' };
    }
    const payload = JSON.parse(payloadBuf.toString('utf8')) as { email?: string; plan?: string; exp?: string | null };
    if (payload.exp && new Date(payload.exp).getTime() < now.getTime()) {
      return { valid: false, email: payload.email, plan: payload.plan, expires: payload.exp, reason: 'License expired' };
    }
    return { valid: true, email: payload.email, plan: payload.plan, expires: payload.exp ?? null };
  } catch {
    return { valid: false, reason: 'Invalid key or public key not configured' };
  }
}
