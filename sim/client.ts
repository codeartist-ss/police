// Sandbox attack/test client. It only ever talks to this app's own API (base URL is passed in).
import crypto from 'node:crypto';
import { canonicalize } from '../server/canonical';

export interface Step { label: string; note: string; method: string; path: string; status: number; ok: boolean }
export interface CallResult { status: number; json: any }

export class Agent {
  token = '';
  deviceId = '';
  protected priv?: crypto.KeyObject;
  constructor(readonly base: string, readonly steps: Step[] = [], readonly ip?: string) {}

  async call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<CallResult> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...extra };
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    if (this.ip) headers['X-Demo-IP'] = this.ip;
    const r = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = {};
    try { json = await r.json(); } catch { /* empty body */ }
    return { status: r.status, json };
  }
  /** call + record a human-readable step */
  async step(label: string, note: string, method: string, path: string, body?: unknown, extra?: Record<string, string>): Promise<CallResult> {
    const r = await this.call(method, path, body, extra);
    this.steps.push({ label, note, method, path, status: r.status, ok: r.status < 400 });
    return r;
  }

  async latestCode(username: string): Promise<string> {
    const r = await this.call('GET', `/api/sms/${username}`);
    const m = /\b(\d{6})\b/.exec(r.json.messages?.[0]?.body ?? '');
    if (!m) throw new Error('no SMS code found');
    return m[1];
  }

  /** password + OTP login. In the attack scenarios the OTP is "phished": read from the victim's simulated inbox. */
  async login(username: string, password: string, narrate = false): Promise<void> {
    const body: any = { username, password };
    if (this.deviceId) body.deviceId = this.deviceId;
    const l = narrate ? await this.step('Log in with the stolen password', `POST /api/login as ${username}`, 'POST', '/api/login', body) : await this.call('POST', '/api/login', body);
    if (!l.json.pendingId) throw new Error('login failed: ' + JSON.stringify(l.json));
    const code = await this.latestCode(username);
    const v = narrate ? await this.step('Submit the phished login OTP', 'The code was read from the victim’s SMS inbox (simulated)', 'POST', '/api/login/verify', { pendingId: l.json.pendingId, code }) : await this.call('POST', '/api/login/verify', { pendingId: l.json.pendingId, code });
    if (!v.json.token) throw new Error('verify failed: ' + JSON.stringify(v.json));
    this.token = v.json.token;
  }

  /** Create a device key (Node crypto), register it, and skip the cooling period (demo endpoint). */
  async enrollTrusted(): Promise<void> {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = privateKey;
    this.deviceId = 'sim-' + crypto.randomBytes(6).toString('hex');
    await this.call('POST', '/api/device/register', { deviceId: this.deviceId, publicKeyJwk: publicKey.export({ format: 'jwk' }) });
    await this.call('POST', '/api/demo/trust-device', { deviceId: this.deviceId });
  }

  /** Create a device key and register it WITHOUT any demo shortcut: what a real attacker following the app's prompt does. */
  async registerOwnDevice(label?: string, note?: string): Promise<CallResult> {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = privateKey;
    this.deviceId = 'sim-' + crypto.randomBytes(6).toString('hex');
    const body = { deviceId: this.deviceId, publicKeyJwk: publicKey.export({ format: 'jwk' }) };
    return label ? this.step(label, note ?? '', 'POST', '/api/device/register', body) : this.call('POST', '/api/device/register', body);
  }

  /** From an already-trusted device: fetch the record for a waiting device, sign it, and submit the approval. */
  async approveDevice(newDeviceId: string): Promise<CallResult> {
    const prep = await this.call('POST', '/api/device/approve/prepare', { deviceId: newDeviceId, approverId: this.deviceId });
    if (!prep.json.record) return prep;
    return this.call('POST', '/api/device/approve', { record: prep.json.record, signature: this.sign(prep.json.record) });
  }

  /** Share another agent's device identity (same key, same device id): models two sessions from one enrolled phone. */
  adopt(from: Agent) { this.priv = from.priv; this.deviceId = from.deviceId; }

  sign(record: unknown): string {
    return crypto.sign('sha256', Buffer.from(canonicalize(record)), { key: this.priv!, dsaEncoding: 'ieee-p1363' }).toString('base64');
  }

  /** prepare -> sign -> request OTP -> read OTP. Returns everything needed to execute. */
  async approve(kind: string, username: string, prepare: Record<string, unknown>, narrate = false) {
    const prep = await this.call('POST', '/api/intent/prepare', { kind, ...prepare });
    if (!prep.json.record) throw new Error('prepare failed: ' + JSON.stringify(prep.json));
    const signature = this.sign(prep.json.record);
    if (narrate) this.steps.push({ label: 'Sign a legitimate intent', note: 'Device key signs the canonicalized record (ECDSA P-256, P1363)', method: 'POST', path: '/api/intent/prepare', status: 200, ok: true });
    await this.call('POST', '/api/otp/request', { purpose: kind, intentHash: prep.json.intentHash });
    const otp = await this.latestCode(username);
    return { record: prep.json.record, signature, otp };
  }
}

export async function adminFeed(base: string, token: string) {
  const r = await fetch(base + '/api/admin/feed', { headers: { 'X-Admin-Token': token } });
  return (await r.json()) as any;
}
