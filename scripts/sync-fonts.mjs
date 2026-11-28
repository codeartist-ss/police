// Copies the self-hosted Inter Variable (Latin subset) from the npm package to a stable public path,
// so it can be preloaded and precached by name. No network or CDN is involved at runtime.
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';

const pkg = 'node_modules/@fontsource-variable/inter';
const files = ['files/inter-latin-wght-normal.woff2', 'LICENSE'];
if (!existsSync(`${pkg}/${files[0]}`)) { console.error('Missing @fontsource-variable/inter. Run: npm install'); process.exit(1); }
for (const dir of ['wallet/public/fonts', 'web/public/fonts']) {
  mkdirSync(dir, { recursive: true });
  copyFileSync(`${pkg}/${files[0]}`, `${dir}/inter-latin-wght-normal.woff2`);
  copyFileSync(`${pkg}/${files[1]}`, `${dir}/inter-OFL-LICENSE.txt`);
}
