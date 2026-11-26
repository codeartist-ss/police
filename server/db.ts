import Database from 'better-sqlite3';
import { hashPassword } from './crypto';

export type DB = Database.Database;
export type Row = any;
export const get = (db: DB, sql: string, ...p: unknown[]): Row | undefined => db.prepare(sql).get(...p) as Row | undefined;
export const all = (db: DB, sql: string, ...p: unknown[]): Row[] => db.prepare(sql).all(...p) as Row[];
export const run = (db: DB, sql: string, ...p: unknown[]) => db.prepare(sql).run(...p);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE, name TEXT, bankId TEXT, account TEXT UNIQUE,
  passwordHash TEXT, balance REAL, dailyLimit REAL, locked INTEGER DEFAULT 0, homeIp TEXT);
CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, userId TEXT, publicKeyJwk TEXT, state TEXT, trustedAfter INTEGER, createdAt INTEGER);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, userId TEXT, deviceId TEXT, class TEXT, signals TEXT DEFAULT '[]',
  authed INTEGER DEFAULT 0, ip TEXT, createdAt INTEGER, viewMode TEXT);
CREATE TABLE IF NOT EXISTS otps (id INTEGER PRIMARY KEY AUTOINCREMENT, codeHmac TEXT, sessionId TEXT, purpose TEXT, intentHash TEXT,
  expiresAt INTEGER, attempts INTEGER DEFAULT 0, used INTEGER DEFAULT 0, createdAt INTEGER);
CREATE INDEX IF NOT EXISTS otps_hmac ON otps(codeHmac);
CREATE TABLE IF NOT EXISTS intents (nonce TEXT PRIMARY KEY, hash TEXT, sessionId TEXT, used INTEGER DEFAULT 0, expiresAt INTEGER, record TEXT);
CREATE TABLE IF NOT EXISTS ledger_real (id TEXT PRIMARY KEY, userId TEXT, payee TEXT, payeeAccount TEXT, amount REAL, reference TEXT,
  status TEXT, sessionId TEXT, createdAt INTEGER);
CREATE TABLE IF NOT EXISTS ledger_shadow (id TEXT PRIMARY KEY, userId TEXT, sessionId TEXT, payee TEXT, payeeAccount TEXT, amount REAL,
  reference TEXT, createdAt INTEGER, status TEXT DEFAULT 'diverted');
CREATE TABLE IF NOT EXISTS beneficiaries (id TEXT PRIMARY KEY, userId TEXT, name TEXT, account TEXT, note TEXT, isDecoy INTEGER DEFAULT 0,
  sessionId TEXT, createdAt INTEGER);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, type TEXT, userId TEXT, sessionId TEXT, bankId TEXT,
  signals TEXT DEFAULT '[]', amount REAL DEFAULT 0, detail TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS indicators (hmac TEXT, type TEXT, confidence REAL, expiresAt INTEGER, bankId TEXT, signature TEXT,
  status TEXT, createdAt INTEGER, activeAfter INTEGER DEFAULT 0, PRIMARY KEY (hmac, bankId));
CREATE TABLE IF NOT EXISTS appeals (id INTEGER PRIMARY KEY AUTOINCREMENT, indicatorHmac TEXT, account TEXT, message TEXT, contact TEXT,
  status TEXT DEFAULT 'open', createdAt INTEGER);
CREATE TABLE IF NOT EXISTS hold_cases (id INTEGER PRIMARY KEY AUTOINCREMENT, userId TEXT, sessionId TEXT, message TEXT, status TEXT DEFAULT 'open', createdAt INTEGER);
CREATE TABLE IF NOT EXISTS sms (id INTEGER PRIMARY KEY AUTOINCREMENT, userId TEXT, sessionId TEXT, body TEXT, createdAt INTEGER);
`;

export function openDb(path = ':memory:'): DB {
  const db = new Database(path);
  db.exec(SCHEMA);
  return db;
}

export const DEMO_PASSWORD = 'demo1234';
export const MULE_ACCOUNT = 'ACC-9981-MULE';
const TABLES = ['users', 'devices', 'sessions', 'otps', 'intents', 'ledger_real', 'ledger_shadow', 'beneficiaries', 'events', 'indicators', 'appeals', 'hold_cases', 'sms'];

/** Wipe everything and insert synthetic demo data. */
export function resetAndSeed(db: DB, now = Date.now()) {
  db.transaction(() => {
    for (const t of TABLES) db.exec(`DELETE FROM ${t}`);
    const pw = hashPassword(DEMO_PASSWORD);
    const u = db.prepare('INSERT INTO users VALUES (?,?,?,?,?,?,?,?,0,?)');
    u.run('u_sara', 'sara', 'Sara', 'bankA', 'ACC-1001-SARA', pw, 250000, 100000, '10.0.0.5');
    u.run('u_bilal', 'bilal', 'Bilal', 'bankB', 'ACC-2001-BILAL', pw, 90000, 50000, '10.0.1.8');
    const b = db.prepare('INSERT INTO beneficiaries VALUES (?,?,?,?,?,?,NULL,?)');
    b.run('b_s_ali', 'u_sara', 'Ali', 'ACC-1002-ALI', 'Freelance client', 0, now);
    b.run('b_s_hira', 'u_sara', 'Hira', 'ACC-1003-HIRA', 'Friend', 0, now + 1);
    b.run('b_s_land', 'u_sara', 'Landlord', 'ACC-1004-LANDLORD', 'Monthly rent', 0, now + 2);
    b.run('b_s_decoy', 'u_sara', 'Priority Savings', 'ACC-0000-DECOY-A', 'Decoy', 1, now + 3);
    b.run('b_b_zain', 'u_bilal', 'Zain', 'ACC-2002-ZAIN', 'Cousin', 0, now);
    b.run('b_b_loan', 'u_bilal', 'Quick Loans Agent', MULE_ACCOUNT, 'Online loan agent', 0, now + 1);
    b.run('b_b_decoy', 'u_bilal', 'Priority Savings', 'ACC-0000-DECOY-B', 'Decoy', 1, now + 2);
    const l = db.prepare("INSERT INTO ledger_real VALUES (?,?,?,?,?,?,'completed',NULL,?)");
    const day = 86_400_000;
    l.run('TX-SEED01', 'u_sara', 'Landlord', 'ACC-1004-LANDLORD', 45000, 'October rent', now - 20 * day);
    l.run('TX-SEED02', 'u_sara', 'Ali', 'ACC-1002-ALI', 12000, 'Logo project', now - 9 * day);
    l.run('TX-SEED03', 'u_sara', 'Hira', 'ACC-1003-HIRA', 3500, 'Dinner split', now - 3 * day);
    l.run('TX-SEED04', 'u_bilal', 'Zain', 'ACC-2002-ZAIN', 8000, 'Shared gift', now - 5 * day);
  })();
}
