// Runs the wallet's real client module against the real Police server (no mocks), in the exact order the UI uses.
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createClient, type Signer } from '../src/client';
import { startApp } from '../../server/__tests__/helpers';

let app: Awaited<ReturnType<typeof startApp>>;
afterEach(() => app?.close());

async function makeSigner(): Promise<Signer> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    deviceId: 'starry-' + Math.random().toString(16).slice(2, 12),
    publicJwk: { kty: j.kty, crv: j.crv, x: j.x, y: j.y },
    sign: async (c) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(c))).toString('base64'),
  };
}
const smsCode = async (c: ReturnType<typeof createClient>, user: string) => /\b(\d{6})\b/.exec((await c.sms(user)).json.messages[0].body)![1];
async function signIn(c: ReturnType<typeof createClient>, user: string, deviceId?: string) {
  const l = await c.login(user, 'demo1234', deviceId);
  expect(l.ok).toBe(true);
  const v = await c.verifyLogin(l.json.pendingId, await smsCode(c, user));
  expect(v.ok).toBe(true);
  return v.json;
}

describe('Starry wallet client against the real backend', () => {
  it('canonical JSON in wallet/ is identical to the server copy (signatures depend on it)', () => {
    expect(readFileSync('wallet/src/canonical.ts', 'utf8')).toBe(readFileSync('server/canonical.ts', 'utf8'));
  });

  it('full flow: sign in -> limited -> verify device -> send with signed intent + bound OTP -> real balance and ledger change', async () => {
    app = await startApp();
    const c = createClient(app.base);
    const session = await signIn(c, 'sara');
    expect(session.viewMode).toBe('masked'); // new device: limited mode
    expect((await c.me()).json.balance).toBeNull();

    const signer = await makeSigner();
    const reg = await c.registerDevice(signer);
    expect(reg.json.state).toBe('cooling');
    const early = await c.approve('transfer', { payeeId: 'b_s_ali', amount: 500, reference: 'x' }, signer);
    expect(early).toMatchObject({ ok: false, status: 403 });
    expect((early as any).error.message).toBe('Verify this device to send money');

    app.advance(31_000); // cooling period passes
    const me = (await c.me()).json;
    expect(me.viewMode).toBe('full');
    expect(me.balance).toBe(250000);
    const ali = (await c.beneficiaries()).json.beneficiaries.find((b: any) => b.name === 'Ali');

    const proof = await c.approve('transfer', { payeeId: ali.id, amount: 1250, reference: 'Logo work' }, signer);
    expect(proof.ok).toBe(true);
    if (!proof.ok) return;
    expect(proof.record).toMatchObject({ kind: 'transfer', payee: 'ACC-1002-ALI', amount: 1250, deviceId: signer.deviceId });
    const sent = await c.commit('/api/transfer', { payeeId: ali.id, amount: 1250, currency: 'PKR', reference: 'Logo work' }, proof, await smsCode(c, 'sara'));
    expect(sent.status).toBe(200);
    expect(sent.json).toMatchObject({ ok: true, status: 'completed', newBalance: 248750 });
    expect((await c.me()).json.balance).toBe(248750);
    expect((await c.transactions()).json.transactions[0]).toMatchObject({ payee: 'Ali', amount: 1250, status: 'completed' });
  });

  it('the server really checks: a tampered amount is refused and no money moves', async () => {
    app = await startApp();
    const c = createClient(app.base);
    const signer = await makeSigner();
    await signIn(c, 'sara');
    await c.registerDevice(signer);
    app.advance(31_000);
    const proof = await c.approve('transfer', { payeeId: 'b_s_ali', amount: 1000, reference: 'x' }, signer);
    if (!proof.ok) throw new Error('approve failed');
    const r = await c.commit('/api/transfer', { payeeId: 'b_s_ali', amount: 9000, currency: 'PKR', reference: 'x' }, proof, await smsCode(c, 'sara'));
    expect(r.status).toBe(403);
    expect(app.user('u_sara').balance).toBe(250000);
  });

  it('add recipient is its own signed + OTP-bound approval', async () => {
    app = await startApp();
    const c = createClient(app.base);
    const signer = await makeSigner();
    await signIn(c, 'sara');
    await c.registerDevice(signer);
    app.advance(31_000);
    const fields = { account: 'ACC-3003-OMAR', name: 'Omar' };
    const proof = await c.approve('payee_add', fields, signer);
    if (!proof.ok) throw new Error('approve failed');
    const r = await c.commit('/api/payees', fields, proof, await smsCode(c, 'sara'));
    expect(r.status).toBe(200);
    expect((await c.beneficiaries()).json.beneficiaries.some((b: any) => b.name === 'Omar' && b.account === 'ACC-3003-OMAR')).toBe(true);
  });

  it('bankB account: a payee flagged through the shared registry is blocked with the real message', async () => {
    app = await startApp();
    const atk = createClient(app.base);
    await signIn(atk, 'sara');
    const code = await smsCode(atk, 'sara');
    const mule = await atk.call('POST', '/api/payees', { account: 'ACC-9981-MULE', name: 'Rent', otp: code }, { 'X-Demo-IP': '203.0.113.77' });
    expect(mule.status).toBe(200); // diverted: attacker sees success

    const c = createClient(app.base);
    const signer = await makeSigner();
    await signIn(c, 'bilal');
    await c.registerDevice(signer);
    app.advance(31_000);
    const loan = (await c.beneficiaries()).json.beneficiaries.find((b: any) => b.name === 'Quick Loans Agent');
    const proof = await c.approve('transfer', { payeeId: loan.id, amount: 2000, reference: 'fee' }, signer);
    if (!proof.ok) throw new Error('approve failed');
    const r = await c.commit('/api/transfer', { payeeId: loan.id, amount: 2000, currency: 'PKR', reference: 'fee' }, proof, await smsCode(c, 'bilal'));
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('payee_flagged');
  });
});
