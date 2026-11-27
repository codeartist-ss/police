import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

describe('PWA installability', () => {
  const m = JSON.parse(readFileSync('wallet/public/manifest.webmanifest', 'utf8'));
  it('manifest has what Chrome and Safari need', () => {
    expect(m).toMatchObject({ name: 'Starry Wallet', display: 'standalone' });
    expect(m.start_url).toBeTruthy();
    expect(m.icons.some((i: any) => i.sizes === '192x192')).toBe(true);
    expect(m.icons.some((i: any) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
  });
  it('every icon is a real PNG of the declared size', () => {
    for (const i of m.icons) {
      const f = 'wallet/public/' + i.src;
      expect(existsSync(f)).toBe(true);
      const b = readFileSync(f);
      expect(b.subarray(1, 4).toString()).toBe('PNG');
      expect(b.readUInt32BE(16)).toBe(Number(i.sizes.split('x')[0]));
    }
  });
  it('service worker never caches the API', () => {
    expect(readFileSync('wallet/public/sw.js', 'utf8')).toMatch(/startsWith\('\/api\/'\)\) return/);
  });
});
