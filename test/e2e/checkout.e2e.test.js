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
const STORE_ORIGIN = STORE;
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
    PAYTRUST_GATEWAYS_SIMULADOS: '1',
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
  await page.evaluate(() => fetch('http://localhost:4010/__mock/reset', { method: 'POST' }));
  return page;
}

/** Preenche os campos do gateway em uso: inputs na página (Pagar.me/PagBank) ou os do Secure Fields (MP simulado). */
async function fillCard(page, { number = '5555 5555 5555 4444', holder = 'ANA SOUZA', expiry = '12/30', cvc = '123' } = {}) {
  const gw = await page.getAttribute('body', 'data-card-gateway');
  if (gw === 'mercadopago') {
    await page.fill('[data-mp-field="cardNumber"]', number);
    await page.fill('[id^="pt-mp-holder"]', holder);
    await page.fill('[data-mp-field="expirationDate"]', expiry);
    await page.fill('[data-mp-field="securityCode"]', cvc);
  } else {
    await page.fill(`#pt-${gw}-number`, number);
    await page.fill(`#pt-${gw}-holder`, holder);
    await page.fill(`#pt-${gw}-expiry`, expiry);
    await page.fill(`#pt-${gw}-cvc`, cvc);
  }
  return gw;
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

test('cartão aprovado: campos do gateway mais barato, um token só, nada de cartão no servidor da loja', async () => {
  const page = await openStore();
  assert.equal(await page.getAttribute('body', 'data-methods'), 'card,pix');
  assert.equal(await fillCard(page), 'pagarme'); // Pagar.me é o mais barato nas taxas da loja de teste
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
  assert.deepEqual(Object.keys(body.card.tokens), ['pagarme']);
  assert.ok(body.card.tokens.pagarme.token.startsWith('token_'));
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('5555555555554444') && !raw.includes('5555 5555'), 'o servidor da loja recebeu o número do cartão');
  assert.ok(!/cvv|cvc|security_code|"123"/.test(raw), 'o servidor da loja recebeu o CVV');
  assert.ok(!/exp|validade/i.test(raw), 'o servidor da loja recebeu a validade');

  // O token foi gerado do navegador direto no gateway, e só nele.
  const log = await mockLog();
  const tokenCalls = log.log.filter((e) => e.path === '/pagarme/tokens' || e.path === '/mp/v1/card_tokens');
  assert.deepEqual(tokenCalls.map((c) => [c.path, c.origin]), [['/pagarme/tokens', STORE_ORIGIN]]);

  const payment = await getPayment(r.data.id);
  assert.equal(payment.gateway, 'pagarme');
  assert.equal(payment.attempts.length, 1);
  await page.close();
});

test('recusa temporária: "Tentar outro cartão" troca para o Mercado Pago, limpa o cartão e mantém o pedido', async () => {
  const page = await openStore();
  await fillCard(page, { number: '4111 1111 1111 1111' });
  const before = (await storeLog()).length;
  const r = await pay(page, '150,05');
  assert.equal(r.className, 'erro', r.message);
  assert.equal(r.data.temporary, true);
  assert.equal(r.data.nextCardGateway, 'mercadopago');
  const declined = await getPayment(r.data.payment.id);
  assert.equal(declined.status, 'declined');
  assert.deepEqual(declined.attempts.map((a) => a.gateway), ['pagarme'], 'sem fallback automático de cartão');

  assert.ok(await page.isVisible('.paytrust-recovery-retry'));
  assert.ok(await page.isVisible('.paytrust-recovery-pix'));
  await page.click('.paytrust-recovery-retry');
  await page.waitForSelector('body[data-card-gateway="mercadopago"]');
  assert.equal(await page.$('#pt-pagarme-number'), null, 'campos do Pagar.me (e o cartão digitado) foram descartados');
  assert.equal(await page.isVisible('.paytrust-recovery'), false);

  await fillCard(page, { number: '4111 1111 1111 1111' });
  await page.click('#pagar');
  await page.waitForSelector('#mensagem.ok', { timeout: 30000 });
  const paid = JSON.parse(await page.textContent('#resultado'));
  assert.equal((await getPayment(paid.id)).gateway, 'mercadopago');

  const sent = (await storeLog()).slice(before);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].order, sent[1].order, 'mesmo número de pedido nas duas tentativas');
  assert.deepEqual(Object.keys(sent[1].body.card.tokens), ['mercadopago']);
  await page.close();
});

test('falha técnica: oferece outro cartão e Pix; com Pix fecha o mesmo pedido', async () => {
  const page = await openStore();
  await fillCard(page, { number: '4111 1111 1111 1111' });
  const before = (await storeLog()).length;
  const r = await pay(page, '150,13');
  assert.equal(r.data.canRetryCard, true);
  await page.click('.paytrust-recovery-pix');
  assert.equal(await page.getAttribute('.paytrust-method[data-method="pix"]', 'aria-checked'), 'true');
  await page.click('#pagar');
  await page.waitForSelector('.paytrust-pix textarea');
  const sent = (await storeLog()).slice(before);
  assert.equal(sent[1].body.method, 'pix');
  assert.equal(sent[0].order, sent[1].order);
  await page.close();
});

test('recusa por saldo insuficiente: não oferece outro cartão, só Pix', async () => {
  const page = await openStore();
  await fillCard(page);
  const r = await pay(page, '150,51');
  assert.equal(r.className, 'erro');
  assert.match(r.message, /saldo ou limite/);
  assert.equal(r.data.nextCardGateway, null);
  assert.equal(r.data.canRetryCard, false);
  assert.equal(await page.isVisible('.paytrust-recovery-retry'), false);
  assert.ok(await page.isVisible('.paytrust-recovery-pix'));
  const payment = await getPayment(r.data.payment.id);
  assert.equal(payment.status, 'declined');
  await page.close();
});

test('cartão inválido não chega ao gateway', async () => {
  const page = await openStore();
  await fillCard(page, { number: '4111 1111 1111 1112' });
  const r = await pay(page, '10,00');
  assert.equal(r.className, 'erro');
  assert.equal(r.data.code, 'invalid_card');
  const calls = (await mockLog()).log.filter((e) => e.path.endsWith('tokens'));
  assert.equal(calls.length, 0);
  assert.match(await page.textContent('#pt-pagarme-number-error'), /inválido/);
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

test('campos do cartão não têm name: um <form> da loja não envia o cartão por engano', async () => {
  const page = await openStore();
  const names = await page.$$eval('[data-paytrust-field]', (els) => els.map((e) => e.getAttribute('name')));
  assert.equal(names.length, 4);
  assert.ok(names.every((n) => n === null));
  await page.close();
});
