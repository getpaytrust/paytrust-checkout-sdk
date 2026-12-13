// Gera dist/:
//   paytrust.js        (script com global PayTrust, para <script src>)
//   paytrust.esm.js    (para bundlers: import PayTrust from '@paytrust/checkout-sdk')
//
// Variáveis: PAYTRUST_API_URL (padrão http://localhost:5035).
import { build } from 'esbuild';
import { readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const apiUrl = (process.env.PAYTRUST_API_URL || 'http://localhost:5035').replace(/\/$/, '');
const dev = process.argv.includes('--dev');

const dist = join(root, 'dist');
await rm(dist, { recursive: true, force: true });

const common = {
  bundle: true,
  target: ['es2020'],
  define: { __PAYTRUST_API_URL__: JSON.stringify(apiUrl), __PAYTRUST_VERSION__: JSON.stringify(pkg.version) },
  legalComments: 'none',
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  entryPoints: [join(root, 'src/index.js')],
};
await build({
  ...common,
  outfile: join(dist, 'paytrust.js'),
  format: 'iife',
  globalName: 'PayTrustSDK',
  footer: { js: 'window.PayTrust=Object.assign(PayTrustSDK.PayTrust,PayTrustSDK);' },
});
await build({ ...common, outfile: join(dist, 'paytrust.esm.js'), format: 'esm' });
console.log(`dist/ pronto · API ${apiUrl}`);
