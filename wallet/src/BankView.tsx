import { useEffect, useState } from 'react';

const rs = (n: number) => 'Rs. ' + Math.round(n).toLocaleString('en-US');
const t = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Demo-only: what the BANK sees. Not part of the wallet; it uses the admin feed, which a wallet user would never have. */
export default function BankView({ token = 'police-demo' }: { token?: string }) {
  const [f, setF] = useState<any>(null);
  useEffect(() => {
    let live = true;
    const load = async () => { try { const r = await fetch('/api/admin/feed', { headers: { 'X-Admin-Token': token } }); if (r.ok && live) setF(await r.json()); } catch { /* server down */ } };
    load(); const i = setInterval(load, 2000);
    return () => { live = false; clearInterval(i); };
  }, [token]);
  return (
    <aside className="bankview">
      <div className="bv-tag">Bank view · demo only</div>
      <p className="bv-note">What the bank sees. The wallet never shows any of this.</p>
      {!f ? <p className="bv-note">Waiting for the Police backend…</p> : <>
        <div className="bv-saved"><small>Rs. saved</small><b>{rs(f.saved)}</b></div>
        <h4>Accounts</h4>
        {f.users.map((u: any) => <div className="bv-row" key={u.id}><span>{u.name} · {u.bankId}</span><b className={u.locked ? 'bad' : ''}>{u.locked ? 'locked' : 'active'}</b></div>)}
        <h4>Shadow ledger</h4>
        {f.shadow.length === 0 ? <div className="bv-empty">Empty</div> : f.shadow.map((s: any) => <div className="bv-row" key={s.id}><span>{rs(s.amount)} → {s.payeeAccount}</span><small>{s.status}</small></div>)}
        <h4>Registry</h4>
        {f.indicators.length === 0 ? <div className="bv-empty">No indicators</div> : f.indicators.map((i: any, n: number) => <div className="bv-row" key={n}><span>{i.hmac.slice(0, 10)}… from {i.bankId}</span><b className={i.state === 'active' ? 'bad' : ''}>{i.state}</b></div>)}
        <h4>Latest alerts</h4>
        {f.alerts.slice(0, 6).map((a: any) => <div className="bv-alert" key={a.id}><small>{t(a.ts)}</small> {a.type.replace(/_/g, ' ')}{a.signals.length > 0 && <div>{a.signals.map((s: string) => <span className="bv-chip" key={s}>{s}</span>)}</div>}</div>)}
      </>}
    </aside>
  );
}
