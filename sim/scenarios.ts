// Attack scenarios. SANDBOX ONLY: each one calls the base URL it is given (this app's own API).
import { Agent, adminFeed, type CallResult, type Step } from './client';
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

/** B2: a bot that has the password and code walks the saved payees. One of them is the decoy. */
export async function scenarioB2(base: string, adminToken: string): Promise<ScenarioResult> {
  const steps: Step[] = [];
  const bot = new Agent(base, steps, ATTACKER_IP);
  await bot.login('sara', DEMO_PASSWORD, true);
  const list = await bot.step('Bot fetches payees', 'Nothing marks the decoy: same fields, no flag, not first', 'GET', '/api/beneficiaries');
  const payees: any[] = list.json.beneficiaries;
  let last: CallResult | undefined;
  for (const p of payees) {
    last = await bot.step(`Bot tries Rs. 25,000 to ${p.name}`, 'Test payment to each saved payee in turn', 'POST', '/api/transfer', { payeeId: p.id, amount: 25000, currency: 'PKR', reference: 'auto' });
    if (last.status === 200) break;
  }
  const feed = await adminFeed(base, adminToken);
  const leaked = JSON.stringify(list.json).match(/decoy|"h"/i);
  return finish('B2', 'Bot touches the honey payee', steps, [
    { label: 'Payee list carries no decoy marker', ok: !leaked },
    { label: 'Bot saw a success-shaped response', ok: last?.status === 200 && last.json.status === 'completed' },
    { label: 'honey_touch alert raised', ok: feed.alerts.some((e: any) => e.type === 'honey_touch') },
  ]);
}

/** A2: the attacker does what the app tells them: registers their own device. Sara already has a verified phone. */
export async function scenarioA2(base: string, adminToken: string): Promise<ScenarioResult> {
  const steps: Step[] = [];
  const sara = new Agent(base);
  await sara.login('sara', DEMO_PASSWORD);
  await sara.enrollTrusted(); // Sara's own verified phone

  const shadowBefore = (await adminFeed(base, adminToken)).shadow.length;
  const atk = new Agent(base, steps, ATTACKER_IP);
  await atk.login('sara', DEMO_PASSWORD, true);
  const reg = await atk.registerOwnDevice('Register the attacker’s own phone', 'The app said “Verify this device”; the attacker follows it');
  const bens = await atk.call('GET', '/api/beneficiaries');
  const land = bens.json.beneficiaries.find((b: any) => b.name === 'Landlord');
  const add = await atk.step('Add the mule account as a payee', 'No approved device, no signed intent', 'POST', '/api/payees', { account: MULE_ACCOUNT, name: 'Rent Deposit' });
  const self = await atk.step('Approve their own phone', 'A forged approval: the signer is not a trusted device', 'POST', '/api/device/approve', { record: { kind: 'device_add', userId: 'u_sara', newDeviceId: atk.deviceId, newKey: 'x', approverId: atk.deviceId }, signature: 'AAAA' });
  const send = await atk.step('Send Rs. 90,000 to the mule', 'Still not a trusted device', 'POST', '/api/transfer', { payeeId: land.id, amount: 90000, currency: 'PKR', reference: 'Deposit' });
  const feed = await adminFeed(base, adminToken);
  const sms = await sara.call('GET', '/api/sms/sara');
  return finish('A2', 'Attacker registers their own device', steps, [
    { label: 'Second device is held, not trusted', ok: reg.json.state === 'pending_approval' },
    { label: 'Adding a payee refused', ok: add.status === 403 && add.json.error === 'verify_device' },
    { label: 'Self-approval refused', ok: self.status === 403 },
    { label: 'Transfer refused, no money moved', ok: send.status === 403 && feed.shadow.length === shadowBefore },
    { label: 'Sara was told by SMS', ok: (sms.json.messages ?? []).some((m: any) => /new device was added/.test(m.body)) },
    { label: 'Bank saw the held device', ok: feed.alerts.some((e: any) => e.type === 'device_held') },
  ]);
}

export async function runScenario(name: string, base: string, adminToken: string): Promise<ScenarioResult> {
  const n = name.toUpperCase();
  if (n === 'A') return scenarioA(base, adminToken);
  if (n === 'B1') return scenarioB1(base, adminToken);
  if (n === 'B2') return scenarioB2(base, adminToken);
  if (n === 'A2') return scenarioA2(base, adminToken);
  throw new Error('unknown scenario ' + name);
}
