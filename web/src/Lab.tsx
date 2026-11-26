import { useEffect, useState } from 'react';
import Console from './Console';

const SCENARIOS = [
  { id: 'A', label: 'Scenario A: stolen password + OTP, no device key' },
  { id: 'B1', label: 'Scenario B1: payee swapped after signing' },
  { id: 'B2', label: 'Scenario B2: bot sends to the first beneficiary' },
];

export default function Lab() {
  const [cfg, setCfg] = useState<any>(null);
  const [shown, setShown] = useState<any[]>([]);
  const [checks, setChecks] = useState<any[]>([]);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { fetch('/api/config').then((r) => r.json()).then(setCfg); }, []);
  if (!cfg) return null;
  if (!cfg.demoMode) return <div style={{ padding: 24 }}>The attacker lab is only available when DEMO_MODE=true.</div>;

  async function run(id: string) {
    setBusy(true); setShown([]); setChecks([]); setTitle('Running…');
    const r = await fetch(`/api/lab/run/${id}`, { method: 'POST' });
    const j = await r.json();
    if (!r.ok) { setTitle(j.message ?? 'Failed'); setBusy(false); return; }
    setTitle(`Scenario ${j.scenario}: ${j.title}`);
    for (const s of j.steps) { setShown((x) => [...x, s]); await new Promise((res) => setTimeout(res, 650)); }
    setChecks(j.checks); setBusy(false);
  }
  async function reset() { await fetch('/api/demo/reset', { method: 'POST' }); setShown([]); setChecks([]); setTitle('Demo data reset.'); }

  return (
    <div className="lab">
      <div className="atk">
        <h1>Attacker view</h1>
        <div style={{ color: '#8aa0c4', marginBottom: 12 }}>Sandbox only. Every request goes to this app’s own API.</div>
        <div style={{ display: 'grid', gap: 8 }}>
          {SCENARIOS.map((s) => <button key={s.id} className="btn" disabled={busy} onClick={() => run(s.id)}>{s.label}</button>)}
          <button className="btn" disabled={busy} onClick={reset}>Reset demo data</button>
        </div>
        <div style={{ margin: '16px 0 4px', color: '#fff' }}>{title}</div>
        {shown.map((s, i) => (
          <div key={i} className={'step' + (s.ok ? '' : ' bad')}>
            <div>{s.label}</div>
            <div className="st">{s.method} {s.path} → {s.status}</div>
            <div className="st">{s.note}</div>
          </div>))}
        {checks.length > 0 && <div style={{ marginTop: 12, borderTop: '1px solid #34436a', paddingTop: 10 }}>
          {checks.map((c, i) => <div key={i} className={'check ' + (c.ok ? 'pass' : 'fail')}>{c.ok ? '✓' : '✗'} {c.label}</div>)}
        </div>}
      </div>
      <div className="right"><Console embedded defaultToken="police-demo" /></div>
    </div>
  );
}
