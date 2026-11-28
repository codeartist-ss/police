// Usage: SIM_BASE_URL=http://localhost:3000 npx tsx sim/run.ts [A|A2|B1|B2|all]
import { runScenario } from './scenarios';

const base = process.env.SIM_BASE_URL ?? 'http://localhost:3000';
const admin = process.env.ADMIN_TOKEN ?? 'police-demo';
const which = (process.argv[2] ?? 'all').toUpperCase();
const list = which === 'ALL' ? ['A', 'A2', 'B1', 'B2'] : [which];
let failed = false;
for (const s of list) {
  const r = await runScenario(s, base, admin);
  console.log(`\n=== Scenario ${r.scenario}: ${r.title} ===`);
  r.steps.forEach((st) => console.log(`  ${st.status} ${st.method} ${st.path}  ${st.label}`));
  r.checks.forEach((c) => console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.label}`));
  if (!r.passed) failed = true;
}
process.exit(failed ? 1 : 0);
