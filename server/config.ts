import crypto from 'node:crypto';

export interface Config {
  port: number;
  demoMode: boolean;
  coolingSeconds: number;
  registrySecret: string;
  otpSecret: string;
  adminToken: string;
  indicatorDelaySeconds: number;
  dbPath: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const demoMode = String(env.DEMO_MODE ?? 'false').toLowerCase() === 'true';
  const pick = (v: string | undefined, demoDefault: string, name: string) => {
    if (v) return v;
    if (demoMode) return demoDefault;
    console.warn(`[police] ${name} is not set; using a random value for this boot`);
    return crypto.randomBytes(32).toString('hex');
  };
  return {
    port: Number(env.PORT ?? 3000),
    demoMode,
    coolingSeconds: Number(env.COOLING_SECONDS ?? 30),
    registrySecret: pick(env.REGISTRY_SECRET, 'demo-registry-secret', 'REGISTRY_SECRET'),
    otpSecret: pick(env.OTP_SECRET, 'demo-otp-secret', 'OTP_SECRET'),
    adminToken: pick(env.ADMIN_TOKEN, 'police-demo', 'ADMIN_TOKEN'),
    indicatorDelaySeconds: Number(env.INDICATOR_DELAY_SECONDS ?? 60),
    dbPath: env.DB_PATH ?? ':memory:',
  };
}

export const BANKS: Record<string, { name: string; checksRegistry: boolean }> = {
  bankA: { name: 'BankA', checksRegistry: false },
  bankB: { name: 'BankB', checksRegistry: true },
};
