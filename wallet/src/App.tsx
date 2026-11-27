import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createClient, type Kind, type Signer } from './client';
import { createSigner, forgetSigner, getSigner } from './device';
import BankView from './BankView';

const client = createClient('', sessionStorage.getItem('starry.token') ?? '');
const ACCOUNTS = [
  { username: 'sara', name: 'Sara', bank: 'BankA' },
  { username: 'bilal', name: 'Bilal', bank: 'BankB' },
];
const rs = (n: number) => 'Rs. ' + Math.round(n).toLocaleString('en-US');
const hm = (ts: number) => new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
type Sink = ((code: string) => void) | null;

const Logo = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <path d="M16 3l3.6 8.2 8.9.8-6.7 5.9 2 8.7L16 22l-7.8 4.6 2-8.7-6.7-5.9 8.9-.8z" fill="#f5b942" />
    <circle cx="26" cy="6" r="1.6" fill="#fff" /><circle cx="5" cy="25" r="1.2" fill="#fff" />
  </svg>
);
const Icon = ({ d }: { d: string }) => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
const I = { send: 'M22 2L11 13M22 2l-7 20-4-9-9-4z', plus: 'M12 5v14M5 12h14', home: 'M3 11l9-8 9 8v10a1 1 0 01-1 1h-5v-7H9v7H4a1 1 0 01-1-1z', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', users: 'M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM23 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8', shield: 'M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5z', inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13l3.5 7v6a2 2 0 01-2 2H4a2 2 0 01-2-2v-6z' };

/** Simulated phone notification fed by the real /api/sms endpoint. "Use code" fills the OTP box; you still approve it. */
function Inbox({ username, sink }: { username: string; sink: Sink }) {
  const [msg, setMsg] = useState<any>(null);
  const [dismissed, setDismissed] = useState(0);
  useEffect(() => {
    let live = true;
    const load = async () => { const r = await client.sms(username); if (live) setMsg(r.json.messages?.[0] ?? null); };
    load(); const i = setInterval(load, 1500);
    return () => { live = false; clearInterval(i); };
  }, [username]);
  if (!msg || msg.id === dismissed || Date.now() - msg.ts > 120_000) return null;
  const code = /\b(\d{6})\b/.exec(msg.body)?.[1];
  return (
    <div className="notif" role="status">
      <div className="notif-top"><span>Messages</span><span>now</span></div>
      <div className="notif-body">{msg.body}</div>
      <div className="notif-actions">
        {sink && code && <button onClick={() => { sink(code); setDismissed(msg.id); }}>Use code {code}</button>}
        <button className="quiet" onClick={() => setDismissed(msg.id)}>Dismiss</button>
      </div>
    </div>
  );
}

/** review -> sign on this phone -> bound OTP -> send. Nothing here is faked: success is whatever the backend returns. */
function Flow(p: { sentence: string; kind: Kind; endpoint: string; title: string; prepare: any; fields: any; lines: [string, string][]; cta: string; username: string; setSink: (s: Sink) => void; onClose: () => void; onDone: () => void; onHold: () => void }) {
  const [stage, setStage] = useState<'review' | 'working' | 'otp' | 'done' | 'error'>('review');
  const [proof, setProof] = useState<any>(null);
  const [code, setCode] = useState('');
  const [err, setErr] = useState<any>(null);
  const [res, setRes] = useState<any>(null);
  const [appeal, setAppeal] = useState<'' | 'form' | 'sent'>('');
  const [appealMsg, setAppealMsg] = useState('');

  useEffect(() => { if (stage === 'otp') { p.setSink((c) => setCode(c)); return () => p.setSink(null); } }, [stage]);

  async function approve() {
    setStage('working'); setErr(null);
    const signer = await getSigner(p.username);
    if (!signer) { setErr({ message: 'This phone is not verified yet.' }); setStage('error'); return; }
    const a = await client.approve(p.kind, p.prepare, signer);
    if (!a.ok) { setErr(a.error); setStage('error'); return; }
    setProof(a); setStage('otp');
  }
  async function submit() {
    setStage('working');
    const r = await client.commit(p.endpoint, p.fields, proof, code);
    if (r.ok) { setRes(r.json); setStage('done'); return; }
    setErr(r.json);
    setStage(String(r.json.error ?? '').startsWith('otp_') ? 'otp' : 'error');
  }
  async function resend() { setErr(null); setCode(''); const r = await client.requestOtp(p.kind, proof.intentHash); if (!r.ok) setErr(r.json); }
  async function sendAppeal() { const r = await client.appeal(err.account, appealMsg, p.username); setAppeal(r.ok ? 'sent' : 'form'); }

  return (
    <div className="screen">
      <div className="topbar"><button className="back" onClick={p.onClose} aria-label="Back">‹</button><h2>{p.title}</h2></div>
      {stage === 'review' && <div className="pad">
        <p className="sentence">{p.sentence}</p>
        <div className="review">{p.lines.map(([k, v]) => <div className="line" key={k}><span>{k}</span><b>{v}</b></div>)}</div>
        <p className="hint"><Icon d={I.shield} /> Your phone will sign these exact details. If anything changes afterwards, the bank rejects it.</p>
        <button className="cta" onClick={approve}>{p.cta}</button>
      </div>}
      {stage === 'working' && <div className="pad center"><div className="spinner" /><p>Checking with the bank…</p></div>}
      {stage === 'otp' && <div className="pad">
        <h3>Enter your code</h3>
        <p className="hint">We texted a 6-digit code. It only works for this exact request.</p>
        <input className="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="••••••" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
        {err && <div className="error" role="alert">{err.message}</div>}
        <button className="cta" disabled={code.length !== 6} onClick={submit}>Confirm</button>
        <button className="link" onClick={resend}>Send a new code</button>
      </div>}
      {stage === 'done' && res && proof && <div className="pad center">
        <div className="check"><svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5 9-10" /></svg></div>
        <h3>{p.kind === 'transfer' ? 'Money sent' : 'Recipient added'}</h3>
        {p.kind === 'transfer' && <div className="big">{rs(proof.record.amount)}</div>}
        <div className="review left">
          {p.lines.map(([k, v]) => <div className="line" key={k}><span>{k}</span><b>{v}</b></div>)}
          {res.reference && <div className="line"><span>Reference</span><b>{res.reference}</b></div>}
          {typeof res.newBalance === 'number' && <div className="line"><span>New balance</span><b>{rs(res.newBalance)}</b></div>}
        </div>
        <div className="proof">
          <div className="proof-h"><Icon d={I.shield} /> Verified on your phone</div>
          <ul className="signed-list">
            {p.kind === 'transfer' ? <li>Send <b>{rs(proof.record.amount)}</b> to account <b>{proof.record.payee}</b></li> : <li>Add <b>{proof.record.reference}</b> ({proof.record.payee}) as a recipient</li>}
            {p.kind === 'transfer' && <li>Note: {proof.record.reference || 'none'}</li>}
            <li>Works once, and only until {hm(proof.record.expiresAt)}</li>
            <li>Signed on this phone at {hm(proof.record.issuedAt)}</li>
          </ul>
          <div className="proof-b">Signed by this phone and accepted by the bank.<br />Intent <code>{proof.intentHash.slice(0, 16)}…</code> · nonce <code>{String(proof.record.nonce).slice(0, 8)}</code> · signed {hm(proof.record.issuedAt)}</div>
        </div>
        <button className="cta" onClick={p.onDone}>Done</button>
      </div>}
      {stage === 'error' && <div className="pad">
        <div className="error big-error" role="alert">{err?.message ?? 'Something went wrong.'}</div>
        {err?.error === 'account_locked' && <button className="cta" onClick={p.onHold}>Why is my account on hold?</button>}
        {err?.error === 'payee_flagged' && appeal === '' && <button className="cta ghost" onClick={() => setAppeal('form')}>Appeal this block</button>}
        {appeal === 'form' && <><textarea rows={3} placeholder="Why is this recipient legitimate?" value={appealMsg} onChange={(e) => setAppealMsg(e.target.value)} /><button className="cta" onClick={sendAppeal}>Send appeal to the bank</button></>}
        {appeal === 'sent' && <div className="ok">Appeal sent. The bank will review it.</div>}
        <button className="link" onClick={p.onClose}>Back to wallet</button>
      </div>}
    </div>
  );
}

function Hold({ onClose }: { onClose: () => void }) {
  const [msg, setMsg] = useState('');
  const [reply, setReply] = useState('');
  async function send() { const r = await client.holdCase(msg); setReply(r.json.message ?? 'Please try again.'); }
  return <div className="screen"><div className="topbar"><button className="back" onClick={onClose}>‹</button><h2>Account on hold</h2></div>
    <div className="pad"><p>We pause some actions while we review recent activity on an account. Your money is safe. Tell us anything that helps, and someone from the bank will contact you.</p>
      {reply ? <div className="ok">{reply}</div> : <><textarea rows={4} placeholder="Anything you’d like us to know? (optional)" value={msg} onChange={(e) => setMsg(e.target.value)} /><button className="cta" onClick={send}>Ask the bank to review</button></>}</div></div>;
}

export default function App() {
  const [cfg, setCfg] = useState<any>({ demoMode: false });
  const [username, setUsername] = useState(sessionStorage.getItem('starry.user') ?? '');
  const [screen, setScreen] = useState<'welcome' | 'otp' | 'main' | 'send' | 'recipient' | 'hold'>(client.getToken() ? 'main' : 'welcome');
  const [tab, setTab] = useState<'home' | 'activity' | 'recipients'>('home');
  const [password, setPassword] = useState('');
  const [pendingId, setPendingId] = useState('');
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState<any>(null);
  const [bens, setBens] = useState<any[]>([]);
  const [txs, setTxs] = useState<any[]>([]);
  const [signer, setSigner] = useState<Signer | null>(null);
  const [skew, setSkew] = useState(0);
  const [, tick] = useState(0);
  const [sink, setSink] = useState<Sink>(null);
  const [form, setForm] = useState({ payeeId: '', amount: '', reference: '', account: '', name: '', go: false });
  const secure = typeof crypto !== 'undefined' && !!crypto.subtle; // WebCrypto only exists on HTTPS or localhost
  const acct = ACCOUNTS.find((a) => a.username === username);
  const registerSink = useCallback((s: Sink) => setSink(() => s), []);

  useEffect(() => { client.config().then((r) => { setCfg(r.json); if (r.json.demoMode) setPassword('demo1234'); }); }, []);

  const load = useCallback(async () => {
    const m = await client.me();
    if (m.status === 401) { client.setToken(''); sessionStorage.removeItem('starry.token'); setScreen('welcome'); return; }
    setMe(m.json); setSkew(m.json.now - Date.now());
    const s = await getSigner(m.json.username);
    if (s && !m.json.device) { await forgetSigner(m.json.username); setSigner(null); } else setSigner(s);
    const [b, t] = await Promise.all([client.beneficiaries(), client.transactions()]);
    setBens(b.json.beneficiaries ?? []); setTxs(t.json.transactions ?? []);
  }, []);
  useEffect(() => { if (screen === 'main') load(); }, [screen, load]);

  const cooling = me?.device?.state === 'cooling';
  const remaining = cooling ? Math.max(0, Math.ceil((me.device.trustedAfter - (Date.now() + skew)) / 1000)) : 0;
  useEffect(() => {
    if (!cooling) return;
    const i = setInterval(() => { tick((n) => n + 1); }, 500);
    return () => clearInterval(i);
  }, [cooling]);
  useEffect(() => { if (cooling && remaining === 0) load(); }, [cooling, remaining, load]);

  const OFFLINE = 'We can’t reach the bank right now. Check your connection and try again.';
  async function signIn() {
    setBusy(true); setMsg('');
    try {
      const s = await getSigner(username);
      const r = await client.login(username, password, s?.deviceId);
      if (!r.ok) { setMsg(r.json.message ?? 'Could not sign in.'); return; }
      setPendingId(r.json.pendingId); setCode(''); setScreen('otp');
    } catch { setMsg(OFFLINE); } finally { setBusy(false); }
  }
  async function verify() {
    setBusy(true);
    try {
      const r = await client.verifyLogin(pendingId, code);
      if (!r.ok) { setMsg(r.json.message ?? 'That code did not work.'); return; }
      sessionStorage.setItem('starry.token', r.json.token); sessionStorage.setItem('starry.user', username);
      setMsg(''); setTab('home'); setScreen('main');
    } catch { setMsg(OFFLINE); } finally { setBusy(false); }
  }
  useEffect(() => { if (screen === 'otp') { registerSink((c) => setCode(c)); return () => registerSink(null); } }, [screen, registerSink]);

  async function signOut() { await client.logout(); sessionStorage.removeItem('starry.token'); setMe(null); setScreen('welcome'); }
  async function secureDevice() { if (!secure) { setMsg('Open this wallet over HTTPS to verify your phone.'); return; } const s = await createSigner(username); const r = await client.registerDevice(s); if (!r.ok) setMsg(r.json.message); load(); }
  async function skipWait() { if (me?.device) { await client.trustDeviceDemo(me.device.id); load(); } }
  const back = () => { setScreen('main'); setForm({ payeeId: '', amount: '', reference: '', account: '', name: '', go: false }); };
  const done = () => { back(); load(); };

  const masked = me?.viewMode === 'masked';
  const verified = me?.device?.state === 'trusted';
  const visibleBens = bens.filter((b) => !b.h); // the hidden decoy (h:1) is never shown
  const payee = bens.find((b) => b.id === form.payeeId);
  const amount = Number(form.amount);
  const needDevice = (what: string) => setMsg(`Verify this phone first to ${what}.`);

  let content: ReactNode;
  if (screen === 'welcome') content = (
    <div className="welcome">
      <div className="brand"><Logo size={44} /><h1>Starry Wallet</h1><p>Send money with confidence.</p></div>
      <div className="pad">
        <h3>Choose your account</h3>
        {ACCOUNTS.map((a) => <button key={a.username} className={'acct' + (a.username === username ? ' on' : '')} onClick={() => setUsername(a.username)}><span className="avatar">{a.name[0]}</span><span><b>{a.name}</b><small>{a.bank} · Everyday account</small></span></button>)}
        {!secure && <div className="notice calm" role="note"><b>Secure connection needed for device keys</b><p>This page is on HTTP, so your browser can’t create a key for this phone. You can still sign in. To verify your phone, open the HTTPS link.</p></div>}
        <label className="field">Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && username && signIn()} /></label>
        {msg && <div className="error" role="alert">{msg}</div>}
        <button className="cta" disabled={!username || !password || busy} onClick={signIn}>Continue</button>
        {cfg.demoMode && <p className="hint">Demo mode: password is prefilled. Synthetic data only.</p>}
      </div>
    </div>
  );
  else if (screen === 'otp') content = (
    <div className="screen"><div className="topbar"><button className="back" onClick={() => setScreen('welcome')}>‹</button><h2>Verify it’s you</h2></div>
      <div className="pad"><p className="hint">We sent a 6-digit code to your phone. It only works for this sign-in.</p>
        <input className="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="••••••" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && code.length === 6 && verify()} autoFocus />
        {msg && <div className="error" role="alert">{msg}</div>}
        <button className="cta" disabled={code.length !== 6 || busy} onClick={verify}>Sign in</button></div></div>
  );
  else if (screen === 'send') content = (form.payeeId && amount > 0 && form.go) ? (
    <Flow kind="transfer" endpoint="/api/transfer" sentence={`You’re sending ${rs(amount)} to ${payee?.name ?? 'this recipient'}.`} title="Review payment" username={username} setSink={registerSink} onClose={() => setForm({ ...form, go: false })} onDone={done} onHold={() => setScreen('hold')}
      prepare={{ payeeId: form.payeeId, amount, reference: form.reference }} fields={{ payeeId: form.payeeId, amount, currency: 'PKR', reference: form.reference }}
      lines={[['To', payee?.name ?? ''], ['Account', payee?.account ?? ''], ['Amount', rs(amount)], ['Note', form.reference || '—']]} cta="Approve with this phone" />
  ) : (
    <div className="screen"><div className="topbar"><button className="back" onClick={back}>‹</button><h2>Send money</h2></div>
      <div className="pad">
        <label className="field">To</label>
        <div className="chips">{visibleBens.map((b) => <button key={b.id} className={'chip' + (form.payeeId === b.id ? ' on' : '')} onClick={() => setForm({ ...form, payeeId: b.id })}><span className="avatar sm">{b.name[0]}</span>{b.name}</button>)}</div>
        <label className="field">Amount (PKR)<input className="amount" inputMode="decimal" placeholder="0" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/[^\d]/g, '') })} /></label>
        <label className="field">Note (optional)<input maxLength={60} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></label>
        <button className="cta" disabled={!form.payeeId || !(amount > 0)} onClick={() => setForm({ ...form, go: true })}>Review</button>
      </div></div>
  );
  else if (screen === 'recipient') {
    const account = form.account.trim().toUpperCase();
    content = form.go ? (
      <Flow kind="payee_add" endpoint="/api/payees" sentence={`You’re adding ${form.name} as a recipient. You’ll be able to send them money after this is approved.`} title="Review recipient" username={username} setSink={registerSink} onClose={() => setForm({ ...form, go: false })} onDone={done} onHold={() => setScreen('hold')}
        prepare={{ account, name: form.name }} fields={{ account, name: form.name }} lines={[['Name', form.name], ['Account', account]]} cta="Approve with this phone" />
    ) : (
      <div className="screen"><div className="topbar"><button className="back" onClick={back}>‹</button><h2>Add recipient</h2></div>
        <div className="pad">
          <label className="field">Name<input maxLength={40} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="field">Account number<input placeholder="ACC-1234-NAME" value={form.account} onChange={(e) => setForm({ ...form, account: e.target.value })} /></label>
          <button className="cta" disabled={!form.name.trim() || !/^ACC-[A-Z0-9-]{3,30}$/.test(account)} onClick={() => setForm({ ...form, go: true })}>Review</button>
        </div></div>
    );
  } else if (screen === 'hold') content = <Hold onClose={() => setScreen('main')} />;
  else content = (
    <div className="main">
      <header className="hdr"><div><small>Welcome back</small><b>{me?.name ?? acct?.name}</b></div><div className="hdr-r"><span className="bank">{me?.bank?.name}</span><button className="signout" onClick={signOut}>Sign out</button></div></header>
      <div className="scroll">
        {tab === 'home' && <>
          {!me ? <div className="card skeleton" aria-busy="true" aria-label="Loading balance" /> : <div className="card">
            <div className="card-top"><span>Available balance</span>{verified && <span className="vchip"><Icon d={I.shield} /> Verified phone</span>}</div>
            <div className="balance">{masked || me?.balance == null ? 'Rs. ••••••' : rs(me.balance)}</div>
            <div className="card-bot"><span>{me?.account}</span>{me?.dailyLimit != null && <span>Daily limit {rs(me.dailyLimit)}</span>}</div>
          </div>}
          {masked && <div className="notice">
            <b>Secure this phone to unlock everything.</b>
            {!me?.device && <><p>Balance and sending are hidden until this phone is verified with the bank.</p><button className="cta sm" onClick={secureDevice}>Verify this phone</button></>}
            {cooling && <><p>The bank is verifying your phone. Ready in {remaining}s.</p><div className="bar"><i style={{ width: `${Math.max(4, 100 - (remaining / Math.max(1, cfg.coolingSeconds ?? 30)) * 100)}%` }} /></div>{cfg.demoMode && <button className="link" onClick={skipWait}>Skip wait (demo only)</button>}</>}
          </div>}
          {msg && <div className="error pad0" role="alert">{msg}</div>}
          <div className="actions">
            <button onClick={() => { setMsg(''); masked ? needDevice('send money') : setScreen('send'); }}><span><Icon d={I.send} /></span>Send</button>
            <button onClick={() => { setMsg(''); masked ? needDevice('add a recipient') : setScreen('recipient'); }}><span><Icon d={I.plus} /></span>Add recipient</button>
          </div>
          <h3 className="sec">Recent activity</h3>
          <TxList txs={txs} />
        </>}
        {tab === 'activity' && <><h3 className="sec">Activity</h3><TxList txs={txs} /></>}
        {tab === 'recipients' && <><h3 className="sec">Recipients</h3>{visibleBens.length === 0 && <div className="empty"><Icon d={I.users} /><b>No recipients yet</b><span>Add someone to start sending money.</span></div>}{visibleBens.map((b) => <div className="tx" key={b.id}><span className="avatar">{b.name[0]}</span><span className="tx-m"><b>{b.name}</b><small>{b.note}</small></span><small className="acc">{b.account}</small></div>)}
          <button className="cta ghost" onClick={() => { setMsg(''); masked ? needDevice('add a recipient') : setScreen('recipient'); }}>Add recipient</button>{msg && <div className="error pad0" role="alert">{msg}</div>}</>}
      </div>
      <nav className="tabs">{([['home', I.home, 'Home'], ['activity', I.list, 'Activity'], ['recipients', I.users, 'Recipients']] as const).map(([k, d, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setMsg(''); }}><Icon d={d} />{l}</button>)}</nav>
      {/* Honey: off-screen, hidden from assistive tech and the keyboard. A real person never reaches it; an automated script that clicks everything does. */}
      <button aria-hidden="true" tabIndex={-1} style={{ position: 'absolute', left: '-9999px', top: 0 }} onClick={() => client.honeyTouch()}>Quick transfer</button>
    </div>
  );

  return (
    <div className="stage">
      <div className="phone">
        <Inbox username={username} sink={sink} />
        {content}
        <div className="foot"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={I.shield} /></svg>Protected by Police<span>· demo, synthetic data</span></div>
      </div>
      {cfg.demoMode && <BankView />}
    </div>
  );
}

function TxList({ txs }: { txs: any[] }) {
  if (!txs.length) return <div className="empty"><Icon d={I.list} /><b>No activity yet</b><span>Payments you send will show up here.</span></div>;
  return <>{txs.map((t) => <div className="tx" key={t.id}><span className="avatar">{(t.payee || '•')[0]}</span><span className="tx-m"><b>{t.payee || 'Payment'}</b><small>{hm(t.ts)}{t.reference ? ` · ${t.reference}` : ''}{t.status !== 'completed' ? ` · ${t.status}` : ''}</small></span><b className="amt">{t.amount == null ? '••••' : '−' + rs(t.amount)}</b></div>)}</>;
}
