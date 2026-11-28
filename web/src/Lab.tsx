import { useEffect, useState } from 'react';
import Console from './Console';

interface Step { label: string; note: string; method: string; path: string; status: number; ok: boolean }
interface Cap { who: 'attacker' | 'bank'; text: string; done: (s: Step[]) => boolean }
const isBankB = (s: Step) => s.label.startsWith('bankB');
const has = (path: string, method?: string) => (s: Step[]) => s.some((x) => !isBankB(x) && x.path === path && (!method || x.method === method));

// Static captions. A caption is marked done only when a step it maps to has actually come back from the run.
const SCENARIOS: Record<string, { pick: string; title: string; caps: Cap[] }> = {
  A: { pick: 'A · Stolen password and code', title: 'Scenario A: the attacker has the password and the SMS code, but not the phone',
    caps: [
      { who: 'attacker', text: 'Logs in with the stolen password and the phished SMS code', done: has('/api/login/verify') },
      { who: 'attacker', text: 'Adds the mule account as a payee', done: has('/api/payees') },
      { who: 'attacker', text: 'Sends Rs. 90,000 to the mule account', done: has('/api/transfer') },
      { who: 'bank', text: 'Police diverts it: shadow ledger entry, real account locked, no real money moves', done: has('/api/transfer') },
      { who: 'bank', text: 'Bank B blocks the same mule account using the shared registry', done: (s) => s.some(isBankB) },
    ] },
  B1: { pick: 'B1 · Payee swapped', title: 'Scenario B1: a genuine signed payment, with the payee swapped afterwards',
    caps: [
      { who: 'attacker', text: 'A legitimate payment to Ali is prepared and signed', done: has('/api/intent/prepare') },
      { who: 'attacker', text: 'The attacker swaps the payee in the transfer request', done: has('/api/transfer') },
      { who: 'bank', text: 'Police sees the request no longer matches what was signed and refuses it', done: has('/api/transfer') },
    ] },
  B2: { pick: 'B2 · Bot hits the honey payee', title: 'Scenario B2: a bot sends to the first payee in the API response',
    caps: [
      { who: 'attacker', text: 'A bot logs in with the stolen password and code', done: has('/api/login/verify') },
      { who: 'attacker', text: 'It loads the payee list and picks the first entry', done: has('/api/beneficiaries', 'GET') },
      { who: 'attacker', text: 'It sends Rs. 25,000 to that entry', done: has('/api/transfer') },
      { who: 'bank', text: 'The first entry was a hidden decoy: the bot is diverted and a honey alert is raised', done: has('/api/transfer') },
    ] },
};

// What the attacker's screen would show for a response. Success-shaped answers look like ordinary success.
function attackerView(s: Step): { text: string; refused: boolean } {
  if (s.status >= 400) return { text: `Request refused (HTTP ${s.status})`, refused: true };
  if (s.path === '/api/login') return { text: 'Password accepted', refused: false };
  if (s.path === '/api/login/verify') return { text: 'Signed in', refused: false };
  if (s.path === '/api/beneficiaries') return { text: 'Payee list loaded', refused: false };
  if (s.path === '/api/payees') return { text: 'Payee added ✓', refused: false };
  if (s.path === '/api/transfer') return { text: 'Payment sent ✓', refused: false };
  if (s.path === '/api/intent/prepare') return { text: 'Payment prepared and signed', refused: false };
  return { text: 'OK', refused: false };
}

export default function Lab() {
  const [cfg, setCfg] = useState<any>(null);
  const [sel, setSel] = useState('A');
  const [shown, setShown] = useState<Step[]>([]);
  const [checks, setChecks] = useState<any[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [ran, setRan] = useState(false);
  useEffect(() => { fetch('/api/config').then((r) => r.json()).then(setCfg); }, []);
  if (!cfg) return null;
  if (!cfg.demoMode) return <div style={{ padding: 24 }}>The attacker lab is only available when DEMO_MODE=true.</div>;

  async function run() {
    setBusy(true); setShown([]); setChecks([]); setRan(true); setStatus('Running the attack…');
    try {
      const r = await fetch(`/api/lab/run/${sel}`, { method: 'POST' });
      const j = await r.json();
      if (!r.ok) { setStatus(j.message ?? 'The run failed.'); setRan(false); return; }
      for (const s of j.steps) { setShown((x) => [...x, s]); await new Promise((res) => setTimeout(res, 650)); }
      setChecks(j.checks); setStatus('Run complete.');
    } catch { setStatus('Cannot reach the server.'); setRan(false); } finally { setBusy(false); }
  }
  async function reset() { await fetch('/api/demo/reset', { method: 'POST' }); setShown([]); setChecks([]); setRan(false); setStatus('Demo data reset.'); }
  const choose = (id: string) => { if (!busy) { setSel(id); setShown([]); setChecks([]); setRan(false); setStatus(''); } };

  const sc = SCENARIOS[sel];
  const firstPending = sc.caps.findIndex((c) => !c.done(shown));
  const attackerSteps = shown.filter((s) => !isBankB(s));
  const bankSteps = shown.filter(isBankB);

  const outcome = (checks.length > 0 || bankSteps.length > 0) && (
    <div className="outcome" aria-live="polite">
      <h3>Protected outcome</h3>
      {checks.map((c, i) => <div key={i} className={'check' + (c.ok ? '' : ' fail')}><span className="i">{c.ok ? '✓' : '✗'}</span>{c.label}</div>)}
      {bankSteps.map((s, i) => <div className="bstep" key={i}><b>{s.label}</b> → HTTP {s.status}{s.status === 409 ? ': blocked by the shared registry' : ''}<div><small>{s.note}</small></div></div>)}
    </div>
  );

  return (
    <div className="lab-wrap">
      <div className="lab-top">
        <h1><svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#2d2f7a" /><path d="M16 5l3.2 7.3 7.9.7-6 5.3 1.8 7.8L16 21.6l-6.9 4.1 1.8-7.8-6-5.3 7.9-.7z" fill="#f5b942" /></svg>Police Lab</h1>
        <span className="sandbox">Sandbox: simulated attacks against this app only</span>
      </div>
      <section className="story" aria-label="Scenario">
        <div className="picker">
          {Object.entries(SCENARIOS).map(([id, s]) => <button key={id} className={'pick' + (id === sel ? ' on' : '')} aria-pressed={id === sel} disabled={busy} onClick={() => choose(id)}>{s.pick}</button>)}
          <button className="runbtn" disabled={busy} onClick={run}>{busy ? 'Running…' : ran ? 'Run again' : 'Run attack'}</button>
          <button className="ghostbtn" disabled={busy} onClick={reset}>Reset demo data</button>
          <span role="status" style={{ fontSize: 13, color: 'var(--gray-600)' }}>{status}</span>
        </div>
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>{sc.title}</h2>
        <ol className="caps">
          {sc.caps.map((c, i) => {
            const done = ran && c.done(shown);
            const current = busy && i === firstPending;
            return <li key={i} className={'cap' + (done ? ' done' : '') + (current ? ' current' : '') + (c.who === 'attacker' ? ' attacker-step' : '')} aria-current={current ? 'step' : undefined}>
              <span className="n">{done ? '✓' : i + 1}</span><span className={'who ' + c.who}>{c.who === 'attacker' ? 'Attacker' : 'Bank'}</span><span>{c.text}</span></li>;
          })}
        </ol>
      </section>
      <div className="lab">
        <section className="atk" aria-label="Attacker view">
          <h2>⚠ Attacker view</h2>
          <p className="sub">Exactly what the attacker’s screen shows.</p>
          <div className="aview">
            {attackerSteps.length === 0 && <div className="a-empty">{busy ? 'Starting…' : 'Pick a scenario and press “Run attack”.'}</div>}
            {attackerSteps.map((s, i) => { const v = attackerView(s); return (
              <div key={i} className={'astep' + (v.refused ? ' refused' : '')}>
                <div className="a-h">{s.label}</div>
                <div className={'a-t' + (v.refused ? '' : ' ok')}>{v.text}</div>
                <code>{s.method} {s.path} → {s.status}</code>
              </div>); })}
          </div>
        </section>
        <section className="right bankside" aria-label="Bank view">
          <div className="bank-h"><h2>Bank view · Police Console</h2><small>What the bank sees, live</small></div>
          <Console embedded defaultToken="police-demo" top={outcome || undefined} />
        </section>
      </div>
    </div>
  );
}
