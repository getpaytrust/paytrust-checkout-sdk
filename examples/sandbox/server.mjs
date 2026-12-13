// Loja de exemplo para testar o SDK com sandbox (ou com os gateways simulados).
//
//   Loja (site + servidor da loja)  http://localhost:4300
//   PayTrust "CDN" (SDK + iframe)   http://localhost:4400   <- outra origem, como em produção
//
// Variáveis: PAYTRUST_PUBLIC_KEY (pk_test_...), PAYTRUST_SECRET_KEY (sk_test_...), PAYTRUST_API_URL.
// Rode `npm run build -- --dev` (ou `npm run sandbox`, que já faz isso) antes.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createPayTrustServer, toBrowser } from '../../src/server/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '../../dist');
const pub = join(here, 'public');

const STORE_PORT = Number(process.env.STORE_PORT || 4300);
const CDN_PORT = Number(process.env.CDN_PORT || 4400);
const apiUrl = process.env.PAYTRUST_API_URL || 'http://localhost:5035';
const publicKey = process.env.PAYTRUST_PUBLIC_KEY;
const secretKey = process.env.PAYTRUST_SECRET_KEY;
if (!publicKey || !secretKey) {
  console.error('Defina PAYTRUST_PUBLIC_KEY e PAYTRUST_SECRET_KEY (painel da PayTrust > Chaves de API, modo teste).');
  process.exit(1);
}

const paytrust = createPayTrustServer({ secretKey, apiUrl });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

// "Banco" da loja: o valor do pedido mora aqui, nunca vem do navegador.
const orders = new Map();
const requestLog = [];

async function serveFile(res, base, path, headers = {}) {
  const file = normalize(join(base, path));
  if (!file.startsWith(base)) return notFound(res);
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', ...headers });
    res.end(data);
  } catch {
    notFound(res);
  }
}
const notFound = (res) => {
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('não encontrado');
};
const sendJson = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      try {
        resolve(b ? JSON.parse(b) : {});
      } catch (e) {
        reject(e);
      }
    });
  });

// Servidor da loja
http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${STORE_PORT}`);
    try {
      if (req.method === 'GET' && url.pathname === '/config.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        return res.end(`window.SANDBOX=${JSON.stringify({ publicKey, apiUrl, frameUrl: `http://localhost:${CDN_PORT}/frame/v1/index.html` })};`);
      }
      if (req.method === 'POST' && url.pathname === '/api/pedidos') {
        const body = await readBody(req);
        const id = `pedido-${randomUUID()}`;
        orders.set(id, { amount: Number(body.amount) || 15090 });
        return sendJson(res, 201, { id, amount: orders.get(id).amount });
      }
      const pay = url.pathname.match(/^\/api\/pedidos\/([^/]+)\/pagar$/);
      if (req.method === 'POST' && pay) {
        const order = orders.get(pay[1]);
        if (!order) return sendJson(res, 404, { message: 'Pedido não encontrado.' });
        const body = await readBody(req);
        requestLog.push({ at: new Date().toISOString(), path: url.pathname, body });
        try {
          // Uma tentativa por clique: a mesma chave em retentativas de rede, uma nova a cada envio do comprador.
          const attempt = (order.attempts = (order.attempts ?? 0) + 1);
          const payment = await paytrust.createPayment(body, { amount: order.amount, idempotencyKey: `${pay[1]}-${attempt}` });
          order.paymentId = payment.id;
          return sendJson(res, 200, toBrowser(payment));
        } catch (err) {
          return sendJson(res, err.status && err.status < 500 ? err.status : 502, { code: err.code ?? 'paytrust_error', message: err.message, errors: err.errors });
        }
      }
      const status = url.pathname.match(/^\/api\/pagamentos\/([^/]+)$/);
      if (req.method === 'GET' && status) {
        return sendJson(res, 200, toBrowser(await paytrust.getPayment(status[1])));
      }
      if (req.method === 'GET' && url.pathname === '/__store/log') return sendJson(res, 200, requestLog);
      if (req.method === 'GET') return serveFile(res, pub, url.pathname === '/' ? 'index.html' : url.pathname);
      notFound(res);
    } catch (err) {
      sendJson(res, 500, { message: err.message });
    }
  })
  .listen(STORE_PORT, () => console.log(`Loja de exemplo: http://localhost:${STORE_PORT}`));

// "CDN" da PayTrust: SDK e iframe em outra origem.
http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${CDN_PORT}`);
    const headers = { 'Access-Control-Allow-Origin': '*' };
    // Em produção o frame vai com estes cabeçalhos (frame-ancestors não funciona em <meta>).
    if (url.pathname.startsWith('/frame/')) Object.assign(headers, { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    serveFile(res, dist, url.pathname, headers);
  })
  .listen(CDN_PORT, () => console.log(`SDK e iframe da PayTrust: http://localhost:${CDN_PORT}/paytrust.js`));
