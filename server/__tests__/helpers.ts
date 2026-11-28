import type { AddressInfo } from 'node:net';
import { loadConfig } from '../config';
import { openDb, resetAndSeed, get, all } from '../db';
import { createApp } from '../app';
import type { Verifier } from '../intent';
import { Agent } from '../../sim/client';

export async function startApp(opts: { verifier?: Verifier; cooling?: number; demo?: boolean } = {}) {
  const cfg = { ...loadConfig({ DEMO_MODE: String(opts.demo ?? true), COOLING_SECONDS: String(opts.cooling ?? 30) } as any) };
  const db = openDb(':memory:');
  let t = 1_800_000_000_000;
  const now = () => t;
  resetAndSeed(db, t);
  const server = createApp({ db, cfg, now, verifier: opts.verifier }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cfg.port = (server.address() as AddressInfo).port;
  return {
    db, cfg, base, now, advance: (ms: number) => { t += ms; }, close: () => server.close(),
    agent: (ip?: string) => new Agent(base, [], ip),
    events: (type: string) => all(db, 'SELECT * FROM events WHERE type=?', type).map((e) => ({ ...e, signals: JSON.parse(e.signals) })),
    user: (id: string) => get(db, 'SELECT * FROM users WHERE id=?', id)!,
  };
}

/** Logged-in Sara on a trusted device, with the fast_commit window already passed. */
export async function trustedSara(app: Awaited<ReturnType<typeof startApp>>) {
  const a = app.agent();
  await a.login('sara', 'demo1234');
  await a.enrollTrusted();
  app.advance(60_000);
  const list = await a.call('GET', '/api/beneficiaries');
  const by = (n: string) => list.json.beneficiaries.find((b: any) => b.name === n);
  return { a, ali: by('Ali'), hira: by('Hira'), list };
}
