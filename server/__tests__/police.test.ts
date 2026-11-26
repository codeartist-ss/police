import { afterEach, describe, expect, it } from 'vitest';
import { route } from '../router';
import { issueOtp, verifyOtp } from '../otp';
import { all } from '../db';
import { startApp, trustedSara } from './helpers';

let app: Awaited<ReturnType<typeof startApp>>;
afterEach(() => app?.close());
const xfer = (payeeId: string, amount: number, extra: any) => ({ payeeId, amount, currency: 'PKR', reference: 'test', ...extra });

describe('router (pure)', () => {
  const base = { sessionClass: 'real' as const, proven: false, hard: [] as any[], soft: [] as any[] };
  it('proven + no signals -> real', () => expect(route({ ...base, proven: true }).outcome).toBe('real'));
  it('unproven, no hard -> limited', () => expect(route({ ...base, soft: ['new_device'] }).outcome).toBe('limited'));
  it('exactly one hard signal, nothing else -> forbidden, not shadow', () => expect(route({ ...base, proven: true, hard: ['replay'] }).outcome).toBe('forbidden'));
  it('hard + soft on unproven -> shadow', () => expect(route({ ...base, hard: ['otp_context_mismatch'], soft: ['new_device'] }).outcome).toBe('shadow'));
  it('hard + soft on a proven session with a valid signature -> forbidden', () => expect(route({ ...base, proven: true, hard: ['payload_mismatch'], soft: ['fast_commit'] }).outcome).toBe('forbidden'));
});

describe('OTP binding (unit)', () => {
  it('wrong digits only count as attempts; right digits in the wrong context are a hard signal', async () => {
    app = await startApp();
    const { db, cfg } = app;
    const code = issueOtp(db, cfg, { sessionId: 's1', userId: 'u_sara', purpose: 'transfer', intentHash: 'h1', now: 1000, describe: 'x', bank: 'BankA' });
    const wrong = code === '000000' ? '111111' : '000000';
    const mk = (o: any) => ({ sessionId: 's1', purpose: 'transfer' as const, intentHash: 'h1', code, now: 2000, ...o });
    expect(verifyOtp(db, cfg, mk({ code: wrong }))).toMatchObject({ ok: false, reason: 'wrong_digits' });
    expect(verifyOtp(db, cfg, mk({ sessionId: 's2' }))).toMatchObject({ reason: 'context_mismatch', signal: 'otp_context_mismatch' });
    expect(verifyOtp(db, cfg, mk({ purpose: 'payee_add' }))).toMatchObject({ signal: 'otp_context_mismatch' });
    expect(verifyOtp(db, cfg, mk({ intentHash: 'other' }))).toMatchObject({ signal: 'otp_context_mismatch' });
    expect(verifyOtp(db, cfg, mk({ now: 1000 + 90_000 }))).toMatchObject({ reason: 'expired' });
    expect(verifyOtp(db, cfg, mk({})).ok).toBe(true);
    // attempts: three wrong tries lock the code, even for the right digits
    const c2 = issueOtp(db, cfg, { sessionId: 's3', userId: 'u_sara', purpose: 'login', intentHash: null, now: 1000, describe: 'x', bank: 'BankA' });
    const bad = c2 === '999999' ? '888888' : '999999';
    for (let i = 0; i < 3; i++) verifyOtp(db, cfg, { sessionId: 's3', purpose: 'login', intentHash: null, code: bad, now: 2000 });
    expect(verifyOtp(db, cfg, { sessionId: 's3', purpose: 'login', intentHash: null, code: c2, now: 2000 })).toMatchObject({ reason: 'locked' });
  });
});

describe('verifier + router end to end', () => {
  it('valid path: signed intent + bound OTP executes for real', async () => {
    app = await startApp();
    const { a, ali } = await trustedSara(app);
    const proof = await a.approve('transfer', 'sara', { payeeId: ali.id, amount: 5000, reference: 'test' });
    const r = await a.call('POST', '/api/transfer', xfer(ali.id, 5000, proof));
    expect(r.status).toBe(200);
    expect(r.json.status).toBe('completed');
    expect(app.user('u_sara').balance).toBe(245000);
  });

  it('replay: resending the same signed request is a hard signal', async () => {
    app = await startApp();
    const { a, ali } = await trustedSara(app);
    const proof = await a.approve('transfer', 'sara', { payeeId: ali.id, amount: 1000, reference: 'test' });
    expect((await a.call('POST', '/api/transfer', xfer(ali.id, 1000, proof))).status).toBe(200);
    const again = await a.call('POST', '/api/transfer', xfer(ali.id, 1000, proof));
    expect(again.status).toBe(403);
    expect(app.events('request_rejected')[0].signals).toContain('replay');
    expect(app.user('u_sara').balance).toBe(249000);
  });

  it('wrong payee: swapped payload is payload_mismatch, single hard signal, no diversion', async () => {
    app = await startApp();
    const { a, ali, hira } = await trustedSara(app);
    const proof = await a.approve('transfer', 'sara', { payeeId: ali.id, amount: 5000, reference: 'test' });
    const r = await a.call('POST', '/api/transfer', xfer(hira.id, 5000, proof));
    expect(r.status).toBe(403);
    expect(app.events('request_rejected')[0].signals).toEqual(['payload_mismatch']);
    expect(app.user('u_sara').locked).toBe(0);
    expect(all(app.db, 'SELECT * FROM ledger_shadow')).toHaveLength(0);
    expect(app.user('u_sara').balance).toBe(250000);
  });

  it('wrong session: an OTP issued to another session is otp_context_mismatch', async () => {
    app = await startApp();
    const { a, ali } = await trustedSara(app);
    const other = app.agent();
    other.adopt(a);
    await other.login('sara', 'demo1234');
    const stolen = await a.approve('transfer', 'sara', { payeeId: ali.id, amount: 2000, reference: 'test' });
    const mine = await other.approve('transfer', 'sara', { payeeId: ali.id, amount: 2000, reference: 'test' });
    const r = await other.call('POST', '/api/transfer', xfer(ali.id, 2000, { ...mine, otp: stolen.otp }));
    expect(r.status).toBe(403);
    expect(app.events('request_rejected').at(-1)!.signals).toContain('otp_context_mismatch');
  });

  it('expired intent is refused without any signal', async () => {
    app = await startApp();
    const { a, ali } = await trustedSara(app);
    const proof = await a.approve('transfer', 'sara', { payeeId: ali.id, amount: 1000, reference: 'test' });
    app.advance(121_000);
    const r = await a.call('POST', '/api/transfer', xfer(ali.id, 1000, proof));
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('expired');
    expect(app.events('request_rejected')).toHaveLength(0);
  });

  it('cooling or unenrolled device gets limited mode and cannot send', async () => {
    app = await startApp();
    const a = app.agent();
    await a.login('sara', 'demo1234');
    app.advance(60_000);
    const me = await a.call('GET', '/api/me');
    expect(me.json.viewMode).toBe('masked');
    expect(me.json.balance).toBeNull();
    const r = await a.call('POST', '/api/transfer', { payeeId: 'b_s_ali', amount: 100, currency: 'PKR', reference: 'x' });
    expect(r.status).toBe(403);
    expect(r.json.message).toBe('Verify this device to send money');
  });

  it('hard + soft on an unproven session diverts: shadow ledger, account locked, indicator, same response shape', async () => {
    app = await startApp();
    const atk = app.agent('203.0.113.77');
    await atk.login('sara', 'demo1234');
    const code = await atk.latestCode('sara');
    const add = await atk.call('POST', '/api/payees', { account: 'ACC-9981-MULE', name: 'Rent', otp: code });
    expect(add.status).toBe(200);
    const send = await atk.call('POST', '/api/transfer', { payeeId: add.json.payee.id, amount: 90000, currency: 'PKR', reference: 'x', otp: code });
    expect(send.status).toBe(200);
    expect(send.json).toMatchObject({ ok: true, status: 'completed' });
    expect(Object.keys(send.json).sort()).toEqual(['newBalance', 'ok', 'reference', 'status']);
    expect(app.user('u_sara').locked).toBe(1);
    expect(app.user('u_sara').balance).toBe(250000);
    expect(all(app.db, 'SELECT * FROM ledger_shadow')).toHaveLength(1);
    expect(all(app.db, "SELECT * FROM indicators WHERE status='active'")).toHaveLength(1);
    expect(app.events('diversion')[0].signals).toEqual(expect.arrayContaining(['otp_context_mismatch', 'new_device']));
  });

  it('honey: using the decoy payee diverts a bot and logs honey_touch', async () => {
    app = await startApp();
    const bot = app.agent('203.0.113.77');
    await bot.login('sara', 'demo1234');
    const first = (await bot.call('GET', '/api/beneficiaries')).json.beneficiaries[0];
    expect(first.h).toBe(1);
    const r = await bot.call('POST', '/api/transfer', { payeeId: first.id, amount: 1000, currency: 'PKR', reference: 'auto' });
    expect(r.status).toBe(200);
    expect(app.events('honey_touch')).toHaveLength(1);
  });

  it('cleared-appeal path: bankB blocks a flagged payee, then allows it right after the admin clears the appeal', async () => {
    app = await startApp();
    const atk = app.agent('203.0.113.77');
    await atk.login('sara', 'demo1234');
    const code = await atk.latestCode('sara');
    await atk.call('POST', '/api/payees', { account: 'ACC-9981-MULE', name: 'Rent', otp: code });

    const bil = app.agent();
    await bil.login('bilal', 'demo1234');
    await bil.enrollTrusted();
    app.advance(60_000);
    const loan = (await bil.call('GET', '/api/beneficiaries')).json.beneficiaries.find((b: any) => b.name === 'Quick Loans Agent');
    const p1 = await bil.approve('transfer', 'bilal', { payeeId: loan.id, amount: 3000, reference: 'test' });
    const blocked = await bil.call('POST', '/api/transfer', xfer(loan.id, 3000, p1));
    expect(blocked.status).toBe(409);
    expect(blocked.json.error).toBe('payee_flagged');

    const ap = await bil.call('POST', '/api/appeals', { account: 'ACC-9981-MULE', message: 'This is a legitimate agent', contact: 'bilal' });
    expect(ap.status).toBe(200);
    const clear = await fetch(`${app.base}/api/admin/appeals/${ap.json.appealId}/clear`, { method: 'POST', headers: { 'X-Admin-Token': app.cfg.adminToken } });
    expect(clear.status).toBe(200);

    const p2 = await bil.approve('transfer', 'bilal', { payeeId: loan.id, amount: 3000, reference: 'test' });
    const ok = await bil.call('POST', '/api/transfer', xfer(loan.id, 3000, p2));
    expect(ok.status).toBe(200);
    expect(app.user('u_bilal').balance).toBe(87000);
  });

  it('verifier failure degrades safely: held under the lower cap, refused above it, never executed', async () => {
    app = await startApp({ verifier: () => { throw new Error('boom'); } });
    const a = app.agent();
    await a.login('sara', 'demo1234');
    await a.enrollTrusted();
    app.advance(60_000);
    const small = await a.call('POST', '/api/transfer', xfer('b_s_ali', 2000, {}));
    expect(small.status).toBe(202);
    expect(small.json.status).toBe('held');
    const big = await a.call('POST', '/api/transfer', xfer('b_s_ali', 50000, {}));
    expect(big.status).toBe(503);
    expect(app.user('u_sara').balance).toBe(250000);
  });
});

describe('WebCrypto interop (what the browser actually does)', () => {
  it('a WebCrypto ECDSA P-256 signature (P1363) verifies on the server and executes', async () => {
    app = await startApp();
    const { canonicalize } = await import('../canonical');
    const a = app.agent();
    await a.login('sara', 'demo1234');
    const pair = await globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const jwk = await globalThis.crypto.subtle.exportKey('jwk', pair.publicKey);
    const deviceId = 'web-' + Math.random().toString(16).slice(2, 12);
    const reg = await a.call('POST', '/api/device/register', { deviceId, publicKeyJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } });
    expect(reg.json.state).toBe('cooling');
    // cooling device: limited mode, cannot even prepare an intent
    expect((await a.call('POST', '/api/intent/prepare', { kind: 'transfer', payeeId: 'b_s_ali', amount: 100 })).status).toBe(403);
    app.advance(31_000); // cooling period passes
    const prep = await a.call('POST', '/api/intent/prepare', { kind: 'transfer', payeeId: 'b_s_ali', amount: 700, reference: 'web' });
    expect(prep.status).toBe(200);
    const canon = canonicalize(prep.json.record);
    const raw = await globalThis.crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(canon));
    const signature = Buffer.from(raw).toString('base64');
    await a.call('POST', '/api/otp/request', { purpose: 'transfer', intentHash: prep.json.intentHash });
    const otp = await a.latestCode('sara');
    const r = await a.call('POST', '/api/transfer', { payeeId: 'b_s_ali', amount: 700, currency: 'PKR', reference: 'web', record: prep.json.record, signature, otp });
    expect(r.status).toBe(200);
    expect(app.user('u_sara').balance).toBe(249300);
  });
});
