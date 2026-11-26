// Device key: WebCrypto ECDSA P-256, private key non-extractable, stored in IndexedDB.
// (Simulated secure hardware: a real app would use Secure Enclave / StrongBox / WebAuthn.)
interface Stored { deviceId: string; privateKey: CryptoKey; publicJwk: JsonWebKey }
const open = () => new Promise<IDBDatabase>((res, rej) => {
  const r = indexedDB.open('police-device', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('keys');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
const tx = async <T,>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) => {
  const db = await open();
  return new Promise<T>((res, rej) => { const r = f(db.transaction('keys', mode).objectStore('keys')); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
};
export const getDevice = (username: string) => tx<Stored | undefined>('readonly', (s) => s.get('device:' + username));
export const forgetDevice = (username: string) => tx('readwrite', (s) => s.delete('device:' + username));
export async function createDevice(username: string): Promise<Stored> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const d: Stored = { deviceId: crypto.randomUUID(), privateKey: pair.privateKey, publicJwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y } };
  await tx('readwrite', (s) => s.put(d, 'device:' + username));
  return d;
}
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
/** WebCrypto returns IEEE P1363 (r||s); the server verifies with dsaEncoding 'ieee-p1363'. */
export async function signCanonical(key: CryptoKey, canonical: string) {
  return b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(canonical)));
}
export async function sha256hex(s: string) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
