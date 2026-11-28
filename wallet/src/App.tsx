import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createClient, type Signer } from './client';
import { createSigner, forgetSigner, getSigner } from './device';
import { DrawCheck, Icon, P, Segmented, reducedMotion, rs, useCountUp } from './ui';

const client = createClient('', sessionStorage.getItem('starry.token') ?? '');
const ACCOUNTS = [{ id: 'sara', label: 'Sara · BankA' }, { id: 'bilal', label: 'Bilal · BankB' }];
const OFFLINE = 'We can’t reach the bank right now. Check your connection and try again.';
const hm = (ts: number) => new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
type Sink = ((code: string) => void) | null;

const Mark = ({ size = 32 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#1d1f55" /><path d="M16 5l3.2 7.3 7.9.7-6 5.3 1.8 7.8L16 21.6l-6.9 4.1 1.8-7.8-6-5.3 7.9-.7z" fill="#f5b942" /></svg>;
const Notice = ({ tone = 'info', children, role }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; children: ReactNode; role?: string }) => (
  <div className={'notice ' + tone} role={role}><span className={'dot ' + (tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : tone === 'ok' ? 'ok' : '')} aria-hidden="true" /><div>{children}</div></div>
);

/** A phone-style SMS banner fed by the real /api/sms endpoint. "Use code" fills the box; you still confirm it. */
function Inbox({ username, sink }: { username: string; sink: Sink }) {
  const [msg, setMsg] = useState<any>(null);
  const [dismissed, setDismissed] = useState(0);
  useEffect(() => {
    let live = true;
    const load = async () => { try { const r = await client.sms(username); if (live) setMsg(r.json.messages?.[0] ?? null); } catch { /* offline */ } };
    load(); const i = setInterval(load, 1500);
    return () => { live = false; clearInterval(i); };
  }, [username]);
  if (!msg || msg.id === dismissed || Date.now() - msg.ts > 120_000) return null;
  const code = /\b(\d{6})\b/.exec(msg.body)?.[1];
  return (
    <div className="banner" role="status">
      <div className="banner-top"><span>Messages</span><span>now</span></div>
      <p>{msg.body}</p>
      <div className="banner-actions">
        {sink && code && <button className="mini gold" onClick={() => { sink(code); setDismissed(msg.id); }}>Use code {code}</button>}
        <button className="mini" onClick={() => setDismissed(msg.id)}>Dismiss</button>
      </div>
    </div>
  );
}

/** Six boxes over one real input, so paste, autofill and keyboard entry all work. */
function CodeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div className="code" onClick={() => ref.current?.focus()}>
      <input ref={ref} className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={value} aria-label="6-digit code" onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} />
      {Array.from({ length: 6 }, (_, i) => <span key={i} className={'box' + (i === value.length ? ' active' : '') + (value[i] ? ' filled' : '')} aria-hidden="true">{value[i] ?? ''}</span>)}
    </div>
  );
}

function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => { setOpen(false); setTimeout(onClose, reducedMotion() ? 0 : 320); }, [onClose]);
  useEffect(() => { const r = requestAnimationFrame(() => setOpen(true)); return () => cancelAnimationFrame(r); }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && close(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [close]);
  return (
    <div className={'sheet-wrap' + (open ? ' open' : '')}>
      <div className="scrim" onClick={close} />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label}><div className="grabber" />{children(close)}</div>
    </div>
  );
}

/** Choose payee and amount, then confirm. Approval, code entry, success and errors all stay inside the sheet. */
function SendSheet(p: { me: any; payees: any[]; username: string; initialPayee: string; setSink: (s: Sink) => void; onChanged: () => void; onClose: () => void }) {
  const [step, setStep] = useState<'choose' | 'confirm'>('choose');
  const [payeeId, setPayeeId] = useState(p.initialPayee);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [stage, setStage] = useState<'review' | 'working' | 'code' | 'done' | 'error'>('review');
  const [proof, setProof] = useState<any>(null);
  const [code, setCode] = useState('');
  const [err, setErr] = useState<any>(null);
  const [res, setRes] = useState<any>(null);
  const [extra, setExtra] = useState('');
  const payee = p.payees.find((b) => b.id === payeeId);
  const amt = Number(amount);
  useEffect(() => { if (stage === 'code') { p.setSink((c) => setCode(c)); return () => p.setSink(null); } }, [stage]);

  async function approve() {
    setStage('working'); setErr(null);
    try {
      const signer = await getSigner(p.username);
      if (!signer) { setErr({ message: 'This device is not verified yet.' }); setStage('error'); return; }
      const a = await client.approve('transfer', { payeeId, amount: amt, reference: note }, signer);
      if (!a.ok) { setErr(a.error); setStage('error'); return; }
      setProof(a); setCode(''); setStage('code');
    } catch { setErr({ message: OFFLINE }); setStage('error'); }
  }
  async function submit() {
    setStage('working');
    try {
      const r = await client.commit('/api/transfer', { payeeId, amount: amt, currency: 'PKR', reference: note }, proof, code);
      if (r.ok) { setRes(r.json); setStage('done'); p.onChanged(); return; }
      setErr(r.json); setStage(String(r.json.error ?? '').startsWith('otp_') ? 'code' : 'error');
    } catch { setErr({ message: OFFLINE }); setStage('error'); }
  }
  async function resend() { setErr(null); setCode(''); await client.requestOtp('transfer', proof.intentHash); }
  async function hold() { const r = await client.holdCase(''); setExtra(r.json.message ?? 'Please try again.'); }
  async function appeal() { const r = await client.appeal(err.account, 'Please review this recipient.', p.username); setExtra(r.ok ? 'Appeal sent. The bank will review it.' : (r.json.message ?? 'Please try again.')); }

  return (
    <Sheet label="Send money" onClose={p.onClose}>{(close) => (
      <div className="sheet-body">
        {step === 'choose' && <div className="stepin" key="choose">
          <h2>Send money</h2>
          <div className="payees pick" role="radiogroup" aria-label="Send to">
            {p.payees.map((b) => <button key={b.id} role="radio" aria-checked={b.id === payeeId} className={'payee' + (b.id === payeeId ? ' sel' : '')} onClick={() => setPayeeId(b.id)}><span className="avatar">{b.name[0]}</span><span>{b.name}</span></button>)}
          </div>
          <label className="amount-field"><span>Amount</span><div><i>Rs.</i><input inputMode="numeric" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && payeeId && amt > 0 && setStep('confirm')} autoFocus={!!payeeId} /></div></label>
          <label className="field"><span>Note</span><input maxLength={60} placeholder="Optional" value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button className="pill gold block" disabled={!payeeId || !(amt > 0)} onClick={() => setStep('confirm')}>Continue</button>
        </div>}

        {step === 'confirm' && stage !== 'done' && <div className="stepin" key="confirm">
          <h2>Confirm</h2>
          <p className="muted">Your phone signs exactly these details. Change one and the bank rejects it.</p>
          <div className="group kv">
            <div className="grow"><span>To</span><b>{payee?.name}<small>{payee?.account}</small></b></div>
            <div className="grow"><span>Amount</span><b className="num">{rs(amt)}</b></div>
            <div className="grow"><span>Note</span><b>{note || 'None'}</b></div>
            <div className="grow"><span>Device</span><b>This phone<small>{p.me?.device?.id ? String(p.me.device.id).slice(0, 8) : ''}</small></b></div>
          </div>
          {stage === 'code' && <div className="stepin">
            <p className="muted">Enter the 6-digit code we texted you. It only works for this payment.</p>
            <CodeInput value={code} onChange={setCode} />
            {err && <Notice tone="bad" role="alert">{err.message}</Notice>}
            <button className="pill gold block" disabled={code.length !== 6} onClick={submit}>Send {rs(amt)}</button>
            <button className="textbtn" onClick={resend}>Send a new code</button>
          </div>}
          {stage === 'error' && <div className="stepin">
            <Notice tone="bad" role="alert">{err?.message ?? 'Something went wrong.'}</Notice>
            {extra && <Notice tone="ok">{extra}</Notice>}
            {!extra && err?.error === 'account_locked' && <button className="pill ghost block" onClick={hold}>Ask the bank to review</button>}
            {!extra && err?.error === 'payee_flagged' && <button className="pill ghost block" onClick={appeal}>Appeal this block</button>}
            <button className="textbtn" onClick={close}>Close</button>
          </div>}
          {(stage === 'review' || stage === 'working') && <>
            <button className="pill gold block" disabled={stage === 'working'} onClick={approve}>{stage === 'working' ? 'Checking with the bank' : 'Approve on this device'}</button>
            <button className="textbtn" onClick={() => setStep('choose')} disabled={stage === 'working'}>Back</button>
          </>}
        </div>}

        {stage === 'done' && res && proof && <div className="stepin done" key="done">
          <span className="seal ok"><DrawCheck /></span>
          <h2>Sent</h2>
          <p className="amt">{rs(proof.record.amount)}</p>
          <p className="muted">To {payee?.name}</p>
          <div className="group kv">
            <div className="grow"><span>Reference</span><b>{res.reference}</b></div>
            {typeof res.newBalance === 'number' && <div className="grow"><span>New balance</span><b className="num">{rs(res.newBalance)}</b></div>}
            <div className="grow"><span>Verified</span><b>Signed on this phone<small>{hm(proof.record.issuedAt)}</small></b></div>
          </div>
          <button className="pill gold block" onClick={close}>Done</button>
        </div>}
      </div>
    )}</Sheet>
  );
}

export default function App() {
  const [cfg, setCfg] = useState<any>({ demoMode: false });
  const [username, setUsername] = useState(sessionStorage.getItem('starry.user') || 'sara');
  const [signedIn, setSignedIn] = useState(!!client.getToken());
  const [step, setStep] = useState<'password' | 'code'>('password');
  const [password, setPassword] = useState('');
  const [pendingId, setPendingId] = useState('');
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState<any>(null);
  const [bens, setBens] = useState<any[]>([]);
  const [txs, setTxs] = useState<any[]>([]);
  const [skew, setSkew] = useState(0);
  const [, tick] = useState(0);
  const [sheet, setSheet] = useState<null | string>(null); // payee id to preselect ('' = none)
  const [sink, setSink] = useState<Sink>(null);
  const secure = typeof crypto !== 'undefined' && !!crypto.subtle; // WebCrypto only exists on HTTPS or localhost
  const registerSink = useCallback((s: Sink) => setSink(() => s), []);

  useEffect(() => { client.config().then((r) => { setCfg(r.json); if (r.json.demoMode) setPassword('demo1234'); }).catch(() => {}); }, []);

  const load = useCallback(async () => {
    try {
      const m = await client.me();
      if (m.status === 401) { client.setToken(''); sessionStorage.removeItem('starry.token'); setSignedIn(false); setStep('password'); return; }
      setMe(m.json); setSkew(m.json.now - Date.now());
      const s = await getSigner(m.json.username);
      if (s && !m.json.device) await forgetSigner(m.json.username);
      const [b, t] = await Promise.all([client.beneficiaries(), client.transactions()]);
      setBens(b.json.beneficiaries ?? []); setTxs(t.json.transactions ?? []);
    } catch { /* keep what we have */ }
  }, []);
  useEffect(() => { if (signedIn) load(); }, [signedIn, load]);

  const cooling = me?.device?.state === 'cooling';
  const remaining = cooling ? Math.max(0, Math.ceil((me.device.trustedAfter - (Date.now() + skew)) / 1000)) : 0;
  useEffect(() => { if (!cooling) return; const i = setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(i); }, [cooling]);
  useEffect(() => { if (cooling && remaining === 0) load(); }, [cooling, remaining, load]);
  useEffect(() => { if (!signedIn && step === 'code') { registerSink((c) => setCode(c)); return () => registerSink(null); } }, [signedIn, step, registerSink]);

  async function continuePassword() {
    setBusy(true); setMsg('');
    try {
      const s = await getSigner(username);
      const r = await client.login(username, password, s?.deviceId);
      if (!r.ok) { setMsg(r.json.message ?? 'Could not sign in.'); return; }
      setPendingId(r.json.pendingId); setCode(''); setStep('code');
    } catch { setMsg(OFFLINE); } finally { setBusy(false); }
  }
  async function verify() {
    setBusy(true); setMsg('');
    try {
      const r = await client.verifyLogin(pendingId, code);
      if (!r.ok) { setMsg(r.json.message ?? 'That code did not work.'); return; }
      sessionStorage.setItem('starry.token', r.json.token); sessionStorage.setItem('starry.user', username);
      setMe(null); setSignedIn(true);
    } catch { setMsg(OFFLINE); } finally { setBusy(false); }
  }
  async function signOut() { try { await client.logout(); } catch { /* offline */ } sessionStorage.removeItem('starry.token'); setMe(null); setSignedIn(false); setStep('password'); setCode(''); }
  async function secureDevice() {
    if (!secure) { setMsg('Open this wallet over HTTPS to verify your device.'); return; }
    const s = await createSigner(username); const r = await client.registerDevice(s); if (!r.ok) setMsg(r.json.message); load();
  }
  async function removeDevice(id: string) { await client.revokeDevice(id); load(); }
  async function skipWait() { if (me?.device) { await client.trustDeviceDemo(me.device.id); load(); } }

  const masked = me?.viewMode === 'masked';
  const payees = masked ? [] : bens; // an unverified device sees no payee list at all, so nobody honest ever meets the decoy
  const balance = useCountUp(typeof me?.balance === 'number' ? me.balance : 0);

  return (
    <div className="app">
      <Inbox username={username} sink={sink} />

      {!signedIn && <main className="signin fade-up">
        <div className="signin-head"><Mark size={44} /><h1>Starry Wallet</h1></div>
        <section className="card">
          <Segmented label="Account" options={ACCOUNTS} value={username} onChange={(id) => { setUsername(id); setStep('password'); setMsg(''); }} />
          {step === 'password' && <div className="stepin" key="pw">
            <label className="field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && password && continuePassword()} /></label>
            {msg && <Notice tone="bad" role="alert">{msg}</Notice>}
        {me?.otherDevices?.length > 0 && <Notice tone="warn" role="alert">
          <b>Another device was just added to your account.</b>
          <p>If this wasn’t you, remove it now.</p>
          {me.otherDevices.map((d: any) => <button key={d.id} className="pill dark small" onClick={() => removeDevice(d.id)}>Remove device {String(d.id).slice(0, 8)}</button>)}
        </Notice>}
            {!secure && <Notice tone="info" role="note">This page is on HTTP, so your browser can’t create a device key. You can sign in, but to verify your device open the HTTPS link.</Notice>}
            <button className="pill gold block" disabled={!password || busy} onClick={continuePassword}>{busy ? 'Checking' : 'Continue'}</button>
            {cfg.demoMode && <p className="muted small center">Demo password is prefilled. Synthetic data only.</p>}
          </div>}
          {step === 'code' && <div className="stepin" key="code">
            <p className="muted">Enter the 6-digit code we texted you. It only works for this sign-in.</p>
            <CodeInput value={code} onChange={setCode} />
            {msg && <Notice tone="bad" role="alert">{msg}</Notice>}
            <button className="pill gold block" disabled={code.length !== 6 || busy} onClick={verify}>{busy ? 'Checking' : 'Sign in'}</button>
            <button className="textbtn" onClick={() => { setStep('password'); setMsg(''); }}>Back</button>
          </div>}
        </section>
      </main>}

      {signedIn && <main className="home">
        <header className="topbar"><span className="who">{me ? `${me.name} · ${me.bank?.name}` : ' '}</span><button className="textbtn" onClick={signOut}>Sign out</button></header>
        <section className="hero">
          <p className="kicker fade-up" style={{ animationDelay: '0ms' }}>Available balance</p>
          {me ? <h1 className="balance fade-up num" style={{ animationDelay: '60ms' }} aria-label={masked ? 'Balance hidden' : rs(balance)}>{masked || typeof me.balance !== 'number' ? 'Rs. ••••••' : rs(balance)}</h1> : <div className="skel balance-skel" aria-busy="true" aria-label="Loading balance" />}
          <button className="pill gold block fade-up" style={{ animationDelay: '120ms' }} disabled={!me || masked} onClick={() => setSheet('')}>Send money</button>
        </section>

        {msg && <Notice tone="bad" role="alert">{msg}</Notice>}
        {masked && <Notice tone="warn">
          <b>Verify this device to send money.</b>
          {!me?.device && <><p>Your balance and sending stay hidden until the bank verifies this device.</p><button className="pill dark small" onClick={secureDevice}>Verify this device</button></>}
          {me?.device?.state === 'pending_approval' && <p>This phone is waiting for approval from your already verified phone.</p>}
          {cooling && <><p>The bank is verifying this device. Ready in {remaining}s.</p><div className="bar" aria-hidden="true"><i style={{ transform: `scaleX(${Math.min(1, Math.max(0.04, 1 - remaining / Math.max(1, me?.coolingSeconds ?? 30)))})` }} /></div>{cfg.demoMode && <button className="textbtn dark" onClick={skipWait}>Skip wait (demo only)</button>}</>}
        </Notice>}

        <section>
          <h2 className="sec">Payees</h2>
          {me && masked && <p className="muted">Your payees appear once this device is verified.</p>}
          {me && !masked && payees.length === 0 && <p className="muted">No payees yet.</p>}
          <div className="payees">
            {payees.map((b) => <button key={b.id} className="payee" disabled={masked} onClick={() => setSheet(b.id)}><span className="avatar">{b.name[0]}</span><span>{b.name}</span></button>)}
          </div>
        </section>

        <section>
          <h2 className="sec">Recent</h2>
          <div className="group">
            {!me && [0, 1, 2].map((i) => <div className="grow" key={i}><span className="skel line-skel" /></div>)}
            {me && txs.length === 0 && <div className="grow empty"><span className="muted">No activity yet. Payments you send appear here.</span></div>}
            {txs.slice(0, 5).map((t) => <div className="grow" key={t.id}><span className="avatar sm">{(t.payee || '•')[0]}</span><span className="tx"><b>{t.payee || 'Payment'}</b><small>{hm(t.ts)}{t.reference ? ` · ${t.reference}` : ''}{t.status !== 'completed' ? ` · ${t.status}` : ''}</small></span><b className="num">{t.amount == null ? '••••' : '−' + rs(t.amount)}</b></div>)}
          </div>
        </section>

        {/* Honey: off-screen, hidden from assistive tech and the keyboard. A real person never reaches it; an automated script that clicks everything does. */}
        <button aria-hidden="true" tabIndex={-1} style={{ position: 'absolute', left: '-9999px', top: 0 }} onClick={() => client.honeyTouch()}>Quick transfer</button>
      </main>}

      {signedIn && sheet !== null && <SendSheet me={me} payees={payees} username={username} initialPayee={sheet} setSink={registerSink} onChanged={load} onClose={() => setSheet(null)} />}

      <footer className="foot"><Icon d={P.shield} size={13} />Protected by Police</footer>
    </div>
  );
}
