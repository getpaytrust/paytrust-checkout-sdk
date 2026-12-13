// Teste de ponta a ponta: navegador real (Chrome) + loja de exemplo + API local da PayTrust + gateways simulados.
//
// Pré-requisito: a API rodando em PAYTRUST_API_URL (padrão http://localhost:5035) com
//   Gateways__Endpoints__PagarMe=http://localhost:4010/pagarme
//   Gateways__Endpoints__MercadoPago=http://localhost:4010/mp
// O jeito mais fácil é scripts/e2e-local.sh, que sobe tudo. Rode `npm run test:e2e`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { setupLocalMerchant } from '../../scripts/setup-local-merchant.mjs';

const API = process.env.PAYTRUST_API_URL || 'http://localhost:5035';
const MOCK = 'http://localhost:4010';
const STORE = 'http://localhost:4300';
const CDN_ORIGIN = 'http://localhost:4400';
const children = [];
let browser;
let merchant;

async function up(url) {
  try {
    return (await fetch(url)).status < 500;
  } catch {
    return false;
  }
}
async function waitFor(url, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await up(url)) return;
    await sleep(200);
  }
  throw new Error(`não subiu: ${url}`);
}
function start(cmd, args, env = {}) {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr.on('data', (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
  children.push(p);
  return p;
}
function chromePath() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  return candidates.find((c) => c && existsSync(c));
}

before(async () => {
  if (!(await up(`${API}/health`))) {
    throw new Error(`API da PayTrust fora do ar em ${API}. Suba com scripts/e2e-local.sh ou veja o README.`);
  }
  if (!(await up(`${MOCK}/__mock/log`))) {
    start('node', ['dev/mock-gateways.mjs']);
    await waitFor(`${MOCK}/__mock/log`);
  }
  merchant = await setupLocalMerchant({ apiUrl: API });
  assert.ok(merchant.connections.pagarme && merchant.connections.mercadopago, 'gateways simulados não validaram: a API está apontando para o simulador?');

  if (await up(`${STORE}/config.js`)) throw new Error('A porta 4300 já está em uso (outra loja de exemplo rodando?). Pare ela antes do teste.');
  start('node', ['examples/sandbox/server.mjs'], {
    PAYTRUST_PUBLIC_KEY: merchant.publicKey,
    PAYTRUST_SECRET_KEY: merchant.secretKey,
    PAYTRUST_API_URL: API,
  });
  await waitFor(`${STORE}/config.js`);
  await waitFor(`${CDN_ORIGIN}/paytrust.js`);

  const executablePath = chromePath();
  browser = await chromium.launch(executablePath ? { executablePath, headless: true } : { headless: true });
});

after(async () => {
  await browser?.close();
  for (const c of children) c.kill();
});

async function openStore() {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));
  await page.goto(STORE);
  await page.waitForSelector('body[data-ready="true"]', { timeout: 20000 });
  return page;
}

async function fillCard(page, { number = '5555 5555 5555 4444', holder = 'ANA SOUZA', expiry = '12/30', cvc = '123' } = {}) {
  const frame = page.frameLocator('.paytrust-panel--card iframe');
  await frame.locator('#pt-number').fill(number);
  await frame.locator('#pt-holder').fill(holder);
  await frame.locator('#pt-expiry').fill(expiry);
  await frame.locator('#pt-cvc').fill(cvc);
}

async function pay(page, amount) {
  await page.fill('#amount', amount);
  await page.click('#pagar');
  await page.waitForFunction(() => {
    const m = document.getElementById('mensagem').textContent;
    return m && m !== 'Processando...';
  }, null, { timeout: 30000 });
  return {
    message: await page.textContent('#mensagem'),
    className: await page.getAttribute('#mensagem', 'class'),
    data: JSON.parse((await page.textContent('#resultado')) || 'null'),
  };
}

const storeLog = async () => (await fetch(`${STORE}/__store/log`)).json();
const mockLog = async () => (await fetch(`${MOCK}/__mock/log`)).json();
const getPayment = async (id) =>
  (await fetch(`${API}/v1/payments/${id}`, { headers: { Authorization: `Bearer ${merchant.secretKey}` } })).json();

test('cartão aprovado: tokens dos dois gateways, número nunca chega na loja', async () => {
  const page = await openStore();
  assert.equal(await page.getAttribute('body', 'data-methods'), 'card,pix');
  await fillCard(page);
  const before = (await storeLog()).length;
  const r = await pay(page, '150,90');

  assert.equal(r.className, 'ok', r.message);
  assert.equal(r.data.status, 'paid');

  const sent = (await storeLog()).slice(before);
  assert.equal(sent.length, 1);
  const body = sent[0].body;
  assert.equal(body.method, 'card');
  assert.equal(body.card.bin, '555555');
  assert.equal(body.card.last4, '4444');
  assert.equal(body.card.brand, 'mastercard');
  assert.ok(body.card.tokens.pagarme.token.startsWith('token_'));
  assert.ok(body.card.tokens.mercadopago.token);
  assert.equal(body.card.tokens.mercadopago.payment_method_id, 'master');
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('5555555555554444') && !raw.includes('5555 5555'), 'o servidor da loja recebeu o número do cartão');
  assert.ok(!/cvv|cvc|security_code|"123"/.test(raw), 'o servidor da loja recebeu o CVV');
  assert.ok(!/exp|validade/i.test(raw.replace(/expires/g, '')), 'o servidor da loja recebeu a validade');

  // A tokenização saiu do iframe (origem da PayTrust), não da página da loja.
  const log = await mockLog();
  const tokenCalls = log.log.filter((e) => e.path === '/pagarme/tokens' || e.path === '/mp/v1/card_tokens');
  assert.ok(tokenCalls.length >= 2);
  for (const c of tokenCalls) assert.equal(c.origin, CDN_ORIGIN);

  const payment = await getPayment(r.data.id);
  assert.equal(payment.gateway, 'pagarme');
  assert.equal(payment.attempts.length, 1);
  await page.close();
});

test('fallback: Pagar.me falha e o Mercado Pago aprova com o próprio token', async () => {
  const page = await openStore();
  await fillCard(page, { number: '4111 1111 1111 1111' });
  const r = await pay(page, '150,13');
  assert.equal(r.className, 'ok', r.message);

  const payment = await getPayment(r.data.id);
  assert.equal(payment.status, 'paid');
  assert.deepEqual(payment.attempts.map((a) => [a.gateway, a.status]), [
    ['pagarme', 'error'],
    ['mercadopago', 'paid'],
  ]);
  await page.close();
});

test('recusa por saldo insuficiente mostra mensagem e não tenta outro gateway', async () => {
  const page = await openStore();
  await fillCard(page);
  const r = await pay(page, '150,51');
  assert.equal(r.className, 'erro');
  assert.match(r.message, /saldo ou limite/);
  const payment = await getPayment(r.data.payment.id);
  assert.equal(payment.status, 'declined');
  assert.equal(payment.attempts.length, 1);
  await page.close();
});

test('cartão inválido não sai do iframe', async () => {
  const page = await openStore();
  const tokenCallsBefore = (await mockLog()).log.filter((e) => e.path.endsWith('tokens')).length;
  await fillCard(page, { number: '4111 1111 1111 1112' });
  const r = await pay(page, '10,00');
  assert.equal(r.className, 'erro');
  assert.equal(r.data.code, 'invalid_card');
  const after = (await mockLog()).log.filter((e) => e.path.endsWith('tokens')).length;
  assert.equal(after, tokenCallsBefore);
  const frame = page.frameLocator('.paytrust-panel--card iframe');
  assert.match(await frame.locator('#pt-number-error').textContent(), /inválido/);
  await page.close();
});

test('Pix mostra QR Code e copia e cola, sem cartão', async () => {
  const page = await openStore();
  await page.click('.paytrust-method[data-method="pix"]');
  const before = (await storeLog()).length;
  const r = await pay(page, '42,00');
  assert.match(r.message, /Pix gerado/);
  assert.equal(r.data.status, 'pending');
  assert.ok((await page.inputValue('.paytrust-pix textarea')).startsWith('000201'));
  const body = (await storeLog()).slice(before)[0].body;
  assert.equal(body.method, 'pix');
  assert.equal(body.card, undefined);
  await page.close();
});

test('a página da loja não consegue ler os campos do iframe', async () => {
  const page = await openStore();
  await fillCard(page);
  const leaked = await page.evaluate(() => {
    const iframe = document.querySelector('.paytrust-panel--card iframe');
    try {
      return iframe.contentDocument?.querySelector('#pt-number')?.value ?? null;
    } catch {
      return null;
    }
  });
  assert.equal(leaked, null);
  await page.close();
});
