import { useEffect, useState } from 'react';
import { clock, rs } from './api';

const HARD = ['otp_context_mismatch', 'replay', 'sig_invalid', 'payload_mismatch', 'honey_touch'];
const LABEL: Record<string, string> = {
  diversion: 'Diverted to shadow', diverted_transfer: 'Shadow transfer', request_rejected: 'Request refused', honey_touch: 'Honey touched',
  blocked_transfer: 'Blocked by registry', device_enrolled: 'Device enrolled', appeal_created: 'Appeal filed', appeal_cleared: 'Appeal cleared',
  account_unlocked: 'Account unlocked', verifier_degraded: 'Verifier degraded', otp_context_mismatch: 'OTP used out of context', login_failed: 'Login failed',
};
const sev = (t: string) => (['diversion', 'honey_touch', 'request_rejected', 'blocked_transfer', 'otp_context_mismatch', 'verifier_degraded'].includes(t) ? 'bad' : t.startsWith('appeal_c') || t === 'account_unlocked' ? 'ok' : '');
const Chips = ({ s }: { s: string[] }) => <>{s.map((x) => <span key={x} className={'chip' + (HARD.includes(x) ? ' hard' : '')}>{x}</span>)}</>;

export default function Console({ embedded = false, defaultToken = '' }: { embedded?: boolean; defaultToken?: string }) {
  const [token, setToken] = useState(localStorage.getItem('police.admin') ?? defaultToken);
  const [draft, setDraft] = useState('');
  const [feed, setFeed] = useState<any>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!token) return;
    let live = true;
    const load = async () => {
      try {
        const r = await fetch('/api/admin/feed', { headers: { 'X-Admin-Token': token } });
        if (r.status === 401) { if (live) { setErr('Wrong admin token.'); setFeed(null); } return; }
        const j = await r.json(); if (live) { setFeed(j); setErr(''); }
      } catch { if (live) setErr('Cannot reach server.'); }
    };
    load(); const t = setInterval(load, 2000);
    return () => { live = false; clearInterval(t); };
  }, [token]);

  const act = (path: string) => fetch(path, { method: 'POST', headers: { 'X-Admin-Token': token } });

  if (!token || err === 'Wrong admin token.') return (
    <div className="console" style={{ maxWidth: 420 }}>
      <div className="chead"><h1><span>Police</span> Console</h1></div>
      <div className="card"><label>Admin token<input type="password" value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
        {err && <div className="err">{err}</div>}
        <button className="btn" style={{ marginTop: 10 }} onClick={() => { localStorage.setItem('police.admin', draft); setToken(draft); setErr(''); }}>Open console</button></div>
    </div>
  );

  return (
    <div className={'console' + (embedded ? ' embedded' : '')}>
      <div className="chead">
        <h1><span>Police</span> Console</h1>
        <div className="saved"><small>Rs. saved</small><b>{feed ? rs(feed.saved) : '—'}</b></div>
      </div>
      {err && <div className="err">{err}</div>}
      {feed && <div className="grid">
        <div className="card"><h3>Live alerts</h3>
          {feed.alerts.length === 0 && <div className="empty">Quiet. Nothing to review.</div>}
          {feed.alerts.filter((a: any) => a.type !== 'login_failed' || true).slice(0, 14).map((a: any) => (
            <div className="item" key={a.id}>
              <span className={'tag ' + sev(a.type)}>{LABEL[a.type] ?? a.type}</span> <small>{clock(a.ts)}</small>
              <div>{a.detail}{a.amount ? ` · ${rs(a.amount)}` : ''}</div><Chips s={a.signals} />
            </div>))}
        </div>
        <div className="card"><h3>Cases</h3>
          {feed.cases.length === 0 && <div className="empty">No cases yet.</div>}
          {feed.cases.map((k: any) => (
            <div className="item" key={k.sessionId}>
              <span className={'tag ' + (k.outcome === 'diverted' ? 'bad' : '')}>{k.outcome}</span> · {k.user} · session {k.sessionId.slice(0, 6)}
              {k.amount ? ` · ${rs(k.amount)}` : ''}<div><Chips s={k.signals} /></div>
            </div>))}
          <h3 style={{ marginTop: 14 }}>Accounts</h3>
          {feed.users.map((u: any) => (
            <div className="item" key={u.id}>{u.name} ({u.bankId}) · {u.locked ? <b style={{ color: 'var(--bad)' }}>locked</b> : 'active'}
              {u.locked && <button className="btn ghost" style={{ padding: '3px 10px', marginLeft: 8 }} onClick={() => act(`/api/admin/users/${u.id}/unlock`)}>Unlock</button>}</div>))}
        </div>
        <div className="card"><h3>Shared registry indicators</h3>
          {feed.indicators.length === 0 && <div className="empty">No indicators published.</div>}
          {feed.indicators.map((i: any, n: number) => (
            <div className="item" key={n}><span className={'tag ' + (i.status === 'active' ? 'bad' : 'ok')}>{i.status}</span> · {i.type} · from {i.bankId}
              <div><small>hmac {i.hmac}… · confidence {i.confidence} · expires {new Date(i.expiresAt).toLocaleDateString()}</small></div></div>))}
          <h3 style={{ marginTop: 14 }}>Appeals</h3>
          {feed.appeals.length === 0 && <div className="empty">No appeals.</div>}
          {feed.appeals.map((a: any) => (
            <div className="item" key={a.id}>#{a.id} · {a.account} · <span className={'tag ' + (a.status === 'cleared' ? 'ok' : '')}>{a.status}</span>
              <div><small>{a.message || 'No message'}</small></div>
              {a.status === 'open' && <button className="btn" style={{ padding: '4px 12px', marginTop: 4 }} onClick={() => act(`/api/admin/appeals/${a.id}/clear`)}>Clear</button>}</div>))}
        </div>
        <div className="card"><h3>Shadow ledger</h3>
          {feed.shadow.length === 0 && <div className="empty">Empty.</div>}
          {feed.shadow.map((s: any) => <div className="item" key={s.id}>{s.id} · {rs(s.amount)} → {s.payeeAccount}<div><small>{clock(s.createdAt)} · never reached the real ledger</small></div></div>)}
        </div>
      </div>}
    </div>
  );
}
