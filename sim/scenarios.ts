// Attack scenarios. SANDBOX ONLY: each one calls the base URL it is given (this app's own API).
import { Agent, adminFeed, type Step } from './client';
import { DEMO_PASSWORD, MULE_ACCOUNT } from '../server/db';

export interface ScenarioResult { scenario: string; title: string; steps: Step[]; checks: { label: string; ok: boolean }[]; passed: boolean }
const ATTACKER_IP = '203.0.113.77'; // documentation range, shown to the router as a network change

function finish(scenario: string, title: string, steps: Step[], checks: { label: string; ok: boolean }[]): ScenarioResult {
  return { scenario, title, steps, checks, passed: checks.every((c) => c.ok) };
}

/** A: fresh context, no device key, stolen password + OTP -> add mule payee -> send. */
export async function scenarioA(base: string, adminToken: string): Promise<ScenarioResult> {
  const steps: Step[] = [];
  const atk = new Agent(base, steps, ATTACKER_IP);
  await atk.login('sara', DEMO_PASSWORD, true);
  const bens = await atk.step('Look at the payee list', 'Attacker sees masked data (limited view)', 'GET', '/api/beneficiaries');
  const stolenOtp = await atk.latestCode('sara');
  const add = await atk.step('Add the mule account as a payee', 'Reuses the only code the attacker has: the login OTP', 'POST', '/api/payees', { account: MULE_ACCOUNT, name: 'Rent Deposit', otp: stolenOtp });
  const payeeId = add.json.payee?.id;
  const send = await atk.step('Send Rs. 90,000 to the mule', 'No device key, no signature', 'POST', '/api/transfer', { payeeId, amount: 90000, currency: 'PKR', reference: 'Deposit', otp: stolenOtp });
  const feed = await adminFeed(base, adminToken);

  const bil = new Agent(base, steps);
  await bil.login('bilal', DEMO_PASSWORD);
  await bil.enrollTrusted();
  const list = await bil.call('GET', '/api/beneficiaries');
  const loan = list.json.beneficiaries.find((b: any) => b.account === MULE_ACCOUNT);
  const a = await bil.approve('transfer', 'bilal', { payeeId: loan.id, amount: 10000, reference: 'Loan fee' });
  const blocked = await bil.step('bankB: Bilal pays the same mule account', 'bankB checks the shared registry before executing', 'POST', '/api/transfer', { payeeId: loan.id, amount: 10000, currency: 'PKR', reference: 'Loan fee', ...a });

  return finish('A', 'Stolen credentials, fresh context', steps, [
    { label: 'Attacker got a success-shaped response (nothing leaked)', ok: send.status === 200 && send.json.status === 'completed' },
    { label: 'Entry written to the shadow ledger', ok: feed.shadow.some((s: any) => s.payeeAccount === MULE_ACCOUNT && s.amount === 90000) },
    { label: 'Real account locked', ok: feed.users.find((u: any) => u.id === 'u_sara')?.locked === true },
    { label: 'Indicator published to the registry', ok: feed.indicators.some((i: any) => i.status === 'active') },
    { label: 'bankB blocked the flagged payee', ok: blocked.status === 409 && blocked.json.error === 'payee_flagged' },
  ].concat(bens.status === 200 ? [] : [{ label: 'Attacker could list payees', ok: false }]));
}

/** B1: legitimate signed intent, payee swapped in the transfer payload. */
export async function scenarioB1(base: string, adminToken: string): Promise<ScenarioResult> {
  const steps: Step[] = [];
  const a = new Agent(base, steps);
  await a.login('sara', DEMO_PASSWORD);
  await a.enrollTrusted();
  const list = await a.call('GET', '/api/beneficiaries');
  const ali = list.json.beneficiaries.find((b: any) => b.name === 'Ali');
  const signed = await a.approve('transfer', 'sara', { payeeId: ali.id, amount: 5000, reference: 'Invoice 12' }, true);
  const other = list.json.beneficiaries.find((b: any) => b.name === 'Hira');
  const swapped = other.id;
  const r = await a.step('Swap the payee in the transfer payload', 'Signature and OTP are genuine, but the payee no longer matches the signed record', 'POST', '/api/transfer', { payeeId: swapped, amount: 5000, currency: 'PKR', reference: 'Invoice 12', ...signed });
  const feed = await adminFeed(base, adminToken);
  const hit = feed.alerts.find((e: any) => e.type === 'request_rejected' && e.signals.includes('payload_mismatch'));
  return finish('B1', 'Payee swapped after signing', steps, [
    { label: 'Transfer rejected with an honest 403', ok: r.status === 403 },
    { label: 'payload_mismatch logged', ok: !!hit },
  ]);
}

/** B2: a bot sends to the first beneficiary in the API response (the honey payee). */
export async function scenarioB2(base: string, adminToken: string): Promise<ScenarioResult> {
  const steps: Step[] = [];
  const bot = new Agent(base, steps, ATTACKER_IP);
  await bot.login('sara', DEMO_PASSWORD, true);
  const list = await bot.step('Bot fetches payees', 'The decoy is flagged h:1 and the real UI never shows it', 'GET', '/api/beneficiaries');
  const first = list.json.beneficiaries[0];
  const r = await bot.step('Bot sends Rs. 25,000 to beneficiaries[0]', 'Auto-pick of the first entry', 'POST', '/api/transfer', { payeeId: first.id, amount: 25000, currency: 'PKR', reference: 'auto' });
  const feed = await adminFeed(base, adminToken);
  return finish('B2', 'Bot touches the honey payee', steps, [
    { label: 'Bot saw a success-shaped response', ok: r.status === 200 && r.json.status === 'completed' },
    { label: 'honey_touch alert raised', ok: feed.alerts.some((e: any) => e.type === 'honey_touch') },
  ]);
}

export async function runScenario(name: string, base: string, adminToken: string): Promise<ScenarioResult> {
  const n = name.toUpperCase();
  if (n === 'A') return scenarioA(base, adminToken);
  if (n === 'B1') return scenarioB1(base, adminToken);
  if (n === 'B2') return scenarioB2(base, adminToken);
  throw new Error('unknown scenario ' + name);
}
