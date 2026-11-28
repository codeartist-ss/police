// Every call the wallet makes to the real Police backend lives here (no UI code), so the same module
// is exercised by wallet/__tests__ against a real server.
import { canonicalize } from './canonical';

export interface Signer { deviceId: string; publicJwk: { kty?: string; crv?: string; x?: string; y?: string }; sign(canonical: string): Promise<string> }
export interface ApiResult { status: number; ok: boolean; json: any }
export type Kind = 'transfer' | 'payee_add';
export type Approval = { ok: true; record: any; signature: string; intentHash: string } | { ok: false; status: number; error: any };

export async function sha256hex(s: string) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function createClient(base = '', initialToken = '') {
  let token = initialToken;
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResult> {
    const r = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: any = {};
    try { json = await r.json(); } catch { /* empty body */ }
    return { status: r.status, ok: r.ok, json };
  }
  return {
    call,
    getToken: () => token,
    setToken: (t: string) => { token = t; },
    config: () => call('GET', '/api/config'),
    sms: (username: string) => call('GET', `/api/sms/${encodeURIComponent(username)}`),
    login: (username: string, password: string, deviceId?: string) => call('POST', '/api/login', { username, password, deviceId }),
    async verifyLogin(pendingId: string, code: string) {
      const r = await call('POST', '/api/login/verify', { pendingId, code });
      if (r.ok) token = r.json.token;
      return r;
    },
    async logout() { const r = await call('POST', '/api/logout'); token = ''; return r; },
    me: () => call('GET', '/api/me'),
    beneficiaries: () => call('GET', '/api/beneficiaries'),
    transactions: () => call('GET', '/api/transactions'),
    registerDevice: (s: Signer) => call('POST', '/api/device/register', { deviceId: s.deviceId, publicKeyJwk: s.publicJwk }),
    revokeDevice: (deviceId: string) => call('POST', '/api/device/revoke', { deviceId }),
    /** From an already verified phone: fetch the record for a waiting phone, sign it, submit the approval. */
    async approveDevice(newDeviceId: string, signer: Signer): Promise<ApiResult> {
      const prep = await call('POST', '/api/device/approve/prepare', { deviceId: newDeviceId, approverId: signer.deviceId });
      if (!prep.ok) return prep;
      return call('POST', '/api/device/approve', { record: prep.json.record, signature: await signer.sign(canonicalize(prep.json.record)) });
    },
    trustDeviceDemo: (deviceId: string) => call('POST', '/api/demo/trust-device', { deviceId }),
    requestOtp: (purpose: Kind, intentHash: string) => call('POST', '/api/otp/request', { purpose, intentHash }),
    /** prepare the intent on the server -> sign it on the device -> ask for the OTP bound to it */
    async approve(kind: Kind, prepare: Record<string, unknown>, signer: Signer): Promise<Approval> {
      const prep = await call('POST', '/api/intent/prepare', { kind, ...prepare });
      if (!prep.ok) return { ok: false, status: prep.status, error: prep.json };
      const canon = canonicalize(prep.json.record);
      const signature = await signer.sign(canon);
      const intentHash = await sha256hex(canon);
      const otp = await call('POST', '/api/otp/request', { purpose: kind, intentHash });
      if (!otp.ok) return { ok: false, status: otp.status, error: otp.json };
      return { ok: true, record: prep.json.record, signature, intentHash };
    },
    commit: (endpoint: string, fields: Record<string, unknown>, proof: { record: any; signature: string }, otp: string) =>
      call('POST', endpoint, { ...fields, record: proof.record, signature: proof.signature, otp }),
    appeal: (account: string, message: string, contact: string) => call('POST', '/api/appeals', { account, message, contact }),
    holdCase: (message: string) => call('POST', '/api/hold-cases', { message }),
    honeyTouch: () => call('POST', '/api/honey/touch'),
  };
}
export type Client = ReturnType<typeof createClient>;
