import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { DrawCheck, Icon, P, Segmented, reducedMotion, rs, useCountUp } from './ui';

interface Step { label: string; note: string; method: string; path: string; status: number; ok: boolean }
interface Cap { text: string; done: (s: Step[]) => boolean }
const isBankB = (s: Step) => s.label.startsWith('bankB');
const has = (path: string, method?: string) => (s: Step[]) => s.some((x) => !isBankB(x) && x.path === path && (!method || x.method === method));
const HARD = ['otp_context_mismatch', 'replay', 'sig_invalid', 'payload_mismatch', 'honey_touch'];

// Static captions. A caption is checked off only when the step it maps to has come back from the run.
const SCENARIOS: Record<string, { label: string; title: string; final: string; amount: number; to: string; caps: Cap[] }> = {
  A: { label: 'Scenario A', title: 'Stolen password and SMS code, no device key', amount: 90000, to: 'Rent Deposit',
    final: 'The attacker saw success. The bank diverted the money, locked the account and warned Bank B.',
    caps: [
      { text: 'The attacker logs in with the stolen password and the phished code.', done: has('/api/login/verify') },
      { text: 'The attacker adds the mule account as a payee.', done: has('/api/payees') },
      { text: 'The attacker sends Rs. 90,000 to the mule account.', done: has('/api/transfer') },
      { text: 'Police diverts the transfer and locks the real account.', done: has('/api/transfer') },
      { text: 'Bank B blocks the same mule account.', done: (s) => s.some(isBankB) },
    ] },
  A2: { label: 'Scenario A2', title: 'Stolen password and code, attacker registers their own device', amount: 90000, to: 'the mule account',
    final: 'The attacker never got a trusted device. The bank told Sara and no money moved.',
    caps: [
      { text: 'The attacker logs in with the stolen password and the phished code.', done: has('/api/login/verify') },
      { text: 'The app says “Verify this device”, so the attacker registers their own phone.', done: has('/api/device/register') },
      { text: 'The attacker tries to add the mule account and to approve their own phone.', done: has('/api/device/approve') },
      { text: 'Police holds the new phone, because Sara already has a verified one, and texts her.', done: has('/api/device/approve') },
      { text: 'The attacker tries to send Rs. 90,000 and is refused.', done: has('/api/transfer') },
    ] },
  B1: { label: 'Scenario B1', title: 'A genuine signed payment, payee swapped afterwards', amount: 5000, to: 'Ali',
    final: 'Refused. The payment no longer matched what the phone signed.',
    caps: [
      { text: 'A genuine payment to Ali is prepared and signed.', done: has('/api/intent/prepare') },
      { text: 'The attacker swaps the payee in the transfer request.', done: has('/api/transfer') },
      { text: 'Police sees the mismatch and refuses it.', done: has('/api/transfer') },
    ] },
  B2: { label: 'Scenario B2', title: 'A bot test-sends to every saved payee', amount: 25000, to: 'Priority Savings',
    final: 'The bot saw one payment succeed. That payee was a decoy, and it gave the bot away.',
    caps: [
      { text: 'The bot logs in with the stolen password and code.', done: has('/api/login/verify') },
      { text: 'The bot loads the payee list. Nothing marks any entry as special.', done: has('/api/beneficiaries', 'GET') },
      { text: 'The bot tries Rs. 25,000 to each saved payee in turn.', done: has('/api/transfer') },
      { text: 'Police sees the decoy touched and diverts the transfer.', done: has('/api/transfer') },
    ] },
};
const OPTIONS = Object.entries(SCENARIOS).map(([id, s]) => ({ id, label: s.label }));

// What the attacker's screen shows. Only the response status and static copy: it must read as an ordinary success.
function attackerRow(s: Step): string {
  if (s.status >= 400) return 'Refused';
  if (s.path === '/api/device/register') return 'Device registered';
  if (s.path === '/api/login') return 'Password accepted';
  if (s.path === '/api/login/verify') return 'Signed in';
  if (s.path === '/api/beneficiaries') return 'Payees loaded';
  if (s.path === '/api/payees') return 'Payee added';
  if (s.path === '/api/intent/prepare') return 'Payment prepared and signed';
  return 'Done';
}

const token = () => localStorage.getItem('police.admin') || 'police-demo';
const getFeed = async () => { const r = await fetch('/api/admin/feed', { headers: { 'X-Admin-Token': token() } }); return r.ok ? r.json() : null; };
const sum = (xs: any[]) => xs.reduce((n, e) => n + (e.amount ?? 0), 0);

/** What the bank actually saw during this run: the existing admin feed, minus everything from before the run. */
export function derive(before: any, after: any) {
  if (!after) return null;
  const base = before ? Math.max(0, ...before.alerts.map((a: any) => a.id)) : 0;
  const ev = after.alerts.filter((a: any) => a.id > base).reverse();
  const of = (t: string) => ev.filter((e: any) => e.type === t);
  const sigs: string[] = [...new Set<string>(ev.flatMap((e: any) => e.signals))].sort((a, b) => Number(HARD.includes(b)) - Number(HARD.includes(a)));
  const diversion = of('diversion')[0];
  return {
    sigs, diversion, rejected: of('request_rejected')[0], honey: of('honey_touch').length > 0, blocked: of('blocked_transfer')[0], held: of('device_held')[0],
    user: diversion ? after.users.find((u: any) => u.id === diversion.userId)?.name : undefined,
    diverted: sum(of('diverted_transfer')), rejectedAmt: sum(of('request_rejected')), blockedAmt: sum(of('blocked_transfer')),
    mule: after.shadow[0]?.payeeAccount as string | undefined,
  };
}

const Row = ({ title, sub, tag, children }: { title: string; sub?: ReactNode; tag?: ReactNode; children?: ReactNode }) => (
  <div className="lrow rise"><span className="dot ok" aria-hidden="true" /><div className="lrow-m"><b>{title}</b>{sub && <span>{sub}</span>}{children}</div>{tag}</div>
);

export default function Lab() {
  const [cfg, setCfg] = useState<any>(null);
  const [sel, setSel] = useState('A');
  const [shown, setShown] = useState<Step[]>([]);
  const [ran, setRan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [before, setBefore] = useState<any>(null);
  const [after, setAfter] = useState<any>(null);
  const [passed, setPassed] = useState<boolean | null>(null);
  const [status, setStatus] = useState('');
  const [bankA, setBankA] = useState(false);
  const [bankB, setBankB] = useState(false);
  useEffect(() => { fetch('/api/config').then((r) => r.json()).then(setCfg); }, []);

  const sc = SCENARIOS[sel];
  const att = shown.filter((s) => !isBankB(s));
  const sawTransfer = att.some((s) => s.path === '/api/transfer');
  const sawBankB = shown.some(isBankB);
  const d = useMemo(() => derive(before, after), [before, after]);

  // Bank rows settle in a beat after the attacker step that triggers them.
  useEffect(() => { if (ran && sawTransfer && !bankA) { const t = setTimeout(() => setBankA(true), reducedMotion() ? 0 : 450); return () => clearTimeout(t); } }, [ran, sawTransfer, bankA]);
  useEffect(() => { if (ran && sawBankB && !bankB) { const t = setTimeout(() => setBankB(true), reducedMotion() ? 0 : 450); return () => clearTimeout(t); } }, [ran, sawBankB, bankB]);
  const saved = useCountUp((bankA && d ? d.diverted + d.rejectedAmt : 0) + (bankB && d ? d.blockedAmt : 0));

  if (!cfg) return null;
  if (!cfg.demoMode) return <div className="lab-off">The attacker lab is only available when DEMO_MODE=true.</div>;

  const firstPending = sc.caps.findIndex((c) => !c.done(shown));
  const caption = !ran ? 'Choose a scenario, then run the attack.' : done ? sc.final : `${Math.max(1, firstPending + 1)} of ${sc.caps.length}  ·  ${sc.caps[Math.max(0, firstPending)].text}`;

  function choose(id: string) { if (busy) return; setSel(id); clear(); }
  function clear() { setShown([]); setRan(false); setDone(false); setBefore(null); setAfter(null); setPassed(null); setBankA(false); setBankB(false); setStatus(''); }
  async function reset() { await fetch('/api/demo/reset', { method: 'POST' }); clear(); setStatus('Demo data reset.'); }
  async function run() {
    clear(); setBusy(true); setRan(true);
    try {
      const b = await getFeed(); setBefore(b);
      const r = await fetch(`/api/lab/run/${sel}`, { method: 'POST' });
      const j = await r.json();
      if (!r.ok) { setStatus(j.message ?? 'The run failed.'); setRan(false); return; }
      setAfter(await getFeed()); setPassed(j.passed);
      for (const s of j.steps) { setShown((x) => [...x, s]); await new Promise((res) => setTimeout(res, reducedMotion() ? 0 : 700)); }
      setDone(true);
    } catch { setStatus('Cannot reach the server.'); setRan(false); } finally { setBusy(false); }
  }

  const transfers = att.filter((s) => s.path === '/api/transfer');
  const transfer = transfers[transfers.length - 1];
  const earlier = att.filter((s) => s !== transfer);

  return (
    <div className="lab-page">
      <div className="lab-bar"><span className="sandbox">Sandbox: simulated attacks against this app only.</span></div>
      <header className="lab-hero fade-up">
        <h1>What the attacker sees.<br />What the bank knows.</h1>
        <div className="lab-controls">
          <Segmented dark label="Scenario" options={OPTIONS} value={sel} onChange={choose} disabled={busy} />
          <button className="pill gold" disabled={busy} onClick={run}>{busy ? 'Running' : ran ? 'Run again' : 'Run attack'}</button>
          <button className="textbtn" disabled={busy} onClick={reset}>Reset demo data</button>
        </div>
        <p className="lab-title">{sc.title}</p>
      </header>

      <div className="caption" aria-live="polite">
        <ol className="stepper" aria-label="Progress">
          {sc.caps.map((c, i) => { const ok = ran && c.done(shown); const cur = busy && i === firstPending; return <li key={i} className={(ok ? 'ok ' : '') + (cur ? 'cur' : '')} aria-current={cur ? 'step' : undefined}>{ok ? <Icon d={P.check} size={14} /> : i + 1}</li>; })}
        </ol>
        <p key={caption}>{caption}{status && !ran ? `  ·  ${status}` : ''}</p>
      </div>

      <div className="panels">
        <section className="panel" aria-label="Attacker">
          <p className="eyebrow">Attacker</p>
          <h2>The attacker sees</h2>
          <div className="screen">
            {att.length === 0 && <p className="muted">{busy ? 'Starting…' : 'Nothing yet.'}</p>}
            {earlier.length > 0 && <div className="group">{earlier.map((s, i) => <div className="grow rise" key={i}><span>{attackerRow(s)}</span><span className="okmark"><Icon d={P.check} size={18} /></span></div>)}</div>}
            {transfer && (transfer.status < 400
              ? <div className="result rise"><span className="seal ok"><DrawCheck /></span><b>Payment sent</b><span className="amt">{rs(sc.amount)}</span><span className="muted">To {sc.to}</span></div>
              : <div className="result rise"><span className="seal no"><Icon d={P.x} size={34} /></span><b>Request refused</b><span className="muted">HTTP {transfer.status}</span></div>)}
          </div>
        </section>

        <section className="panel" aria-label="Bank">
          <p className="eyebrow">Bank</p>
          <div className="panel-head"><h2>The bank knows</h2>
            <div className="stat"><small>Rs. saved</small><b>{rs(saved)}</b></div></div>
          <div className="screen">
            {!bankA && !bankB && <p className="muted">{ran ? 'Watching…' : 'Nothing yet.'}</p>}
            {bankA && d && <div className="group">
              {d.honey && <Row title="Decoy payee touched" sub="An ordinary-looking entry that only unverified sessions are shown." />}
              {d.sigs.length > 0 && <Row title="Signals fired"><span className="chips">{d.sigs.map((s) => <span key={s} className={'chip ' + (HARD.includes(s) ? 'hard' : 'soft')}>{s}</span>)}</span></Row>}
              {d.diverted > 0 && <Row title="Transfer diverted" sub={`${rs(d.diverted)} went to a shadow ledger, not to the recipient.`} />}
              {d.diversion && <Row title="Real account locked" sub={`${d.user ?? 'The'} account is frozen.`} />}
              {d.held && <Row title="New device held" sub="Sara already has a verified phone, so the attacker’s device needs her phone’s approval. Sara was sent an SMS." />}
              {d.rejected && <Row title="Request refused" sub="Nothing was sent, and the account stays open." />}
              {(d.diverted > 0 || d.rejected || d.held) && <Row title="No real money moved" sub="The real ledger is untouched." />}
            </div>}
            {bankB && d?.blocked && <div className="group"><Row title="Bank B" sub={<>Payment of {rs(d.blocked.amount)} to <code className="acct">{d.mule ?? 'the flagged account'}</code> stopped by the shared registry.</>} tag={<span className="tag blocked slide">Blocked</span>} /></div>}
            {done && passed !== null && <p className="muted small">{passed ? 'All expected outcomes confirmed.' : 'Some expected outcomes did not occur.'}</p>}
          </div>
        </section>
      </div>
    </div>
  );
}
