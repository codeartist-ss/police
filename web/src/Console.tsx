import { useEffect, useRef, useState, type ReactNode } from 'react';
import { clock, rs } from './api';

const HARD = ['otp_context_mismatch', 'replay', 'sig_invalid', 'payload_mismatch', 'honey_touch'];
const LABEL: Record<string, string> = {
  diversion: 'Diverted to shadow', diverted_transfer: 'Shadow transfer', request_rejected: 'Request refused', honey_touch: 'Honey touched',
  blocked_transfer: 'Blocked by registry', device_enrolled: 'Device enrolled', appeal_created: 'Appeal filed', appeal_cleared: 'Appeal cleared',
  account_unlocked: 'Account unlocked', held_released: 'Held payment released', held_rejected: 'Held payment rejected', case_reviewed: 'Case reviewed',
  hold_request: 'Customer hold request', hold_closed: 'Hold request closed', indicator_delayed: 'Indicator delayed', replayed_transfer: 'Shadow transfer replayed',
  verifier_degraded: 'Verifier degraded', otp_context_mismatch: 'OTP used out of context', login_failed: 'Login failed',
};
type Sev = 'high' | 'medium' | 'resolved' | 'info';
const SEV: Record<string, Sev> = {
  diversion: 'high', honey_touch: 'high', blocked_transfer: 'high',
  request_rejected: 'medium', otp_context_mismatch: 'medium', verifier_degraded: 'medium', device_enrolled: 'medium', hold_request: 'medium', appeal_created: 'medium', indicator_delayed: 'medium', login_failed: 'medium',
  appeal_cleared: 'resolved', account_unlocked: 'resolved', held_released: 'resolved', case_reviewed: 'resolved', replayed_transfer: 'resolved', hold_closed: 'resolved',
};
const SEV_TEXT: Record<Sev, string> = { high: 'High', medium: 'Review', resolved: 'Resolved', info: 'Info' };

const Chips = ({ s }: { s: string[] }) => <>{s.map((x) => <span key={x} className={'chip ' + (HARD.includes(x) ? 'hard' : 'soft')} title={HARD.includes(x) ? 'Hard signal' : 'Soft signal'}>{HARD.includes(x) ? '! ' : ''}{x}</span>)}</>;
const Logo = () => <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#1d1f55" /><path d="M16 5l3.2 7.3 7.9.7-6 5.3 1.8 7.8L16 21.6l-6.9 4.1 1.8-7.8-6-5.3 7.9-.7z" fill="#f5b942" /></svg>;

export default function Console({ embedded = false, defaultToken = '', top }: { embedded?: boolean; defaultToken?: string; top?: ReactNode }) {
  const [token, setToken] = useState(localStorage.getItem('police.admin') ?? defaultToken);
  const [draft, setDraft] = useState('');
  const [feed, setFeed] = useState<any>(null);
  const [err, setErr] = useState('');
  const baseline = useRef<number | null>(null); // alerts newer than the first load animate in

  useEffect(() => {
    if (!token) return;
    let live = true;
    const load = async () => {
      try {
        const r = await fetch('/api/admin/feed', { headers: { 'X-Admin-Token': token } });
        if (r.status === 401) { if (live) { setErr('Wrong admin token.'); setFeed(null); } return; }
        const j = await r.json();
        if (live) { if (baseline.current === null) baseline.current = Math.max(0, ...j.alerts.map((a: any) => a.id)); setFeed(j); setErr(''); }
      } catch { if (live) setErr('Cannot reach the server.'); }
    };
    load(); const t = setInterval(load, 2000);
    return () => { live = false; clearInterval(t); };
  }, [token]);

  const act = (path: string, body?: unknown) => fetch(path, { method: 'POST', headers: { 'X-Admin-Token': token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const review = (id: string, decision: 'legitimate' | 'fraud', replay = false) => {
    const msg = decision === 'fraud' ? 'Confirm this was fraud? The indicator stays and the shadow transfers are written off.'
      : replay ? 'Only continue if you have confirmed the customer’s identity out of band. This unlocks the account, clears the indicator and sends the shadow transfers for real.'
      : 'Only continue if you have confirmed the customer’s identity out of band. This unlocks the account and clears the indicator.';
    if (window.confirm(msg)) act(`/api/admin/cases/${id}/review`, { decision, replay });
  };

  if (!token || err === 'Wrong admin token.') return (
    <div className="console" style={{ maxWidth: 440 }}>
      <div className="chead"><div className="brandrow"><Logo /><h1><span>Police</span> Console</h1></div></div>
      <div className="card"><label>Admin token<input type="password" value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
        {err && <div className="err" role="alert" style={{ marginTop: 8 }}>{err}</div>}
        <button className="btn" style={{ marginTop: 12 }} onClick={() => { localStorage.setItem('police.admin', draft); setToken(draft); setErr(''); }}>Open console</button></div>
    </div>
  );

  // What Police did, derived only from the existing feed
  const locked = feed?.users.filter((u: any) => u.locked) ?? [];
  const diverted = feed?.shadow.filter((s: any) => s.status === 'diverted') ?? [];
  const divAmt = diverted.reduce((n: number, s: any) => n + s.amount, 0);
  const blocks = feed?.alerts.filter((a: any) => a.type === 'blocked_transfer') ?? [];
  const flagged = feed?.indicators.filter((i: any) => i.state === 'active' || i.state === 'pending').length ?? 0;
  const shadowAccounts = new Set<string>((feed?.shadow ?? []).map((s: any) => s.payeeAccount));

  return (
    <div className={'console' + (embedded ? ' embedded' : '')}>
      <div className="chead">
        <div className="brandrow"><Logo /><h1><span>Police</span> Console</h1><span className="live"><i /> Live</span></div>
        <div className="saved"><small>Rs. saved</small><b aria-live="polite">{feed ? rs(feed.saved) : '—'}</b></div>
      </div>
      {top}
      {err && <div className="err-line" role="alert">{err}</div>}
      {!feed && !err && <div className="card"><div className="empty">Loading the live feed…</div></div>}
      {feed && <>
        <div className="impact" aria-label="What Police did">
          <div className={'tile ' + (locked.length ? 'safe' : '')}><small>Real accounts locked</small><b>{locked.length ? locked.map((u: any) => `${u.name} (${u.bankId})`).join(', ') : 'None'}</b><span>{locked.length ? 'The real account is frozen' : 'No account is frozen'}</span></div>
          <div className={'tile ' + (divAmt ? 'safe' : '')}><small>Held in the shadow ledger</small><b>{divAmt ? rs(divAmt) : 'Nothing'}</b><span>{divAmt ? 'Real ledger untouched: no real money moved' : 'No diverted transfers'}</span></div>
          <div className={'tile ' + (blocks.length ? 'danger' : '')}><small>Cross-bank blocks</small><b>{blocks.length ? `${blocks.length} by Bank B` : 'None'}</b><span>{blocks.length ? 'Stopped using the shared registry' : 'Registry has not blocked anything'}</span></div>
          <div className={'tile ' + (flagged ? 'danger' : '')}><small>Flagged accounts</small><b>{flagged}</b><span>Shared with other banks as hashes</span></div>
        </div>
        <div className="grid">
          <div className="card"><h3>Live alerts</h3>
            <div className="legend"><span className="chip hard">! hard signal</span><span className="chip soft">soft signal</span><span>Hard signals alone refuse; with a second signal they divert.</span></div>
            {feed.alerts.length === 0 && <div className="empty">Quiet. Nothing to review.</div>}
            {feed.alerts.slice(0, 14).map((a: any) => {
              const sev = SEV[a.type] ?? 'info';
              const xbank = a.type === 'blocked_transfer' && a.bankId === 'bankB';
              const fresh = baseline.current !== null && a.id > baseline.current;
              return (
                <div className={`item alert ${sev}${fresh ? ' fresh' : ''}${xbank ? ' xbank' : ''}`} key={a.id}>
                  <div className="item-h"><span className={'sev ' + sev}>{SEV_TEXT[sev]}</span><b>{xbank ? 'Bank B blocked a flagged payee' : LABEL[a.type] ?? a.type}</b><small>{clock(a.ts)}</small></div>
                  <div>{a.detail}{a.amount ? ` · ${rs(a.amount)}` : ''}</div>
                  {xbank && <span className="xtag">Cross-bank block · Bank B</span>}
                  <div><Chips s={a.signals} /></div>
                </div>);
            })}
          </div>
          <div className="card"><h3>Cases</h3>
            {feed.cases.length === 0 && <div className="empty">No cases yet.</div>}
            {feed.cases.map((k: any) => (
              <div className="item" key={k.sessionId}>
                <div className="item-h"><span className={'sev ' + (k.outcome === 'diverted' ? 'high' : 'medium')}>{k.outcome}</span><b>{k.user}</b><small>session {k.sessionId.slice(0, 6)}{k.amount ? ` · ${rs(k.amount)}` : ''}</small></div>
                <div><Chips s={k.signals} /></div>
                {k.outcome === 'diverted' && k.reviewed && <div><small>Reviewed: {k.reviewNote}</small></div>}
                {k.outcome === 'diverted' && !k.reviewed && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                  <button className="act ghost" onClick={() => review(k.sessionId, 'legitimate')}>Customer verified: unlock + clear</button>
                  {k.amount > 0 && <button className="act ghost" onClick={() => review(k.sessionId, 'legitimate', true)}>…and replay transfers</button>}
                  <button className="act ghost" onClick={() => review(k.sessionId, 'fraud')}>Confirm fraud</button>
                </div>}
              </div>))}
            <h3 style={{ marginTop: 16 }}>Accounts</h3>
            {feed.users.map((u: any) => (
              <div className="item" key={u.id}><div className="item-h"><b>{u.name}</b><small>{u.bankId}</small>
                <span className={'sev ' + (u.locked ? 'high' : 'resolved')} style={{ marginLeft: 'auto' }}>{u.locked ? 'locked' : 'active'}</span>
                {u.locked && <button className="act ghost" onClick={() => act(`/api/admin/users/${u.id}/unlock`)}>Unlock</button>}</div></div>))}
          </div>
          <div className="card"><h3>Shared registry indicators</h3>
            {feed.indicators.length === 0 && <div className="empty">No indicators published.</div>}
            {feed.indicators.map((i: any, n: number) => (
              <div className="item" key={n}><div className="item-h"><span className={'sev ' + (i.state === 'active' ? 'high' : i.state === 'pending' ? 'medium' : 'resolved')}>{i.state ?? i.status}</span><b>{i.type}</b><small>from {i.bankId}</small></div>
                <small>hmac {i.hmac}… · confidence {i.confidence}{i.state === 'pending' ? ` · live from ${clock(i.activeAfter)}` : ''} · expires {new Date(i.expiresAt).toLocaleDateString()}</small></div>))}
            <h3 style={{ marginTop: 16 }}>Appeals</h3>
            {feed.appeals.length === 0 && <div className="empty">No appeals.</div>}
            {feed.appeals.map((a: any) => (
              <div className="item" key={a.id}><div className="item-h"><b>#{a.id} · {a.account}</b><span className={'sev ' + (a.status === 'cleared' ? 'resolved' : 'medium')} style={{ marginLeft: 'auto' }}>{a.status}</span></div>
                <small>{a.message || 'No message'}</small>
                {a.status === 'open' && <div><button className="act" style={{ marginTop: 6 }} onClick={() => act(`/api/admin/appeals/${a.id}/clear`)}>Clear</button></div>}</div>))}
          </div>
          <div className="card"><h3>Held payments</h3>
            {feed.held.length === 0 && <div className="empty">Nothing waiting for review.</div>}
            {feed.held.map((h: any) => (
              <div className="item" key={h.id}><div className="item-h"><b>{h.id} · {h.userName}</b><small>{clock(h.createdAt)}</small></div>
                <div>{rs(h.amount)} → {h.payee || h.payeeAccount}</div><small>{h.reference || 'No reference'} · no money has moved</small>
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button className="act" onClick={() => act(`/api/admin/held/${h.id}/release`)}>Release</button>
                  <button className="act ghost" onClick={() => act(`/api/admin/held/${h.id}/reject`)}>Reject</button>
                </div></div>))}
            <h3 style={{ marginTop: 16 }}>Customer hold requests</h3>
            {feed.holdCases.length === 0 && <div className="empty">No requests.</div>}
            {feed.holdCases.map((h: any) => (
              <div className="item" key={h.id}><div className="item-h"><b>#{h.id} · {h.userName}</b><span className={'sev ' + (h.status === 'closed' ? 'resolved' : 'medium')} style={{ marginLeft: 'auto' }}>{h.status}</span></div>
                <small>{h.message || 'No message'}</small>
                {h.status === 'open' && <div><button className="act ghost" style={{ marginTop: 6 }} onClick={() => act(`/api/admin/hold-cases/${h.id}/close`)}>Close request</button></div>}</div>))}
          </div>
          <div className="card"><h3>Shadow ledger</h3>
            {feed.shadow.length === 0 && <div className="empty">Empty.</div>}
            {feed.shadow.map((s: any) => (
              <div className="item" key={s.id}><div className="item-h"><b>{rs(s.amount)}</b><span>→ {s.payeeAccount}</span>{shadowAccounts.has(s.payeeAccount) && s.status === 'diverted' && <span className="mule">Mule account</span>}<small>{clock(s.createdAt)}</small></div>
                <small>{s.status === 'diverted' ? 'Held here only. It never reached the real ledger.' : s.status}</small></div>))}
          </div>
        </div>
      </>}
    </div>
  );
}
