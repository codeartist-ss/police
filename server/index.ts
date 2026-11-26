import { loadConfig } from './config';
import { openDb, resetAndSeed } from './db';
import { createApp } from './app';

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
resetAndSeed(db);
createApp({ db, cfg }).listen(cfg.port, () => {
  console.log(`[police] listening on :${cfg.port}  demo=${cfg.demoMode}  cooling=${cfg.coolingSeconds}s`);
  if (cfg.demoMode) console.log(`[police] lab: /lab   console: /console (admin token: ${cfg.adminToken})`);
});
