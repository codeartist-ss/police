import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, P, Segmented, clock, rs, useCountUp } from './ui';

const HARD = ['otp_context_mismatch', 'replay', 'sig_invalid', 'payload_mismatch', 'honey_touch'];
type Sev = 'bad' | 'warn' | 'ok';
// Only events that matter to Scenarios A, B1 and B2 (and clearing an appeal) are shown.
const META: Record<string, { title: string; sev: Sev }> = {
  diversion: { title: 'Session diverted', sev: 'bad' }, diverted_transfer: { title: 'Transfer diverted', sev: 'bad' },
  honey_touch: { title: 'Decoy touched', sev: 'bad' }, blocked_transfer: { title: 'Bank B blocked a payment', sev: 'bad' },
  request_rejected: { title: 'Request refused', sev: 'warn' }, otp_context_mismatch: { title: 'Code used out of context', sev: 'warn' }, appeal_created: { title: 'Appeal filed', sev: 'warn' },
  appeal_cleared: { title: 'Appeal cleared', sev: 'ok' }, device_held: { title: 'New device held for approval', sev: 'warn' }, account_unlocked: { title: 'Account unlocked', sev: 'ok' },
};
const Logo = () => <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#2d2f7a" /><path d="M16 5l3.2 7.3 7.9.7-6 5.3 1.8 7.8L16 21.6l-6.9 4.1 1.8-7.8-6-5.3 7.9-.7z" fill="#f5b942" /></svg>;
const Chips = ({ s }: { s: string[] }) => s.length === 0 ? <p className="muted">No signals on this event.</p> : <div className="chips">{s.map((x) => <span key={x} className={'chip ' + (HARD.includes(x) ? 'hard' : 'soft')}>{x}</span>)}</div>;

export default function Console() {
  const [token, setToken] = useState(localStorage.getItem('police.admin') || (location.hostname === 'localhost' ? 'police-demo' : ''));
  const [draft, setDraft] = useState('');
  const [feed, setFeed] = useState<any>(null);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  const [tab, setTab] = useState('signals');
  const baseline = useRef<number | null>(null); // alerts newer than the first load animate in

  useEffect(() => {
    if (!token) return;
    let live = true;
    const load = async () => {
      try {
        const r = await fetch('/api/admin/feed', { headers: { 'X-Admin-Token': token } });
        if (r.status === 401) { if (live) { setErr('That token is not right.'); setFeed(null); } return; }
        const j = await r.json();
        if (live) { if (baseline.current === null) baseline.current = Math.max(0, ...j.alerts.map((a: any) => a.id)); setFeed(j); setErr(''); }
      } catch { if (live) setErr('Cannot reach the server.'); }
    };
    load(); const t = setInterval(load, 2000);
    return () => { live = false; clearInterval(t); };
  }, [token]);

  const act = (path: string) => fetch(path, { method: 'POST', headers: { 'X-Admin-Token': token } });
  const saved = useCountUp(feed?.saved ?? 0);
  const alerts: any[] = useMemo(() => (feed?.alerts ?? []).filter((a: any) => META[a.type]).slice(0, 30), [feed]);
  const current = alerts.find((a) => a.id === sel) ?? alerts[0];

  if (!token || err === 'That token is not right.') return (
    <div className="console-page"><div className="cband"><div className="cband-in"><div className="cbrand"><Logo />Police Console</div></div></div>
      <div className="csplit single"><section className="card-w"><h2>Admin token</h2>
        <label className="field"><span>Token</span><input type="password" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && draft && (localStorage.setItem('police.admin', draft), setToken(draft), setErr(''))} /></label>
        {err && <p className="err-line" role="alert">{err}</p>}
        <button className="pill gold" disabled={!draft} onClick={() => { localStorage.setItem('police.admin', draft); setToken(draft); setErr(''); }}>Open console</button></section></div></div>
  );

  const user = current ? feed?.users.find((u: any) => u.id === current.userId) : undefined;
  const destination = current && (current.type === 'diversion' || current.type === 'diverted_transfer') ? feed?.shadow.find((s: any) => s.userId === current.userId) : undefined;
  const xbank = current?.type === 'blocked_transfer' && current.bankId === 'bankB';
  const muleForBlock = xbank ? feed?.shadow[0]?.payeeAccount : undefined;
  const openAppeals = feed?.appeals.filter((a: any) => a.status === 'open').length ?? 0;

  return (
    <div className="console-page">
      <header className="cband">
        <div className="cband-in">
          <div className="cbrand"><Logo />Police Console<span className="live"><i aria-hidden="true" />Live</span></div>
          <div className="saved-hero fade-up"><small>Rs. saved</small><b aria-live="polite">{feed ? rs(saved) : '—'}</b></div>
        </div>
      </header>

      <div className="csplit">
        <section className="feedcard" aria-label="Alerts">
          <h2 className="ch">Alerts</h2>
          {err && <p className="err-line pad" role="alert">{err}</p>}
          {!feed && !err && <p className="muted pad">Loading the live feed…</p>}
          {feed && alerts.length === 0 && <p className="muted pad">Quiet. Nothing to review.</p>}
          {alerts.map((a) => {
            const m = META[a.type]; const fresh = baseline.current !== null && a.id > baseline.current;
            const title = a.type === 'blocked_transfer' && a.bankId === 'bankB' ? 'Bank B blocked a payment' : m.title;
            return <button key={a.id} className={'arow rise' + (fresh ? ' fresh' : '') + (current?.id === a.id ? ' sel' : '')} aria-current={current?.id === a.id} onClick={() => { setSel(a.id); setTab('signals'); }}>
              <span className={'dot ' + m.sev} aria-hidden="true" /><span className="arow-t">{title}</span><time>{clock(a.ts)}</time></button>;
          })}
        </section>

        <section className="detail" aria-label="Case detail">
          {!current ? <p className="muted">Select an alert to see its signals.</p> : <>
            <div className="detail-head"><div><h2>{xbank ? 'Bank B blocked a payment' : META[current.type].title}</h2>
              <p className="muted small">{clock(current.ts)}{user ? ` · ${user.name} · ${user.bankId}` : ''}{current.amount ? ` · ${rs(current.amount)}` : ''}</p></div></div>
            <p className="summary">{current.detail}</p>
            <Segmented label="Detail" options={[{ id: 'signals', label: 'Signals' }, { id: 'indicators', label: 'Indicators' }, { id: 'appeals', label: openAppeals ? `Appeals (${openAppeals})` : 'Appeals' }]} value={tab} onChange={setTab} />

            {tab === 'signals' && <div className="pane" key="signals">
              <Chips s={current.signals} />
              <p className="legend"><span className="chip hard">hard</span> a hard signal alone refuses the request. <span className="chip soft">soft</span> signals add up. A hard signal plus any second signal diverts.</p>
              {xbank && <div className="callout"><span className="tag blocked">Blocked</span><div><b>Cross-bank block at Bank B</b><p>Payment of {rs(current.amount)} stopped by the shared registry{muleForBlock ? <> to mule account <code className="acct">{muleForBlock}</code></> : ''}.</p></div></div>}
              {destination && <div className="callout"><span className="tag mule">Mule account</span><div><b>{destination.payeeAccount}</b><p>Funds were sent here in the shadow ledger only. No real money moved.</p></div></div>}
              {current.type === 'diversion' && user && <div className="callout"><Icon d={P.lock} /><div><b>Real account {user.locked ? 'locked' : 'unlocked'}</b><p>{user.name}’s real account {user.locked ? 'is frozen until staff unlock it.' : 'is open again.'}</p>{user.locked && <button className="pill dark small" onClick={() => act(`/api/admin/users/${user.id}/unlock`)}>Unlock account</button>}</div></div>}
            </div>}

            {tab === 'indicators' && <div className="pane" key="indicators">
              {feed.indicators.length === 0 && <p className="muted">No indicators published.</p>}
              <div className="list">{feed.indicators.map((i: any, n: number) => (
                <div className="irow" key={n}><span className={'dot ' + (i.state === 'active' ? 'bad' : i.state === 'pending' ? 'warn' : 'ok')} aria-hidden="true" />
                  <div><b>{i.state === 'cleared' ? 'Cleared' : i.state === 'pending' ? 'Pending' : 'Active'} · from {i.bankId}</b><small>hash {i.hmac}… · expires {new Date(i.expiresAt).toLocaleDateString()}</small></div></div>))}</div>
            </div>}

            {tab === 'appeals' && <div className="pane" key="appeals">
              {feed.appeals.length === 0 && <p className="muted">No appeals.</p>}
              <div className="list">{feed.appeals.map((a: any) => (
                <div className="irow" key={a.id}><span className={'dot ' + (a.status === 'open' ? 'warn' : 'ok')} aria-hidden="true" />
                  <div><b>{a.account}</b><small>{a.message || 'No message'}</small></div>
                  {a.status === 'open' ? <button className="pill gold small" onClick={() => act(`/api/admin/appeals/${a.id}/clear`)}>Clear</button> : <span className="muted small">Cleared</span>}</div>))}</div>
            </div>}
          </>}
        </section>
      </div>
    </div>
  );
}
