import crypto from 'node:crypto';

export const sha256hex = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const hmacHex = (secret: string, s: string) => crypto.createHmac('sha256', secret).update(s).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Verify an ECDSA P-256 / SHA-256 signature produced by WebCrypto (IEEE P1363 r||s, base64). */
export function verifySignature(jwk: any, message: string, sigB64: string): boolean {
  try {
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const sig = Buffer.from(sigB64, 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' }, sig);
  } catch {
    return false;
  }
}

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
export function checkPassword(pw: string, stored: string): boolean {
  const [s, h] = stored.split(':');
  const x = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 32);
  return crypto.timingSafeEqual(x, Buffer.from(h, 'hex'));
}
