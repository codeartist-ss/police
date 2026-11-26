import crypto from 'node:crypto';
import type { Config } from './config';
import { all, get, run, type DB } from './db';
import { hmacHex } from './crypto';

export const OTP_TTL_MS = 90_000;
export const OTP_MAX_ATTEMPTS = 3;
export type OtpPurpose = 'login' | 'transfer' | 'payee_add' | 'limit_change';

export type OtpResult =
  | { ok: true; id: number }
  | { ok: false; reason: 'wrong_digits' | 'expired' | 'locked' | 'context_mismatch' | 'replay'; signal?: 'otp_context_mismatch' | 'replay'; attemptsLeft?: number };

/** Issue a code, store only its HMAC, and drop the (simulated) SMS into the user's inbox. */
export function issueOtp(db: DB, cfg: Config, o: { sessionId: string; userId: string; purpose: OtpPurpose; intentHash: string | null; now: number; describe: string; bank: string }): string {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  run(db, 'INSERT INTO otps(codeHmac,sessionId,purpose,intentHash,expiresAt,attempts,used,createdAt) VALUES (?,?,?,?,?,0,0,?)',
    hmacHex(cfg.otpSecret, code), o.sessionId, o.purpose, o.intentHash, o.now + OTP_TTL_MS, o.now);
  run(db, 'INSERT INTO sms(userId,sessionId,body,createdAt) VALUES (?,?,?,?)', o.userId, o.sessionId,
    `${o.bank}: ${code} is your one-time code to ${o.describe}. Valid for 90 seconds. Never share it.`, o.now);
  return code;
}

/**
 * Check a code against session + purpose + intentHash. Does NOT consume it (call markOtpUsed on execution).
 * Right digits in the wrong context is a hard signal; wrong digits only burn an attempt.
 */
export function verifyOtp(db: DB, cfg: Config, i: { sessionId: string; purpose: OtpPurpose; intentHash: string | null; code: string; now: number }): OtpResult {
  const rows = all(db, 'SELECT * FROM otps WHERE codeHmac=? ORDER BY id DESC', hmacHex(cfg.otpSecret, i.code));
  const want = i.intentHash ?? null;
  const exact = rows.find((r) => r.sessionId === i.sessionId && r.purpose === i.purpose && (r.intentHash ?? null) === want);
  if (exact) {
    if (exact.used) return { ok: false, reason: 'replay', signal: 'replay' };
    if (i.now >= exact.expiresAt) return { ok: false, reason: 'expired' };
    if (exact.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: 'locked' };
    return { ok: true, id: exact.id };
  }
  if (rows.length) return { ok: false, reason: 'context_mismatch', signal: 'otp_context_mismatch' };
  const live = get(db, 'SELECT * FROM otps WHERE sessionId=? AND purpose=? AND intentHash IS ? AND used=0 AND expiresAt>? ORDER BY id DESC LIMIT 1',
    i.sessionId, i.purpose, want, i.now);
  if (!live) return { ok: false, reason: 'wrong_digits', attemptsLeft: 0 };
  if (live.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: 'locked' };
  run(db, 'UPDATE otps SET attempts=attempts+1 WHERE id=?', live.id);
  return { ok: false, reason: 'wrong_digits', attemptsLeft: Math.max(0, OTP_MAX_ATTEMPTS - live.attempts - 1) };
}

export const markOtpUsed = (db: DB, id: number) => run(db, 'UPDATE otps SET used=1 WHERE id=?', id);
