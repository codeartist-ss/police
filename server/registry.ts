import type { Config } from './config';
import { get, run, type DB } from './db';
import { hmacHex, safeEqual } from './crypto';

export const INDICATOR_TTL_MS = 7 * 86_400_000;
export const acctHmac = (cfg: Config, account: string) => hmacHex(cfg.registrySecret, 'acct:' + account);
const sign = (cfg: Config, f: { hmac: string; type: string; confidence: number; expiresAt: number; bankId: string }) =>
  hmacHex(cfg.registrySecret, [f.hmac, f.type, f.confidence, f.expiresAt, f.bankId].join('|'));

/** Publish (or re-activate) a signed indicator. Only an HMAC of the account is shared, never the account itself. */
export function publishIndicator(db: DB, cfg: Config, o: { bankId: string; account: string; now: number; delayMs?: number }) {
  const f = { hmac: acctHmac(cfg, o.account), type: 'payee_account', confidence: 0.9, expiresAt: o.now + INDICATOR_TTL_MS, bankId: o.bankId };
  const exists = get(db, 'SELECT 1 x FROM indicators WHERE hmac=? AND bankId=?', f.hmac, f.bankId);
  const activeAfter = o.now + (o.delayMs ?? 0);
  if (exists) run(db, "UPDATE indicators SET status='active', expiresAt=?, signature=?, activeAfter=? WHERE hmac=? AND bankId=?", f.expiresAt, sign(cfg, f), activeAfter, f.hmac, f.bankId);
  else run(db, "INSERT INTO indicators(hmac,type,confidence,expiresAt,bankId,signature,status,createdAt,activeAfter) VALUES (?,?,?,?,?,?, 'active', ?, ?)", f.hmac, f.type, f.confidence, f.expiresAt, f.bankId, sign(cfg, f), o.now, activeAfter);
  return f.hmac;
}

/** What bankB checks before executing: an active, unexpired, correctly signed indicator for the payee. */
export function lookupIndicator(db: DB, cfg: Config, account: string, now: number) {
  const hmac = acctHmac(cfg, account);
  const rows = db.prepare("SELECT * FROM indicators WHERE hmac=? AND status='active' AND expiresAt>? AND activeAfter<=?").all(hmac, now, now) as any[];
  return rows.find((r) => safeEqual(r.signature, sign(cfg, r))) ?? null;
}

export const clearIndicator = (db: DB, hmac: string) => run(db, "UPDATE indicators SET status='cleared' WHERE hmac=?", hmac);
