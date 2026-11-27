import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The wallet talks to the REAL Police backend. The dev proxy forwards /api to it, so no CORS change is needed.
const api = process.env.WALLET_API ?? 'http://localhost:3000';
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/wallet/' : '/', // deployed under /wallet/ on the backend; dev server stays at /
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 5174, strictPort: true, proxy: { '/api': api } },
}));
