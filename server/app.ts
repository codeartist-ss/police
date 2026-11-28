import express from 'express';
import type { RequestHandler, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BANKS, type Config } from './config';
import { all, get, resetAndSeed, run, type DB, type Row } from './db';
import { checkPassword, safeEqual, verifySignature } from './crypto';
import { canonicalize } from './canonical';
import { sha256hex } from './crypto';
import { issueOtp, markOtpUsed, verifyOtp, type OtpPurpose, type OtpResult } from './otp';
import { markIntentUsed, prepareIntent, recordMatches, verifyIntent, type Expected, type IntentKind, type Verifier, type VerifyResult } from './intent';
import { route, type HardSignal, type Signal, type SoftSignal } from './router';
import { clearIndicator, lookupIndicator, publishIndicator, acctHmac } from './registry';
import { runScenario } from '../sim/scenarios';

export interface Ctx { db: DB; cfg: Config; now: () => number; verifier: Verifier }
type Kind = IntentKind;
type Resolved = { rec: Expected; payeeRow: Row | null; decoy: boolean };

const FAST_COMMIT_MS = 20_000;
const DEGRADED_LIMIT = 5_000;
const MSG = {
  limited: { transfer: 'Verify this device to send money', payee_add: 'Verify this device to add payees', limit_change: 'Verify this device to change limits' } as Record<Kind, string>,
  forbidden: "We couldn't verify this request, so it wasn't sent. If this wasn't you, please contact your bank.",
  locked: 'Your account is on hold while we review recent activity. Please contact your bank.',
  flagged: 'This payee account was flagged for fraud by another bank through the shared Police signal, so the payment was not sent. If you think this is a mistake, you can appeal.',
};
const rs = (n: number) => 'Rs. ' + Math.round(n).toLocaleString('en-US');
const maskAcct = (a: string) => a.replace(/^ACC-[^-]+-/, 'ACC-••••-');

export function createApp(p: { db: DB; cfg: Config; now?: () => number; verifier?: Verifier }) {
  const c: Ctx = { db: p.db, cfg: p.cfg, now: p.now ?? Date.now, verifier: p.verifier ?? verifyIntent };
  const { db, cfg } = c;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '50kb' }));

  // ---------- helpers ----------
  const logEvent = (e: { type: string; userId?: string; sessionId?: string; bankId?: string; signals?: Signal[]; amount?: number; detail?: string }) =>
    run(db, 'INSERT INTO events(ts,type,userId,sessionId,bankId,signals,amount,detail) VALUES (?,?,?,?,?,?,?,?)',
      c.now(), e.type, e.userId ?? null, e.sessionId ?? null, e.bankId ?? null, JSON.stringify(e.signals ?? []), e.amount ?? 0, e.detail ?? '');

  function getDevice(id: string | null | undefined): Row | null {
    if (!id) return null;
    const d = get(db, 'SELECT * FROM devices WHERE id=?', id);
    if (!d) return null;
    if (d.state === 'cooling' && c.now() >= d.trustedAfter) { run(db, "UPDATE devices SET state='trusted' WHERE id=?", id); d.state = 'trusted'; }
    return d;
  }
  /** Out-of-band notice to the customer's phone (simulated inbox). Never contains a 6-digit code. */
  const notify = (user: Row, sessionId: string | null, body: string) =>
    run(db, 'INSERT INTO sms(userId,sessionId,body,createdAt) VALUES (?,?,?,?)', user.id, sessionId, body, c.now());
  const trustedDevicesOf = (userId: string): Row[] =>
    all(db, 'SELECT id FROM devices WHERE userId=?', userId).map((d) => getDevice(d.id)!).filter((d) => d.state === 'trusted');
  /** Devices on the account that are not trusted yet (waiting out the cooling period, or waiting for approval). */
  const waitingDevicesOf = (userId: string): Row[] =>
    all(db, 'SELECT id FROM devices WHERE userId=?', userId).map((d) => getDevice(d.id)!).filter((d) => d.state === 'cooling' || d.state === 'pending_approval');
  const viewModeOf = (sess: Row) => (sess.class === 'shadow' ? sess.viewMode : getDevice(sess.deviceId)?.state === 'trusted' ? 'full' : 'masked');
  const shadowSum = (sess: Row): number => get(db, 'SELECT COALESCE(SUM(amount),0) s FROM ledger_shadow WHERE sessionId=?', sess.id)!.s;
  const balanceFor = (sess: Row, user: Row) => (sess.class === 'shadow' ? user.balance - shadowSum(sess) : user.balance);
  const bankName = (user: Row) => BANKS[user.bankId]?.name ?? user.bankId;

  const auth: RequestHandler = (req, res, next) => {
    const t = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const s = t ? get(db, 'SELECT * FROM sessions WHERE id=? AND authed=1', t) : undefined;
    if (!s) { res.status(401).json({ error: 'unauthorized', message: 'Please sign in again.' }); return; }
    (req as any).sess = s;
    (req as any).user = get(db, 'SELECT * FROM users WHERE id=?', s.userId);
    next();
  };
  const admin: RequestHandler = (req, res, next) => {
    if (!safeEqual(String(req.headers['x-admin-token'] ?? ''), cfg.adminToken)) { res.status(401).json({ error: 'unauthorized' }); return; }
    next();
  };
  const demoOnly: RequestHandler = (_req, res, next) => {
    if (!cfg.demoMode) { res.status(404).json({ error: 'not_found' }); return; }
    next();
  };

  const softSignals = (req: any, sess: Row, user: Row, trusted: boolean): SoftSignal[] => {
    const s: SoftSignal[] = [];
    if (!trusted) s.push('new_device');
    if (String(req.headers['x-demo-ip'] ?? user.homeIp) !== user.homeIp) s.push('network_change');
    if (c.now() - sess.createdAt < FAST_COMMIT_MS) s.push('fast_commit');
    return s;
  };

  // ---------- public ----------
  app.get('/api/config', (_req, res) => res.json({ demoMode: cfg.demoMode, coolingSeconds: cfg.coolingSeconds }));

  // Simulated phone inbox: demo mode only (404 otherwise). A real deployment has no such endpoint; the SMS gateway is out of scope.
  app.get('/api/sms/:username', demoOnly, (req, res) => {
    const u = get(db, 'SELECT id FROM users WHERE username=?', String(req.params.username).toLowerCase());
    if (!u) { res.json({ messages: [] }); return; }
    res.json({ messages: all(db, 'SELECT id, body, createdAt ts FROM sms WHERE userId=? ORDER BY id DESC LIMIT 8', u.id) });
  });

  app.post('/api/login', (req, res) => {
    const { username, password, deviceId } = req.body ?? {};
    const user = get(db, 'SELECT * FROM users WHERE username=?', String(username ?? '').toLowerCase());
    if (!user || !checkPassword(String(password ?? ''), user.passwordHash)) {
      logEvent({ type: 'login_failed', userId: user?.id, detail: 'bad password' });
      res.status(401).json({ error: 'invalid_credentials', message: 'Username or password is incorrect.' }); return;
    }
    const dev = deviceId ? get(db, 'SELECT id FROM devices WHERE id=? AND userId=?', String(deviceId), user.id) : null;
    const id = crypto.randomBytes(24).toString('hex');
    const viewMode = getDevice(dev?.id)?.state === 'trusted' ? 'full' : 'masked';
    run(db, "INSERT INTO sessions(id,userId,deviceId,class,signals,authed,ip,createdAt,viewMode) VALUES (?,?,?, 'limited','[]',0,?,?,?)",
      id, user.id, dev?.id ?? null, String(req.headers['x-demo-ip'] ?? user.homeIp), c.now(), viewMode);
    issueOtp(db, cfg, { sessionId: id, userId: user.id, purpose: 'login', intentHash: null, now: c.now(), describe: 'sign in', bank: bankName(user) });
    res.json({ pendingId: id, otpSent: true });
  });

  app.post('/api/login/verify', (req, res) => {
    const { pendingId, code } = req.body ?? {};
    const sess = get(db, 'SELECT * FROM sessions WHERE id=? AND authed=0', String(pendingId ?? ''));
    if (!sess) { res.status(401).json({ error: 'invalid', message: 'Please start sign-in again.' }); return; }
    const r = verifyOtp(db, cfg, { sessionId: sess.id, purpose: 'login', intentHash: null, code: String(code ?? ''), now: c.now() });
    if (!r.ok) {
      if (r.signal) logEvent({ type: 'otp_context_mismatch', userId: sess.userId, sessionId: sess.id, signals: [r.signal], detail: 'login code used in wrong context' });
      res.status(401).json({ error: 'otp_' + r.reason, message: otpMessage(r) }); return;
    }
    markOtpUsed(db, r.id);
    const cls = getDevice(sess.deviceId)?.state === 'trusted' ? 'real' : 'limited';
    run(db, 'UPDATE sessions SET authed=1, class=? WHERE id=?', cls, sess.id);
    res.json({ token: sess.id, viewMode: viewModeOf({ ...sess, class: cls }) });
  });

  app.post('/api/logout', auth, (req, res) => { run(db, 'UPDATE sessions SET authed=0 WHERE id=?', (req as any).sess.id); res.json({ ok: true }); });

  // ---------- account views ----------
  app.get('/api/me', auth, (req, res) => {
    const { sess, user } = req as any;
    const full = viewModeOf(sess) === 'full';
    const dev = getDevice(sess.deviceId);
    res.json({
      name: user.name, username: user.username, bank: { id: user.bankId, name: bankName(user) },
      viewMode: full ? 'full' : 'masked',
      account: full ? user.account : maskAcct(user.account),
      balance: full ? balanceFor(sess, user) : null,
      dailyLimit: full ? user.dailyLimit : null,
      device: dev ? { id: dev.id, state: dev.state, trustedAfter: dev.trustedAfter } : null,
      otherDevices: waitingDevicesOf(user.id).filter((d) => d.id !== sess.deviceId).map((d) => ({ id: d.id, state: d.state, createdAt: d.createdAt })),
      now: c.now(), coolingSeconds: cfg.coolingSeconds,
    });
  });

  // The decoy carries no flag, no marker note and no special position. Sessions on a trusted device never receive it,
  // so the real app has nothing to hide; a session that is not on a trusted device (or is already diverted) gets it
  // as an ordinary-looking payee, so a script that probes saved payees can touch it.
  app.get('/api/beneficiaries', auth, (req, res) => {
    const { sess, user } = req as any;
    const full = viewModeOf(sess) === 'full';
    const proven = sess.class !== 'shadow' && getDevice(sess.deviceId)?.state === 'trusted';
    const rows = all(db, `SELECT * FROM beneficiaries WHERE userId=? AND (sessionId IS NULL OR sessionId=?)${proven ? ' AND isDecoy=0' : ''} ORDER BY createdAt, id`, user.id, sess.id);
    res.json({ beneficiaries: rows.map((b) => ({ id: b.id, name: b.name, account: full ? b.account : maskAcct(b.account), note: b.note })) });
  });

  app.get('/api/transactions', auth, (req, res) => {
    const { sess, user } = req as any;
    const full = viewModeOf(sess) === 'full';
    const rows = [
      ...all(db, 'SELECT id,payee,amount,reference,createdAt ts,status FROM ledger_real WHERE userId=? ORDER BY createdAt DESC LIMIT 10', user.id),
      ...(sess.class === 'shadow' ? all(db, "SELECT id,payee,amount,reference,createdAt ts,'completed' status FROM ledger_shadow WHERE sessionId=?", sess.id) : []),
    ].sort((a, b) => b.ts - a.ts).slice(0, 10);
    res.json({ transactions: rows.map((t) => ({ ...t, amount: full ? t.amount : null })) });
  });

  // ---------- device enrollment ----------
  app.post('/api/device/register', auth, (req, res) => {
    const { sess, user } = req as any;
    const { deviceId, publicKeyJwk: k } = req.body ?? {};
    if (typeof deviceId !== 'string' || !/^[\w-]{8,64}$/.test(deviceId) || !k || k.kty !== 'EC' || k.crv !== 'P-256' || typeof k.x !== 'string' || typeof k.y !== 'string') {
      res.status(400).json({ error: 'bad_request', message: 'Invalid device key.' }); return;
    }
    const jwk = { kty: 'EC', crv: 'P-256', x: k.x, y: k.y };
    try { crypto.createPublicKey({ key: jwk, format: 'jwk' }); } catch { res.status(400).json({ error: 'bad_request', message: 'Invalid device key.' }); return; }
    const existing = get(db, 'SELECT * FROM devices WHERE id=?', deviceId);
    if (existing && existing.userId !== user.id) { res.status(409).json({ error: 'conflict', message: 'That device id is already registered.' }); return; }
    if (!existing) {
      // A device added while the customer already has a trusted one never becomes trusted by waiting: the existing
      // device has to sign for it. A first device waits out the cooling period instead. Either way the customer is told.
      const needsApproval = trustedDevicesOf(user.id).length > 0;
      run(db, 'INSERT INTO devices VALUES (?,?,?,?,?,?)', deviceId, user.id, JSON.stringify(jwk), needsApproval ? 'pending_approval' : 'cooling', needsApproval ? 0 : c.now() + cfg.coolingSeconds * 1000, c.now());
      if (needsApproval) {
        logEvent({ type: 'device_held', userId: user.id, sessionId: sess.id, bankId: user.bankId, detail: `new device ${deviceId.slice(0, 8)} held: needs approval from an existing trusted device` });
        notify(user, sess.id, `${bankName(user)}: a new device was added to your account. It cannot send money unless you approve it from your verified phone. Not you? Open the app and remove it.`);
      } else {
        logEvent({ type: 'device_enrolled', userId: user.id, sessionId: sess.id, bankId: user.bankId, detail: `new device ${deviceId.slice(0, 8)} in ${cfg.coolingSeconds}s cooling period` });
        notify(user, sess.id, `${bankName(user)}: a new phone was added to your account and can send money after a short waiting period. Not you? Open the app and remove it.`);
      }
    }
    run(db, 'UPDATE sessions SET deviceId=? WHERE id=?', deviceId, sess.id);
    const d = getDevice(deviceId)!;
    res.json({ state: d.state, trustedAfter: d.trustedAfter });
  });

  // The record an existing trusted device signs to approve another one. The server rebuilds it from its own data
  // (the phone shows these fields to the customer) and never trusts a client-built copy.
  const approvalRecord = (userId: string, nd: Row, approverId: string) =>
    ({ kind: 'device_add', userId, newDeviceId: nd.id, newKey: sha256hex(canonicalize(JSON.parse(nd.publicKeyJwk))), approverId });

  app.post('/api/device/approve/prepare', auth, (req, res) => {
    const { user } = req as any;
    const nd = get(db, "SELECT * FROM devices WHERE id=? AND userId=? AND state='pending_approval'", String(req.body?.deviceId ?? ''), user.id);
    const ap = getDevice(String(req.body?.approverId ?? ''));
    if (!nd || !ap || ap.userId !== user.id || ap.state !== 'trusted') { res.status(400).json({ error: 'bad_request', message: 'Nothing to approve.' }); return; }
    res.json({ record: approvalRecord(user.id, nd, ap.id) });
  });

  app.post('/api/device/approve', auth, (req, res) => {
    const { sess, user } = req as any;
    const { record, signature } = req.body ?? {};
    const nd = get(db, "SELECT * FROM devices WHERE id=? AND userId=? AND state='pending_approval'", String(record?.newDeviceId ?? ''), user.id);
    const ap = getDevice(String(record?.approverId ?? ''));
    const ok = !!nd && !!ap && ap.userId === user.id && ap.state === 'trusted' && typeof signature === 'string'
      && canonicalize(record) === canonicalize(approvalRecord(user.id, nd, ap.id))
      && verifySignature(JSON.parse(ap.publicKeyJwk), canonicalize(record), signature);
    if (!ok) {
      logEvent({ type: 'request_rejected', userId: user.id, sessionId: sess.id, bankId: user.bankId, detail: 'device approval refused: no valid signature from a trusted device' });
      res.status(403).json({ error: 'forbidden', message: 'This device could not be approved.' }); return;
    }
    run(db, "UPDATE devices SET state='trusted', trustedAfter=? WHERE id=?", c.now(), nd!.id);
    logEvent({ type: 'device_approved', userId: user.id, sessionId: sess.id, bankId: user.bankId, detail: `device ${nd!.id.slice(0, 8)} approved by ${ap!.id.slice(0, 8)}` });
    res.json({ state: 'trusted' });
  });

  // Removes a device that is still waiting (cooling or pending approval). A trusted device is never removable from a
  // password session: that would let a password thief evict the real phone.
  app.post('/api/device/revoke', auth, (req, res) => {
    const { sess, user } = req as any;
    const d = getDevice(String(req.body?.deviceId ?? ''));
    if (!d || d.userId !== user.id || (d.state !== 'cooling' && d.state !== 'pending_approval')) { res.status(400).json({ error: 'bad_request', message: 'That device cannot be removed here.' }); return; }
    run(db, 'DELETE FROM devices WHERE id=?', d.id);
    run(db, 'UPDATE sessions SET deviceId=NULL WHERE deviceId=?', d.id);
    logEvent({ type: 'device_revoked', userId: user.id, sessionId: sess.id, bankId: user.bankId, detail: `waiting device ${d.id.slice(0, 8)} removed` });
    res.json({ ok: true });
  });

  // ---------- signed intents + OTP ----------
  function resolveExpected(kind: Kind, b: any, user: Row, sess: Row): Resolved | { error: string } {
    const base = { kind, payer: user.account, currency: 'PKR' };
    if (kind === 'transfer') {
      const amount = Number(b.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) return { error: 'Enter a valid amount.' };
      const row = get(db, 'SELECT * FROM beneficiaries WHERE id=? AND userId=? AND (sessionId IS NULL OR sessionId=?)', String(b.payeeId ?? ''), user.id, sess.id);
      if (!row) return { error: 'Choose a payee.' };
      return { rec: { ...base, payee: row.account, amount, reference: String(b.reference ?? '').slice(0, 60) }, payeeRow: row, decoy: !!row.isDecoy };
    }
    if (kind === 'payee_add') {
      const account = String(b.account ?? '').trim().toUpperCase();
      const name = String(b.name ?? '').trim().slice(0, 40);
      if (!/^ACC-[A-Z0-9-]{3,30}$/.test(account) || !name) return { error: 'Enter a payee name and an account like ACC-1234-NAME.' };
      const decoy = !!get(db, 'SELECT 1 x FROM beneficiaries WHERE userId=? AND isDecoy=1 AND account=?', user.id, account);
      return { rec: { ...base, payee: account, amount: 0, reference: name }, payeeRow: null, decoy };
    }
    const amount = Number(b.newLimit ?? b.amount);
    if (!Number.isFinite(amount) || amount < 1000 || amount > 1_000_000) return { error: 'Choose a limit between Rs. 1,000 and Rs. 1,000,000.' };
    return { rec: { ...base, payee: 'LIMIT', amount, reference: 'limit_change' }, payeeRow: null, decoy: false };
  }

  app.post('/api/intent/prepare', auth, (req, res) => {
    const { sess, user } = req as any;
    const kind = req.body?.kind as Kind;
    if (!['transfer', 'payee_add', 'limit_change'].includes(kind)) { res.status(400).json({ error: 'bad_request', message: 'Unknown request type.' }); return; }
    const dev = getDevice(sess.deviceId);
    if (!dev || dev.state !== 'trusted') { res.status(403).json({ error: 'verify_device', message: MSG.limited[kind] }); return; }
    const e = resolveExpected(kind, req.body, user, sess);
    if ('error' in e) { res.status(400).json({ error: 'bad_request', message: e.error }); return; }
    const record = prepareIntent(db, { sessionId: sess.id, payer: e.rec.payer, deviceId: dev.id, kind, payee: e.rec.payee, amount: e.rec.amount, reference: e.rec.reference, now: c.now() });
    res.json({ record, intentHash: sha256hex(canonicalize(record)) });
  });

  app.post('/api/otp/request', auth, (req, res) => {
    const { sess, user } = req as any;
    const purpose = req.body?.purpose as OtpPurpose;
    if (!['transfer', 'payee_add', 'limit_change'].includes(purpose)) { res.status(400).json({ error: 'bad_request', message: 'Unknown purpose.' }); return; }
    const intentHash = req.body?.intentHash ? String(req.body.intentHash) : null;
    let describe = purpose.replace('_', ' ');
    if (intentHash) {
      const row = get(db, 'SELECT * FROM intents WHERE hash=? AND sessionId=? AND used=0', intentHash, sess.id);
      if (!row) { res.status(400).json({ error: 'bad_request', message: 'Start this request again.' }); return; }
      const r = JSON.parse(row.record);
      describe = r.kind === 'transfer' ? `approve ${rs(r.amount)} to ${r.payee}` : r.kind === 'payee_add' ? `add payee ${r.payee}` : `set your limit to ${rs(r.amount)}`;
    }
    if (get(db, 'SELECT COUNT(*) n FROM otps WHERE sessionId=? AND createdAt>?', sess.id, c.now() - 600_000)!.n >= 8) {
      res.status(429).json({ error: 'rate_limited', message: 'Too many codes requested. Please wait a few minutes.' }); return;
    }
    issueOtp(db, cfg, { sessionId: sess.id, userId: user.id, purpose, intentHash, now: c.now(), describe, bank: bankName(user) });
    res.json({ sent: true, expiresInSeconds: 90 });
  });

  // ---------- commit points ----------
  const otpMessage = (r: OtpResult & { ok: false }) =>
    r.reason === 'wrong_digits' ? `That code isn't right.${r.attemptsLeft ? ` ${r.attemptsLeft} attempt${r.attemptsLeft === 1 ? '' : 's'} left.` : ''}`
      : r.reason === 'expired' ? 'That code has expired. Please request a new one.'
      : r.reason === 'locked' ? 'Too many wrong attempts. Please request a new code.'
      : "That code can't be used here.";

  function limitProblem(user: Row, balance: number, spent24h: number, amount: number): string | null {
    if (amount > balance) return 'Insufficient funds.';
    if (spent24h + amount > user.dailyLimit) return `This is above your daily limit of ${rs(user.dailyLimit)}.`;
    return null;
  }

  const successShape = (kind: Kind, sess: Row, user: Row, extra: Row) =>
    kind === 'transfer'
      ? { ok: true, status: 'completed', reference: extra.id, newBalance: viewModeOf(sess) === 'full' ? extra.balance : null }
      : kind === 'payee_add' ? { ok: true, payee: extra.payee } : { ok: true, dailyLimit: extra.dailyLimit };

  function divert(sess: Row, user: Row, kind: Kind, e: Resolved, signals: Signal[], ver: VerifyResult | null, otp: OtpResult | null, res: Response) {
    const first = sess.class !== 'shadow';
    if (!first && kind === 'transfer') {
      const problem = limitProblem(user, balanceFor(sess, user), shadowSum(sess), e.rec.amount);
      if (problem) { res.status(400).json({ error: 'bad_request', message: problem }); return; }
    }
    let extra: Row = {};
    db.transaction(() => {
      if (first) {
        run(db, "UPDATE sessions SET class='shadow', signals=? WHERE id=?", JSON.stringify(signals), sess.id);
        run(db, 'UPDATE users SET locked=1 WHERE id=?', user.id);
        logEvent({ type: 'diversion', userId: user.id, sessionId: sess.id, bankId: user.bankId, signals, detail: `${kind} diverted to shadow; real account locked` });
        sess.class = 'shadow';
      }
      if (ver?.nonce && ver.sigValid) markIntentUsed(db, ver.nonce);
      if (otp?.ok) markOtpUsed(db, otp.id);
      if (kind === 'transfer') {
        const id = 'TX-' + crypto.randomBytes(4).toString('hex').toUpperCase();
        run(db, 'INSERT INTO ledger_shadow(id,userId,sessionId,payee,payeeAccount,amount,reference,createdAt) VALUES (?,?,?,?,?,?,?,?)', id, user.id, sess.id, e.payeeRow?.name ?? '', e.rec.payee, e.rec.amount, e.rec.reference, c.now());
        logEvent({ type: 'diverted_transfer', userId: user.id, sessionId: sess.id, bankId: user.bankId, signals, amount: e.rec.amount, detail: `${rs(e.rec.amount)} to ${e.rec.payee} held in shadow ledger` });
        extra = { id, balance: balanceFor(sess, user) };
      } else if (kind === 'payee_add') {
        const id = 'b_' + crypto.randomBytes(4).toString('hex');
        run(db, 'INSERT INTO beneficiaries VALUES (?,?,?,?,?,0,?,?)', id, user.id, e.rec.reference, e.rec.payee, 'Added payee', sess.id, c.now());
        extra = { payee: { id, name: e.rec.reference, account: viewModeOf(sess) === 'full' ? e.rec.payee : maskAcct(e.rec.payee) } };
      } else extra = { dailyLimit: e.rec.amount };
      if (kind !== 'limit_change' && !e.decoy) {
        // 5. A payee the customer already had saved is held back briefly, so one odd session can't instantly blacklist a real contact.
        const known = !!get(db, 'SELECT 1 x FROM beneficiaries WHERE userId=? AND account=? AND sessionId IS NULL AND isDecoy=0', user.id, e.rec.payee);
        const delayMs = known ? cfg.indicatorDelaySeconds * 1000 : 0;
        publishIndicator(db, cfg, { bankId: user.bankId, account: e.rec.payee, now: c.now(), delayMs });
        if (delayMs) logEvent({ type: 'indicator_delayed', userId: user.id, sessionId: sess.id, bankId: user.bankId, detail: `saved payee ${e.rec.payee}: indicator held back ${cfg.indicatorDelaySeconds}s` });
      }
    })();
    res.json(successShape(kind, sess, user, extra));
  }

  function degrade(res: Response, user: Row, sess: Row, kind: Kind, e: Resolved, err: unknown) {
    logEvent({ type: 'verifier_degraded', userId: user.id, sessionId: sess.id, bankId: user.bankId, detail: String((err as Error)?.message ?? err) });
    if (kind === 'transfer' && e.rec.amount <= DEGRADED_LIMIT) {
      const id = 'TX-' + crypto.randomBytes(4).toString('hex').toUpperCase();
      run(db, "INSERT INTO ledger_real VALUES (?,?,?,?,?,?, 'held', ?, ?)", id, user.id, e.payeeRow?.name ?? '', e.rec.payee, e.rec.amount, e.rec.reference, sess.id, c.now());
      res.status(202).json({ ok: true, status: 'held', reference: id, message: 'Your payment is on hold for a quick safety review. No money has moved yet.' }); return;
    }
    res.status(503).json({ error: 'degraded', message: `Safety checks are temporarily limited. Payments are capped at ${rs(DEGRADED_LIMIT)} and held for review; other changes are paused.` });
  }

  const commit = (kind: Kind): RequestHandler => (req, res) => {
    const { sess, user } = req as any;
    const b = req.body ?? {};
    const e = resolveExpected(kind, b, user, sess);
    if ('error' in e) { res.status(400).json({ error: 'bad_request', message: e.error }); return; }
    const dev = getDevice(sess.deviceId);
    const trusted = dev?.state === 'trusted';

    let ver: VerifyResult;
    try { ver = c.verifier({ db, record: b.record, signature: b.signature, sessionId: sess.id, sessionDeviceId: sess.deviceId, userId: user.id, now: c.now() }); }
    catch (err) { degrade(res, user, sess, kind, e, err); return; }

    const hard: HardSignal[] = [...ver.signals];
    if (ver.sigValid && ver.record && !recordMatches(ver.record, e.rec)) hard.push('payload_mismatch');
    if (e.decoy) hard.push('honey_touch');
    let otp: OtpResult | null = null;
    if (b.otp !== undefined && b.otp !== null && b.otp !== '') {
      otp = verifyOtp(db, cfg, { sessionId: sess.id, purpose: kind, intentHash: ver.intentHash, code: String(b.otp), now: c.now() });
      if (!otp.ok && otp.signal) hard.push(otp.signal);
    }
    const soft = softSignals(req, sess, user, trusted);
    const d = route({ sessionClass: sess.class, proven: trusted && ver.sigValid, hard: [...new Set(hard)], soft });
    const amount = kind === 'transfer' ? e.rec.amount : 0;
    if (hard.includes('honey_touch')) logEvent({ type: 'honey_touch', userId: user.id, sessionId: sess.id, bankId: user.bankId, signals: d.signals, detail: 'decoy payee used' });

    if (d.outcome === 'shadow') { divert(sess, user, kind, e, d.signals, ver, otp, res); return; }
    if (d.outcome === 'forbidden') {
      logEvent({ type: 'request_rejected', userId: user.id, sessionId: sess.id, bankId: user.bankId, signals: d.signals, amount, detail: `${kind} refused (no diversion)` });
      res.status(403).json({ error: 'forbidden', message: MSG.forbidden }); return;
    }
    if (d.outcome === 'limited') {
      if (trusted && !ver.present) { res.status(400).json({ error: 'approval_required', message: 'Approve this request with your device first.' }); return; }
      res.status(403).json({ error: 'verify_device', message: MSG.limited[kind] }); return;
    }

    // outcome === 'real'
    run(db, "UPDATE sessions SET class='real' WHERE id=?", sess.id);
    if (ver.expired) { res.status(400).json({ error: 'expired', message: 'This request expired. Please start again.' }); return; }
    if (!otp) { res.status(400).json({ error: 'otp_required', message: 'Enter the 6-digit code we texted you.' }); return; }
    if (!otp.ok) { res.status(400).json({ error: 'otp_' + otp.reason, message: otpMessage(otp) }); return; }
    if (user.locked) { res.status(423).json({ error: 'account_locked', message: MSG.locked }); return; }
    if (kind !== 'limit_change' && BANKS[user.bankId]?.checksRegistry && lookupIndicator(db, cfg, e.rec.payee, c.now())) {
      logEvent({ type: 'blocked_transfer', userId: user.id, sessionId: sess.id, bankId: user.bankId, amount, detail: `shared indicator matched payee; ${kind} blocked` });
      res.status(409).json({ error: 'payee_flagged', message: MSG.flagged, account: e.rec.payee }); return;
    }
    let extra: Row = {};
    if (kind === 'payee_add' && get(db, 'SELECT 1 x FROM beneficiaries WHERE userId=? AND account=? AND sessionId IS NULL', user.id, e.rec.payee)) {
      res.status(400).json({ error: 'bad_request', message: 'That payee is already saved.' }); return;
    }
    if (kind === 'transfer') {
      const spent = get(db, "SELECT COALESCE(SUM(amount),0) s FROM ledger_real WHERE userId=? AND status='completed' AND createdAt>?", user.id, c.now() - 86_400_000)!.s;
      const problem = limitProblem(user, user.balance, spent, e.rec.amount);
      if (problem) { res.status(400).json({ error: 'bad_request', message: problem }); return; }
    }
    db.transaction(() => {
      markIntentUsed(db, ver.nonce!);
      markOtpUsed(db, otp!.ok ? (otp as any).id : 0);
      if (kind === 'transfer') {
        const id = 'TX-' + crypto.randomBytes(4).toString('hex').toUpperCase();
        run(db, 'UPDATE users SET balance=balance-? WHERE id=?', e.rec.amount, user.id);
        run(db, "INSERT INTO ledger_real VALUES (?,?,?,?,?,?, 'completed', ?, ?)", id, user.id, e.payeeRow!.name, e.rec.payee, e.rec.amount, e.rec.reference, sess.id, c.now());
        extra = { id, balance: user.balance - e.rec.amount };
      } else if (kind === 'payee_add') {
        const id = 'b_' + crypto.randomBytes(4).toString('hex');
        run(db, 'INSERT INTO beneficiaries VALUES (?,?,?,?,?,0,NULL,?)', id, user.id, e.rec.reference, e.rec.payee, 'Added payee', c.now());
        extra = { payee: { id, name: e.rec.reference, account: e.rec.payee } };
      } else {
        run(db, 'UPDATE users SET dailyLimit=? WHERE id=?', e.rec.amount, user.id);
        extra = { dailyLimit: e.rec.amount };
      }
    })();
    res.json(successShape(kind, sess, user, extra));
  };
  app.post('/api/transfer', auth, commit('transfer'));
  app.post('/api/payees', auth, commit('payee_add'));
  app.post('/api/limit', auth, commit('limit_change'));

  // Honey endpoint: the hidden off-screen control posts here. No legitimate user can reach it.
  app.post('/api/honey/touch', auth, (req, res) => {
    const { sess, user } = req as any;
    const trusted = getDevice(sess.deviceId)?.state === 'trusted';
    const d = route({ sessionClass: sess.class, proven: trusted, hard: ['honey_touch'], soft: softSignals(req, sess, user, trusted) });
    logEvent({ type: 'honey_touch', userId: user.id, sessionId: sess.id, bankId: user.bankId, signals: d.signals, detail: 'hidden control used' });
    if (d.outcome === 'shadow') {
      if (sess.class !== 'shadow') {
        run(db, "UPDATE sessions SET class='shadow', signals=? WHERE id=?", JSON.stringify(d.signals), sess.id);
        run(db, 'UPDATE users SET locked=1 WHERE id=?', user.id);
        logEvent({ type: 'diversion', userId: user.id, sessionId: sess.id, bankId: user.bankId, signals: d.signals, detail: 'honey touch diverted to shadow; real account locked' });
      }
      res.json({ ok: true }); return;
    }
    logEvent({ type: 'request_rejected', userId: user.id, sessionId: sess.id, bankId: user.bankId, signals: d.signals, detail: 'honey touch refused (no diversion)' });
    res.status(403).json({ error: 'forbidden', message: MSG.forbidden });
  });

  // ---------- appeals ----------
  app.post('/api/appeals', (req, res) => {
    const account = String(req.body?.account ?? '').trim().toUpperCase();
    const message = String(req.body?.message ?? '').slice(0, 500);
    const contact = String(req.body?.contact ?? '').slice(0, 80);
    const hmac = acctHmac(cfg, account);
    if (!account || !get(db, 'SELECT 1 x FROM indicators WHERE hmac=?', hmac)) { res.status(404).json({ error: 'not_found', message: "We couldn't find a flag on that account." }); return; }
    const r = run(db, "INSERT INTO appeals(indicatorHmac,account,message,contact,status,createdAt) VALUES (?,?,?,?, 'open', ?)", hmac, account, message, contact, c.now());
    logEvent({ type: 'appeal_created', detail: `appeal #${r.lastInsertRowid} for ${account}` });
    res.json({ ok: true, appealId: Number(r.lastInsertRowid), message: 'Appeal received. The bank will review it.' });
  });

  // ---------- admin ----------
  app.get('/api/admin/feed', admin, (_req, res) => {
    const evs = (rows: Row[]) => rows.map((e) => ({ ...e, signals: JSON.parse(e.signals) }));
    const alerts = evs(all(db, 'SELECT * FROM events ORDER BY id DESC LIMIT 60'));
    const saved = get(db, "SELECT COALESCE(SUM(amount),0) s FROM events WHERE type IN ('diverted_transfer','request_rejected','blocked_transfer','replayed_transfer')")!.s;
    const caseEvents = evs(all(db, "SELECT * FROM events WHERE sessionId IS NOT NULL AND type IN ('diversion','request_rejected','honey_touch','diverted_transfer','otp_context_mismatch') ORDER BY id"));
    const cases = new Map<string, Row>();
    for (const e of caseEvents) {
      const k = cases.get(e.sessionId) ?? { sessionId: e.sessionId, userId: e.userId, signals: new Set<string>(), amount: 0, firstTs: e.ts, lastTs: e.ts, outcome: 'rejected' };
      e.signals.forEach((s: string) => k.signals.add(s));
      k.amount += e.amount; k.lastTs = e.ts;
      if (e.type === 'diversion') k.outcome = 'diverted';
      cases.set(e.sessionId, k);
    }
    const users = all(db, 'SELECT id,name,bankId,locked FROM users');
    const reviewed = new Map<string, Row>(all(db, "SELECT * FROM events WHERE type='case_reviewed'").map((e) => [e.sessionId, e]));
    res.json({
      now: c.now(), saved, alerts,
      cases: [...cases.values()].map((k) => {
        const rev = reviewed.get(k.sessionId);
        return { ...k, signals: [...k.signals], user: users.find((u) => u.id === k.userId)?.name ?? '', reviewed: !!rev, reviewNote: rev?.detail ?? '' };
      }).reverse(),
      indicators: all(db, 'SELECT hmac,type,confidence,expiresAt,bankId,status,createdAt,activeAfter FROM indicators ORDER BY createdAt DESC')
        .map((i) => ({ ...i, hmac: i.hmac.slice(0, 16), state: i.status === 'active' && i.activeAfter > c.now() ? 'pending' : i.status })),
      held: all(db, "SELECT l.id, l.userId, u.name userName, l.payee, l.payeeAccount, l.amount, l.reference, l.createdAt FROM ledger_real l JOIN users u ON u.id=l.userId WHERE l.status='held' ORDER BY l.createdAt DESC"),
      holdCases: all(db, 'SELECT h.*, u.name userName FROM hold_cases h JOIN users u ON u.id=h.userId ORDER BY h.id DESC LIMIT 20'),
      appeals: all(db, 'SELECT * FROM appeals ORDER BY id DESC'),
      users: users.map((u) => ({ ...u, locked: !!u.locked })),
      shadow: all(db, 'SELECT id,userId,payee,payeeAccount,amount,createdAt,status FROM ledger_shadow ORDER BY createdAt DESC LIMIT 10'),
    });
  });

  app.post('/api/admin/appeals/:id/clear', admin, (req, res) => {
    const a = get(db, 'SELECT * FROM appeals WHERE id=?', Number(req.params.id));
    if (!a) { res.status(404).json({ error: 'not_found' }); return; }
    clearIndicator(db, a.indicatorHmac);
    run(db, "UPDATE appeals SET status='cleared' WHERE id=?", a.id);
    logEvent({ type: 'appeal_cleared', detail: `appeal #${a.id} cleared; indicator for ${a.account} lifted` });
    res.json({ ok: true });
  });

  app.post('/api/admin/users/:id/unlock', admin, (req, res) => {
    run(db, 'UPDATE users SET locked=0 WHERE id=?', String(req.params.id));
    logEvent({ type: 'account_unlocked', userId: String(req.params.id), detail: 'unlocked by bank staff' });
    res.json({ ok: true });
  });


  // ---------- 2. held payments queue ----------
  app.post('/api/admin/held/:id/release', admin, (req, res) => {
    const row = get(db, "SELECT * FROM ledger_real WHERE id=? AND status='held'", String(req.params.id));
    if (!row) { res.status(404).json({ error: 'not_found', message: 'No such held payment.' }); return; }
    const user = get(db, 'SELECT * FROM users WHERE id=?', row.userId)!;
    if (user.locked) { res.status(423).json({ error: 'account_locked', message: 'Unlock the account before releasing payments.' }); return; }
    if (BANKS[user.bankId]?.checksRegistry && lookupIndicator(db, cfg, row.payeeAccount, c.now())) { res.status(409).json({ error: 'payee_flagged', message: 'The payee is flagged in the shared registry.' }); return; }
    if (row.amount > user.balance) { res.status(400).json({ error: 'bad_request', message: 'Insufficient funds.' }); return; }
    db.transaction(() => {
      run(db, 'UPDATE users SET balance=balance-? WHERE id=?', row.amount, user.id);
      run(db, "UPDATE ledger_real SET status='completed' WHERE id=?", row.id);
      logEvent({ type: 'held_released', userId: user.id, bankId: user.bankId, detail: `${row.id}: ${rs(row.amount)} to ${row.payeeAccount} released by staff` });
    })();
    res.json({ ok: true });
  });
  app.post('/api/admin/held/:id/reject', admin, (req, res) => {
    const row = get(db, "SELECT * FROM ledger_real WHERE id=? AND status='held'", String(req.params.id));
    if (!row) { res.status(404).json({ error: 'not_found', message: 'No such held payment.' }); return; }
    run(db, "UPDATE ledger_real SET status='rejected' WHERE id=?", row.id);
    logEvent({ type: 'held_rejected', userId: row.userId, detail: `${row.id}: ${rs(row.amount)} to ${row.payeeAccount} rejected by staff; no money moved` });
    res.json({ ok: true });
  });

  // ---------- 3. review a diverted session (after staff confirm identity out of band) ----------
  app.post('/api/admin/cases/:sessionId/review', admin, (req, res) => {
    const sid = String(req.params.sessionId);
    const sess = get(db, "SELECT * FROM sessions WHERE id=? AND class='shadow'", sid);
    if (!sess) { res.status(404).json({ error: 'not_found', message: 'No diverted session with that id.' }); return; }
    if (get(db, "SELECT 1 x FROM events WHERE type='case_reviewed' AND sessionId=?", sid)) { res.status(409).json({ error: 'already_reviewed', message: 'This case was already reviewed.' }); return; }
    const decision = req.body?.decision === 'fraud' ? 'fraud' : 'legitimate';
    const replay = decision === 'legitimate' && !!req.body?.replay;
    const user = get(db, 'SELECT * FROM users WHERE id=?', sess.userId)!;
    const rows = all(db, "SELECT * FROM ledger_shadow WHERE sessionId=? AND status='diverted' ORDER BY createdAt", sid);
    const total = rows.reduce((n, r) => n + r.amount, 0);
    if (replay && total > user.balance) { res.status(400).json({ error: 'bad_request', message: 'Insufficient funds to replay these transfers.' }); return; }
    db.transaction(() => {
      const accounts = new Set<string>([...rows.map((r) => r.payeeAccount), ...all(db, 'SELECT account FROM beneficiaries WHERE sessionId=?', sid).map((b) => b.account)]);
      if (decision === 'legitimate') {
        run(db, 'UPDATE users SET locked=0 WHERE id=?', user.id);
        accounts.forEach((a) => clearIndicator(db, acctHmac(cfg, a)));
        if (replay) {
          for (const r of rows) {
            run(db, 'UPDATE users SET balance=balance-? WHERE id=?', r.amount, user.id);
            run(db, "INSERT INTO ledger_real VALUES (?,?,?,?,?,?, 'completed', NULL, ?)", 'TX-' + crypto.randomBytes(4).toString('hex').toUpperCase(), user.id, r.payee, r.payeeAccount, r.amount, r.reference, c.now());
            logEvent({ type: 'replayed_transfer', userId: user.id, sessionId: sid, bankId: user.bankId, amount: -r.amount, detail: `${rs(r.amount)} to ${r.payeeAccount} replayed as a real transfer` });
          }
          run(db, "UPDATE ledger_shadow SET status='replayed' WHERE sessionId=? AND status='diverted'", sid);
          run(db, 'UPDATE beneficiaries SET sessionId=NULL WHERE sessionId=?', sid); // payees added in that session become real
        } else {
          run(db, "UPDATE ledger_shadow SET status='dismissed' WHERE sessionId=? AND status='diverted'", sid);
          run(db, 'DELETE FROM beneficiaries WHERE sessionId=?', sid);
        }
      } else {
        run(db, "UPDATE ledger_shadow SET status='confirmed_fraud' WHERE sessionId=? AND status='diverted'", sid);
        run(db, 'DELETE FROM beneficiaries WHERE sessionId=?', sid);
      }
      run(db, 'UPDATE sessions SET authed=0 WHERE id=?', sid); // end the diverted session either way
      logEvent({ type: 'case_reviewed', userId: user.id, sessionId: sid, bankId: user.bankId,
        detail: decision === 'fraud' ? 'confirmed fraud: indicator kept, account stays locked until staff unlock it' : `customer verified: account unlocked, indicators cleared${replay ? `, ${rs(total)} replayed as real` : ', shadow transfers dismissed'}` });
    })();
    res.json({ ok: true, decision, replayed: replay ? total : 0 });
  });

  // ---------- 4. "Why is my account on hold?" (customer side; says nothing about decoys or shadow sessions) ----------
  const HOLD_REPLY = 'We have your request. A bank team member will review recent activity on your account and contact you. You do not need to do anything else.';
  app.post('/api/hold-cases', auth, (req, res) => {
    const { sess, user } = req as any;
    const open = get(db, "SELECT * FROM hold_cases WHERE userId=? AND status='open'", user.id);
    if (open) { res.json({ ok: true, caseId: open.id, status: 'open', message: HOLD_REPLY }); return; }
    const r = run(db, "INSERT INTO hold_cases(userId,sessionId,message,status,createdAt) VALUES (?,?,?, 'open', ?)", user.id, sess.id, String(req.body?.message ?? '').slice(0, 500), c.now());
    logEvent({ type: 'hold_request', userId: user.id, sessionId: sess.id, bankId: user.bankId, detail: `customer asked why their account is on hold (request #${r.lastInsertRowid})` });
    res.json({ ok: true, caseId: Number(r.lastInsertRowid), status: 'open', message: HOLD_REPLY });
  });
  app.get('/api/hold-cases/mine', auth, (req, res) => {
    const h = get(db, 'SELECT status FROM hold_cases WHERE userId=? ORDER BY id DESC LIMIT 1', (req as any).user.id);
    res.json({ status: h?.status ?? null });
  });
  app.post('/api/admin/hold-cases/:id/close', admin, (req, res) => {
    run(db, "UPDATE hold_cases SET status='closed' WHERE id=?", Number(req.params.id));
    logEvent({ type: 'hold_closed', detail: `hold request #${req.params.id} closed by staff` });
    res.json({ ok: true });
  });

  // ---------- demo + lab (DEMO_MODE only) ----------
  app.post('/api/demo/reset', demoOnly, (_req, res) => { resetAndSeed(db, c.now()); res.json({ ok: true }); });
  app.post('/api/demo/trust-device', demoOnly, (req, res) => {
    run(db, "UPDATE devices SET state='trusted', trustedAfter=? WHERE id=?", c.now(), String(req.body?.deviceId ?? ''));
    res.json({ ok: true });
  });
  app.post('/api/lab/run/:name', demoOnly, async (req, res) => {
    try { res.json(await runScenario(String(req.params.name), `http://127.0.0.1:${cfg.port}`, cfg.adminToken)); }
    catch (err) { res.status(500).json({ error: 'sim_failed', message: String((err as Error).message) }); }
  });

  // ---------- static frontend ----------
  const walletDist = fileURLToPath(new URL('../wallet/dist', import.meta.url));
  if (fs.existsSync(walletDist)) app.use('/wallet', express.static(walletDist));
  const dist = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (fs.existsSync(dist)) app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api') && fs.existsSync(dist + '/index.html')) { res.sendFile(dist + '/index.html'); return; }
    next();
  });
  app.use((_req, res) => { res.status(404).json({ error: 'not_found' }); });
  return app;
}
