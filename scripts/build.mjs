// Gera dist/:
//   paytrust.js        (script com global PayTrust, para <script src>)
//   paytrust.esm.js    (para bundlers: import PayTrust from '@paytrust/checkout-sdk')
//   frame/v1/          (o iframe de cartão, publicado no domínio da PayTrust)
//
// Variáveis:
//   PAYTRUST_API_URL     URL da API (padrão http://localhost:5035)
//   PAYTRUST_FRAME_URL   URL pública do index.html do frame (padrão http://localhost:4400/frame/v1/index.html)
//   --dev                aceita endereços simulados dos gateways (PAYTRUST_GATEWAY_ENDPOINTS em JSON).
//                        Nunca publique um build --dev.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const dev = process.argv.includes('--dev');
const apiUrl = (process.env.PAYTRUST_API_URL || 'http://localhost:5035').replace(/\/$/, '');
const frameUrl = process.env.PAYTRUST_FRAME_URL || 'http://localhost:4400/frame/v1/index.html';
const devEndpoints = dev
  ? JSON.parse(process.env.PAYTRUST_GATEWAY_ENDPOINTS || JSON.stringify({
      pagarme: 'http://localhost:4010/pagarme',
      mercadopago: 'http://localhost:4010/mp',
      pagseguroScript: 'http://localhost:4010/pagseguro/sdk.js',
    }))
  : null;

if (!dev && (!apiUrl.startsWith('https://') || !frameUrl.startsWith('https://'))) {
  console.warn('Aviso: build de produção sem HTTPS em PAYTRUST_API_URL/PAYTRUST_FRAME_URL. Use só para testes locais.');
}

const dist = join(root, 'dist');
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'frame/v1'), { recursive: true });

const define = {
  __PAYTRUST_API_URL__: JSON.stringify(apiUrl),
  __PAYTRUST_FRAME_URL__: JSON.stringify(frameUrl),
  __PAYTRUST_VERSION__: JSON.stringify(pkg.version),
  __PAYTRUST_ALLOW_OVERRIDES__: JSON.stringify(dev),
};
const common = { bundle: true, target: ['es2020'], define, legalComments: 'none', minify: !dev, sourcemap: dev ? 'inline' : false };

await build({
  ...common,
  entryPoints: [join(root, 'src/index.js')],
  outfile: join(dist, 'paytrust.js'),
  format: 'iife',
  globalName: 'PayTrustSDK',
  footer: { js: 'window.PayTrust=Object.assign(PayTrustSDK.PayTrust,PayTrustSDK);' },
});
await build({ ...common, entryPoints: [join(root, 'src/index.js')], outfile: join(dist, 'paytrust.esm.js'), format: 'esm' });
await build({ ...common, entryPoints: [join(root, 'src/frame/frame.js')], outfile: join(dist, 'frame/v1/frame.js'), format: 'iife' });

const origin = (u) => new URL(u).origin;
const connect = new Set([origin(apiUrl), 'https://api.pagar.me', 'https://api.mercadopago.com']);
const scripts = new Set(["'self'", 'https://assets.pagseguro.com.br']);
if (devEndpoints) {
  for (const [k, v] of Object.entries(devEndpoints)) (k.endsWith('Script') ? scripts : connect).add(origin(v));
}
const csp = [
  "default-src 'none'",
  `script-src ${[...scripts].join(' ')}`,
  "style-src 'self'",
  `connect-src ${[...connect].join(' ')}`,
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const config = { apiUrl, version: pkg.version, ...(devEndpoints ? { endpoints: devEndpoints } : {}) };
const html = (await readFile(join(root, 'src/frame/frame.html'), 'utf8'))
  .replace('__CSP__', csp)
  .replace('__CONFIG__', JSON.stringify(config).replace(/</g, '\\u003c'));
await writeFile(join(dist, 'frame/v1/index.html'), html);
await copyFile(join(root, 'src/frame/frame.css'), join(dist, 'frame/v1/frame.css'));

console.log(`dist/ pronto (${dev ? 'dev, com gateways simulados' : 'produção'}) · API ${apiUrl} · frame ${frameUrl}`);
