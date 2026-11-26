import crypto from 'node:crypto';
import { canonicalize } from './canonical';
import { get, run, type DB } from './db';
import { sha256hex, verifySignature } from './crypto';
import type { HardSignal } from './router';

export type IntentKind = 'transfer' | 'payee_add' | 'limit_change';
export interface IntentRecord {
  kind: IntentKind; payer: string; payee: string; amount: number; currency: string; reference: string;
  nonce: string; issuedAt: number; expiresAt: number; deviceId: string;
}
export const INTENT_TTL_MS = 120_000;

export function prepareIntent(db: DB, o: { sessionId: string; payer: string; deviceId: string; kind: IntentKind; payee: string; amount: number; reference: string; now: number }): IntentRecord {
  const rec: IntentRecord = {
    kind: o.kind, payer: o.payer, payee: o.payee, amount: o.amount, currency: 'PKR', reference: o.reference,
    nonce: crypto.randomUUID(), issuedAt: o.now, expiresAt: o.now + INTENT_TTL_MS, deviceId: o.deviceId,
  };
  const canon = canonicalize(rec);
  run(db, 'INSERT INTO intents(nonce,hash,sessionId,used,expiresAt,record) VALUES (?,?,?,0,?,?)', rec.nonce, sha256hex(canon), o.sessionId, rec.expiresAt, canon);
  return rec;
}

export interface VerifyInput { db: DB; record?: any; signature?: any; sessionId: string; sessionDeviceId: string | null; userId: string; now: number }
export interface VerifyResult {
  present: boolean; sigValid: boolean; signals: HardSignal[]; expired: boolean;
  intentHash: string | null; record: IntentRecord | null; nonce: string | null;
}
export type Verifier = (i: VerifyInput) => VerifyResult;

const REQUIRED = ['kind', 'payer', 'payee', 'amount', 'currency', 'reference', 'nonce', 'issuedAt', 'expiresAt', 'deviceId'];

/** Verify the signed intent: device key, signature (P1363), issued nonce, single use, session and device binding. */
export const verifyIntent: Verifier = (i) => {
  const empty: VerifyResult = { present: false, sigValid: false, signals: [], expired: false, intentHash: null, record: null, nonce: null };
  if (!i.record || !i.signature) return empty;
  const r = i.record;
  if (typeof r !== 'object' || typeof i.signature !== 'string' || REQUIRED.some((k) => r[k] === undefined)) {
    return { ...empty, present: true, signals: ['sig_invalid'] };
  }
  const canon = canonicalize(r);
  const hash = sha256hex(canon);
  const base = { present: true, intentHash: hash, record: r as IntentRecord, nonce: String(r.nonce), expired: false };
  const dev = get(i.db, 'SELECT * FROM devices WHERE id=? AND userId=?', r.deviceId, i.userId);
  if (!dev) return { ...base, sigValid: false, signals: ['sig_invalid'] };
  if (!verifySignature(JSON.parse(dev.publicKeyJwk), canon, i.signature)) return { ...base, sigValid: false, signals: ['sig_invalid'] };
  const row = get(i.db, 'SELECT * FROM intents WHERE nonce=?', r.nonce);
  if (!row) return { ...base, sigValid: false, signals: ['sig_invalid'] };
  const signals: HardSignal[] = [];
  if (row.hash !== hash) signals.push('payload_mismatch');
  if (row.sessionId !== i.sessionId) signals.push('payload_mismatch');
  if (r.deviceId !== i.sessionDeviceId) signals.push('payload_mismatch');
  if (row.used) signals.push('replay');
  return { ...base, sigValid: true, signals: [...new Set(signals)], expired: i.now >= row.expiresAt || i.now >= r.expiresAt };
};

export const markIntentUsed = (db: DB, nonce: string) => run(db, 'UPDATE intents SET used=1 WHERE nonce=?', nonce);

export type Expected = Pick<IntentRecord, 'kind' | 'payer' | 'payee' | 'amount' | 'currency' | 'reference'>;
/** The executed request must equal what was signed, field for field. */
export const recordMatches = (rec: IntentRecord, e: Expected) =>
  rec.kind === e.kind && rec.payer === e.payer && rec.payee === e.payee && Number(rec.amount) === Number(e.amount) &&
  rec.currency === e.currency && rec.reference === e.reference;
