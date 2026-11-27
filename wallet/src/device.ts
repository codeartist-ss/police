// Device key: WebCrypto ECDSA P-256, non-extractable private key kept in IndexedDB.
// Simulated secure hardware: a real app would use the Secure Enclave / StrongBox / WebAuthn.
import type { Signer } from './client';

interface Stored { deviceId: string; privateKey: CryptoKey; publicJwk: Signer['publicJwk'] }
const open = () => new Promise<IDBDatabase>((res, rej) => {
  const r = indexedDB.open('starry-device', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('keys');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  return new Promise<T>((res, rej) => { const r = f(db.transaction('keys', mode).objectStore('keys')); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const toSigner = (d: Stored): Signer => ({
  deviceId: d.deviceId, publicJwk: d.publicJwk,
  // WebCrypto returns IEEE P1363 (r||s); the server verifies with dsaEncoding 'ieee-p1363'.
  sign: async (canonical) => b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, d.privateKey, new TextEncoder().encode(canonical))),
});

export async function getSigner(username: string): Promise<Signer | null> {
  const d = await tx<Stored | undefined>('readonly', (s) => s.get('device:' + username));
  return d ? toSigner(d) : null;
}
export async function createSigner(username: string): Promise<Signer> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const d: Stored = { deviceId: crypto.randomUUID(), privateKey: pair.privateKey, publicJwk: { kty: j.kty, crv: j.crv, x: j.x, y: j.y } };
  await tx('readwrite', (s) => s.put(d, 'device:' + username));
  return toSigner(d);
}
export const forgetSigner = (username: string) => tx('readwrite', (s) => s.delete('device:' + username));
