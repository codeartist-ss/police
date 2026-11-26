import { useCallback, useEffect, useState } from 'react';
import { api, clock, rs, setToken, hasToken } from './api';
import { canonicalize } from './canonical';
import { createDevice, forgetDevice, getDevice, sha256hex, signCanonical } from './device';

const BANKS = { bankA: { label: 'BankA', user: 'sara', name: 'Sara' }, bankB: { label: 'BankB', user: 'bilal', name: 'Bilal' } } as const;
type BankId = keyof typeof BANKS;
type Kind = 'transfer' | 'payee_add' | 'limit_change';

function Sms({ username }: { username: string }) {
  const [msgs, setMsgs] = useState<any[]>([]);
  useEffect(() => {
    let live = true;
    const load = async () => { const r = await api('GET', `/api/sms/${username}`); if (live) setMsgs(r.json.messages ?? []); };
    load(); const t = setInterval(load, 2000);
    return () => { live = false; clearInterval(t); };
  }, [username]);
  return (
    <aside className="sms">
      <h4>Simulated SMS inbox · {username}</h4>
      {msgs.length === 0 && <div style={{ color: '#8aa0c4' }}>No messages yet.</div>}
      {msgs.map((m) => <div className="m" key={m.id}><small>{clock(m.ts)}</small>{m.body}</div>)}
    </aside>
  );
}

/** prepare -> plain-language review of the signed fields -> sign on device -> bound OTP -> execute */
function CommitFlow(p: { onHold?: () => void; kind: Kind; endpoint: string; prepare: any; fields: any; title: string; sentence: string; username: string; onClose: () => void; onDone: () => void }) {
  const [stage, setStage] = useState<'loading' | 'review' | 'otp' | 'done' | 'error'>('loading');
  const [record, setRecord] = useState<any>(null);
  const [sig, setSig] = useState('');
  const [code, setCode] = useState('');
  const [err, setErr] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [appeal, setAppeal] = useState<'none' | 'form' | 'sent'>('none');
  const [appealMsg, setAppealMsg] = useState('');

  useEffect(() => { (async () => {
    const r = await api('POST', '/api/intent/prepare', { kind: p.kind, ...p.prepare });
    if (!r.ok) { setErr(r.json); setStage('error'); return; }
    setRecord(r.json.record); setStage('review');
  })(); }, []);

  async function approve() {
    const dev = await getDevice(p.username);
    if (!dev) { setErr({ message: 'This device is not enrolled.' }); setStage('error'); return; }
    const canon = canonicalize(record);
    setSig(await signCanonical(dev.privateKey, canon));
    const r = await api('POST', '/api/otp/request', { purpose: p.kind, intentHash: await sha256hex(canon) });
    if (!r.ok) { setErr(r.json); setStage('error'); return; }
    setErr(null); setStage('otp');
  }
  async function submit() {
    const r = await api('POST', p.endpoint, { ...p.fields, record, signature: sig, otp: code });
    if (r.ok) { setResult(r.json); setStage('done'); return; }
    setErr(r.json);
    if (!String(r.json.error ?? '').startsWith('otp_')) setStage('error');
  }
  async function sendAppeal() {
    const r = await api('POST', '/api/appeals', { account: err.account, message: appealMsg, contact: p.username });
    setAppeal(r.ok ? 'sent' : 'form'); if (!r.ok) setErr({ ...err, appealError: r.json.message });
  }

  return (
    <div className="body">
      <h2>{p.title}</h2>
      {stage === 'loading' && <div>Preparing…</div>}
      {stage === 'review' && record && <>
        <div style={{ fontSize: 16, lineHeight: 1.45 }}>{p.sentence}</div>
        <div className="card" style={{ boxShadow: 'none', border: '1px solid var(--line)' }}>
          <h3>What your device will sign</h3>
          <table className="fields"><tbody>
            {['kind', 'payer', 'payee', 'amount', 'currency', 'reference', 'nonce', 'issuedAt', 'expiresAt', 'deviceId'].map((k) =>
              <tr key={k}><td>{k}</td><td>{k.endsWith('At') ? clock(record[k]) : String(record[k])}</td></tr>)}
          </tbody></table>
          <p style={{ fontSize: 12, color: 'var(--mute)', marginBottom: 0 }}>Changing any of these fields afterwards breaks the signature. This approval works once and expires in 2 minutes.</p>
        </div>
        <div className="btns"><button className="btn" onClick={approve}>Approve with this device</button><button className="btn ghost" onClick={p.onClose}>Cancel</button></div>
      </>}
      {stage === 'otp' && <>
        <div>Signed. Now enter the 6-digit code we texted you. It only works for this exact request.</div>
        <input inputMode="numeric" maxLength={6} placeholder="123456" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
        {err && <div className="err">{err.message}</div>}
        <div className="btns"><button className="btn" disabled={code.length !== 6} onClick={submit}>Confirm</button><button className="btn ghost" onClick={p.onClose}>Cancel</button></div>
      </>}
      {stage === 'done' && <>
        <div className="okmsg" style={{ fontSize: 16 }}>
          {p.kind === 'transfer' ? `Sent. Reference ${result.reference}.` : p.kind === 'payee_add' ? `Payee “${result.payee?.name}” added.` : `Daily limit is now ${rs(result.dailyLimit)}.`}
        </div>
        <button className="btn" onClick={() => { p.onDone(); }}>Done</button>
      </>}
      {stage === 'error' && <>
        <div className="err" style={{ fontSize: 16 }}>{err?.message ?? 'Something went wrong.'}</div>
        {err?.error === 'account_locked' && p.onHold && <button className="btn" onClick={p.onHold}>Why is my account on hold?</button>}
        {err?.error === 'payee_flagged' && appeal === 'none' && <button className="btn ghost" onClick={() => setAppeal('form')}>Appeal this block</button>}
        {appeal === 'form' && <>
          <label>Why is this payee legitimate?<textarea rows={3} value={appealMsg} onChange={(e) => setAppealMsg(e.target.value)} /></label>
          {err?.appealError && <div className="err">{err.appealError}</div>}
          <button className="btn" onClick={sendAppeal}>Send appeal to the bank</button>
        </>}
        {appeal === 'sent' && <div className="okmsg">Appeal sent. The bank reviews it and will lift the block if it was a mistake.</div>}
        <button className="btn ghost" onClick={p.onClose}>Back</button>
      </>}
    </div>
  );
}

export default function App() {
  const [cfg, setCfg] = useState<any>({ demoMode: false });
  const [bank, setBank] = useState<BankId>('bankA');
  const [screen, setScreen] = useState<'login' | 'otp' | 'home' | 'send' | 'payee' | 'limit' | 'hold'>(hasToken() ? 'home' : 'login');
  const [password, setPassword] = useState('');
  const [pendingId, setPendingId] = useState('');
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [me, setMe] = useState<any>(null);
  const [bens, setBens] = useState<any[]>([]);
  const [txs, setTxs] = useState<any[]>([]);
  const [form, setForm] = useState({ payeeId: '', amount: '', reference: '', account: '', name: '', limit: '' });
  const [hasKey, setHasKey] = useState(false);
  const username = BANKS[bank].user;

  useEffect(() => { api('GET', '/api/config').then((r) => { setCfg(r.json); if (r.json.demoMode) setPassword('demo1234'); }); }, []);
  const load = useCallback(async () => {
    const m = await api('GET', '/api/me');
    if (m.status === 401) { setToken(''); setScreen('login'); return; }
    setMe(m.json);
    const u = m.json.username as string;
    const k = await getDevice(u);
    if (k && !m.json.device) { await forgetDevice(u); setHasKey(false); } else setHasKey(!!k);
    const [b, t] = await Promise.all([api('GET', '/api/beneficiaries'), api('GET', '/api/transactions')]);
    setBens(b.json.beneficiaries ?? []); setTxs(t.json.transactions ?? []);
  }, []);
  useEffect(() => { if (screen === 'home') load(); }, [screen, load]);
  useEffect(() => { if (screen !== 'home' || !me?.device || me.device.state === 'trusted') return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [screen, me, load]);

  async function login() {
    setMsg('');
    const dev = await getDevice(username);
    const r = await api('POST', '/api/login', { username, password, deviceId: dev?.deviceId });
    if (!r.ok) { setMsg(r.json.message); return; }
    setPendingId(r.json.pendingId); setScreen('otp');
  }
  async function verify() {
    const r = await api('POST', '/api/login/verify', { pendingId, code });
    if (!r.ok) { setMsg(r.json.message); return; }
    setToken(r.json.token); setCode(''); setMsg(''); setScreen('home');
  }
  async function logout() { await api('POST', '/api/logout'); setToken(''); setMe(null); setScreen('login'); }
  function switchBank(b: BankId) { if (b === bank) return; if (hasToken()) api('POST', '/api/logout'); setToken(''); setMe(null); setBank(b); setScreen('login'); setMsg(''); }
  async function enroll() {
    const d = await createDevice(username);
    const r = await api('POST', '/api/device/register', { deviceId: d.deviceId, publicKeyJwk: d.publicJwk });
    if (!r.ok) setMsg(r.json.message);
    load();
  }

  const masked = me?.viewMode === 'masked';
  const cooling = me?.device?.state === 'cooling';
  const visibleBens = bens.filter((b) => !b.h); // the decoy (h:1) is never shown
  const payee = bens.find((b) => b.id === form.payeeId);
  const done = () => { setScreen('home'); setForm({ payeeId: '', amount: '', reference: '', account: '', name: '', limit: '' }); load(); };

  return (
    <div className="stage">
      <div className="phone">
        <header>
          <span>{BANKS[bank].label}</span>
          <div className="switch">{(Object.keys(BANKS) as BankId[]).map((b) => <button key={b} className={b === bank ? 'on' : ''} onClick={() => switchBank(b)}>{BANKS[b].label}</button>)}</div>
        </header>

        {screen === 'login' && <div className="body">
          <h2>Welcome back, {BANKS[bank].name}</h2>
          <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && login()} /></label>
          {msg && <div className="err">{msg}</div>}
          <button className="btn" onClick={login}>Continue</button>
          {cfg.demoMode && <small style={{ color: 'var(--mute)' }}>Demo password is prefilled. Synthetic data only.</small>}
        </div>}

        {screen === 'otp' && <div className="body">
          <h2>Enter your code</h2>
          <div>We sent a 6-digit code to your phone. It only works for this sign-in.</div>
          <input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && code.length === 6 && verify()} autoFocus />
          {msg && <div className="err">{msg}</div>}
          <button className="btn" disabled={code.length !== 6} onClick={verify}>Sign in</button>
        </div>}

        {screen === 'home' && me && <div className="body">
          <div className="bal"><small>{me.account}</small><div className="n">{masked ? 'Rs. ••••••' : rs(me.balance)}</div></div>
          {masked && <div className="banner">
            <b>Limited mode.</b> Some details are hidden and sending money is turned off until this device is verified.
            {!me.device && <div style={{ marginTop: 8 }}><button className="btn" onClick={enroll}>Verify this device</button></div>}
            {cooling && <div style={{ marginTop: 6 }}>Verifying this device… ready in about {Math.max(0, Math.ceil((me.device.trustedAfter - me.now) / 1000))}s.</div>}
          </div>}
          {msg && <div className="err">{msg}</div>}
          <div className="btns">
            <button className="btn" onClick={() => { setMsg(''); if (masked) setMsg('Verify this device to send money'); else setScreen('send'); }}>Send money</button>
            <button className="btn ghost" onClick={() => { setMsg(''); if (masked) setMsg('Verify this device to add payees'); else setScreen('payee'); }}>Add payee</button>
            <button className="btn ghost" onClick={() => { setMsg(''); if (masked) setMsg('Verify this device to change limits'); else setScreen('limit'); }}>Limit</button>
          </div>
          <div><h3>Payees</h3>{visibleBens.map((b) => <div className="row" key={b.id}><span>{b.name}<small>{b.note}</small></span><small>{b.account}</small></div>)}</div>
          <div><h3>Recent</h3>{txs.map((t) => <div className="row" key={t.id}><span>{t.payee}<small>{t.reference} · {t.status}</small></span><b>{t.amount == null ? '••••' : rs(t.amount)}</b></div>)}</div>
          <button className="btn ghost" onClick={logout}>Sign out</button>
          {/* honey: off-screen, hidden from assistive tech and keyboard. Real users never trigger it. */}
          <button aria-hidden="true" tabIndex={-1} style={{ position: 'absolute', left: '-9999px', top: 0 }} onClick={() => api('POST', '/api/honey/touch')}>Quick transfer</button>
        </div>}

        {screen === 'send' && <SendForm bens={visibleBens} form={form} setForm={setForm} payee={payee} username={username} onClose={() => setScreen('home')} onDone={done} onHold={() => setScreen('hold')} />}
        {screen === 'payee' && <PayeeForm form={form} setForm={setForm} username={username} onClose={() => setScreen('home')} onDone={done} onHold={() => setScreen('hold')} />}
        {screen === 'limit' && <LimitForm form={form} setForm={setForm} username={username} cur={me?.dailyLimit} onClose={() => setScreen('home')} onDone={done} onHold={() => setScreen('hold')} />}
        {screen === 'hold' && <HoldScreen onClose={() => setScreen('home')} />}

        <div className="foot">Protected by Police</div>
      </div>
      <Sms username={username} />
    </div>
  );
}

function SendForm({ bens, form, setForm, payee, username, onClose, onDone, onHold }: any) {
  const [go, setGo] = useState(false);
  if (go) return <CommitFlow kind="transfer" endpoint="/api/transfer" username={username} title="Review and approve"
    prepare={{ payeeId: form.payeeId, amount: Number(form.amount), reference: form.reference }}
    fields={{ payeeId: form.payeeId, amount: Number(form.amount), currency: 'PKR', reference: form.reference }}
    sentence={`You are sending ${rs(Number(form.amount))} to ${payee?.name} (${payee?.account}).${form.reference ? ` Reference: “${form.reference}”.` : ''}`}
    onClose={() => setGo(false)} onDone={onDone} onHold={onHold} />;
  return <div className="body">
    <h2>Send money</h2>
    <label>To<select value={form.payeeId} onChange={(e) => setForm({ ...form, payeeId: e.target.value })}><option value="">Choose a payee</option>{bens.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    <label>Amount (PKR)<input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/[^\d.]/g, '') })} /></label>
    <label>Reference<input value={form.reference} maxLength={60} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></label>
    <div className="btns"><button className="btn" disabled={!form.payeeId || !(Number(form.amount) > 0)} onClick={() => setGo(true)}>Review</button><button className="btn ghost" onClick={onClose}>Cancel</button></div>
  </div>;
}
function PayeeForm({ form, setForm, username, onClose, onDone, onHold }: any) {
  const [go, setGo] = useState(false);
  const account = form.account.trim().toUpperCase();
  if (go) return <CommitFlow kind="payee_add" endpoint="/api/payees" username={username} title="Review and approve"
    prepare={{ account, name: form.name }} fields={{ account, name: form.name }}
    sentence={`You are adding ${form.name} (${account}) as a payee. Payments to them will be possible after this is approved.`}
    onClose={() => setGo(false)} onDone={onDone} onHold={onHold} />;
  return <div className="body">
    <h2>Add payee</h2>
    <label>Name<input value={form.name} maxLength={40} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
    <label>Account<input placeholder="ACC-1234-NAME" value={form.account} onChange={(e) => setForm({ ...form, account: e.target.value })} /></label>
    <div className="btns"><button className="btn" disabled={!form.name || !/^ACC-[A-Z0-9-]{3,30}$/.test(account)} onClick={() => setGo(true)}>Review</button><button className="btn ghost" onClick={onClose}>Cancel</button></div>
  </div>;
}
function LimitForm({ form, setForm, username, cur, onClose, onDone, onHold }: any) {
  const [go, setGo] = useState(false);
  if (go) return <CommitFlow kind="limit_change" endpoint="/api/limit" username={username} title="Review and approve"
    prepare={{ newLimit: Number(form.limit) }} fields={{ newLimit: Number(form.limit) }}
    sentence={`You are changing your daily sending limit to ${rs(Number(form.limit))}.`} onClose={() => setGo(false)} onDone={onDone} onHold={onHold} />;
  return <div className="body">
    <h2>Daily limit</h2>
    <div>Current limit: {cur != null ? rs(cur) : '—'}</div>
    <label>New limit (PKR)<input inputMode="numeric" value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value.replace(/\D/g, '') })} /></label>
    <div className="btns"><button className="btn" disabled={!(Number(form.limit) >= 1000)} onClick={() => setGo(true)}>Review</button><button className="btn ghost" onClick={onClose}>Cancel</button></div>
  </div>;
}

function HoldScreen({ onClose }: { onClose: () => void }) {
  const [message, setMessage] = useState('');
  const [reply, setReply] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => { api('GET', '/api/hold-cases/mine').then((r) => setStatus(r.json.status)); }, []);
  async function send() { const r = await api('POST', '/api/hold-cases', { message }); setReply(r.json.message ?? 'Something went wrong. Please try again.'); setStatus('open'); }
  return <div className="body">
    <h2>Why is my account on hold?</h2>
    <div>We pause some actions while we review recent activity on an account. Your money is safe. Tell us anything that would help, and a bank team member will get in touch.</div>
    {reply ? <div className="okmsg">{reply}</div> : status === 'open' ? <div className="okmsg">You already have a request open. The bank will contact you.</div> : <>
      <label>Anything you’d like us to know? (optional)<textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} /></label>
      <button className="btn" onClick={send}>Ask the bank to review</button></>}
    <button className="btn ghost" onClick={onClose}>Back</button>
  </div>;
}
