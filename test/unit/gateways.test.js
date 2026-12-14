import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARD_GATEWAYS, DEFAULT_ENDPOINTS } from '../../src/gateways/index.js';
import { makeDom, type, fakeFetch, fakeMercadoPago } from './helpers.js';

const customer = { document: '123.456.789-09' };

async function mountPlain(gateway, { fetch, win } = {}) {
  const dom = makeDom();
  const w = win ?? dom.window;
  const container = w.document.getElementById('c');
  const changes = [];
  const adapter = await CARD_GATEWAYS[gateway].mount({
    container,
    publicValues: { public_key: 'pk_test_pub' },
    endpoints: DEFAULT_ENDPOINTS,
    fetch,
    window: w,
    document: w.document,
    onChange: (s) => changes.push(s),
  });
  const fill = (n = '5555555555554444') => {
    const $ = (k) => w.document.getElementById(`pt-${gateway}-${k}`);
    type(w, $('number'), n);
    type(w, $('holder'), 'Ana Souza');
    type(w, $('expiry'), '1230');
    type(w, $('cvc'), '123');
  };
  return { adapter, fill, changes, w };
}

test('Pagar.me: campos na página, token direto no gateway com appId e sem Authorization', async () => {
  const fetch = fakeFetch([['/tokens', () => ({ body: { id: 'token_abc' } })]]);
  const { adapter, fill, changes } = await mountPlain('pagarme', { fetch });
  fill();
  const r = await adapter.tokenize({ customer });
  assert.deepEqual(r, { bin: '555555', last4: '4444', brand: 'mastercard', holder_name: 'ANA SOUZA', token: { token: 'token_abc' } });
  const c = fetch.calls[0];
  assert.equal(c.url, 'https://api.pagar.me/core/v5/tokens?appId=pk_test_pub');
  assert.equal(c.init.headers.Authorization, undefined);
  assert.equal(c.init.credentials, 'omit');
  assert.deepEqual(c.body.card, { number: '5555555555554444', holder_name: 'Ana Souza', holder_document: '12345678909', exp_month: 12, exp_year: 2030, cvv: '123' });
  // Eventos para a loja sem dígitos.
  assert.ok(changes.length > 0);
  assert.ok(!JSON.stringify(changes).match(/5555|1230|123"/));
});

test('Pagar.me: domínio não autorizado vira erro claro, cartão inválido nem chama o gateway', async () => {
  const fetch = fakeFetch([['/tokens', () => ({ status: 401, body: {} })]]);
  const { adapter, fill } = await mountPlain('pagarme', { fetch });
  fill('4111111111111112');
  await assert.rejects(adapter.tokenize({ customer }), (e) => e.code === 'invalid_card' && Boolean(e.fields.number));
  assert.equal(fetch.calls.length, 0);
  fill('4111111111111111');
  await assert.rejects(adapter.tokenize({ customer }), (e) => e.code === 'tokenization_failed' && /domínio/.test(e.message));
});

test('campos na página não têm name (não vão num submit de formulário)', async () => {
  const { w } = await mountPlain('pagarme', { fetch: fakeFetch([]) });
  for (const el of w.document.querySelectorAll('[data-paytrust-field]')) assert.equal(el.getAttribute('name'), null);
});

test('PagBank: cifra com PagSeguro.encryptCard e a chave pública', async () => {
  const dom = makeDom();
  let args;
  let fail = false;
  dom.window.PagSeguro = { encryptCard: (a) => ((args = a), fail ? { hasErrors: true, errors: [{ code: 'INVALID_NUMBER' }] } : { hasErrors: false, encryptedCard: 'enc123' }) };
  const { adapter, fill } = await mountPlain('pagseguro', { win: dom.window });
  fill();
  const r = await adapter.tokenize({ customer });
  assert.equal(r.token.token, 'enc123');
  assert.deepEqual(args, { publicKey: 'pk_test_pub', holder: 'Ana Souza', number: '5555555555554444', expMonth: '12', expYear: '2030', securityCode: '123' });

  fail = true;
  await assert.rejects(adapter.tokenize({ customer }), /INVALID_NUMBER/);
});

test('Mercado Pago: Secure Fields, token com payment_method_id e issuer, sem o SDK ver o número', async () => {
  const dom = makeDom();
  const MP = fakeMercadoPago();
  dom.window.MercadoPago = MP;
  const changes = [];
  const adapter = await CARD_GATEWAYS.mercadopago.mount({
    container: dom.window.document.getElementById('c'),
    publicValues: { public_key: 'TEST-pub' },
    endpoints: DEFAULT_ENDPOINTS,
    window: dom.window,
    document: dom.window.document,
    onChange: (s) => changes.push(s),
  });
  assert.deepEqual(MP.created[0], { pk: 'TEST-pub', opts: { locale: 'pt-BR' } });
  await MP.handlers['cardNumber:binChange']({ bin: '41111111' });
  const holder = dom.window.document.querySelector('[id^="pt-mp-holder"]');
  type(dom.window, holder, 'Ana Souza');
  const r = await adapter.tokenize({ customer: { document: '11222333000181' } });
  assert.deepEqual(r, { bin: '411111', last4: '1111', brand: 'visa', holder_name: 'ANA SOUZA', token: { token: 'mp_tok', payment_method_id: 'visa', issuer_id: '25' } });
  assert.deepEqual(MP.lastTokenRequest, { cardholderName: 'Ana Souza', identificationType: 'CNPJ', identificationNumber: '11222333000181' });
  assert.equal(dom.window.document.querySelectorAll('input[data-paytrust-field]').length, 0, 'número, validade e CVV não são inputs da página');
  assert.equal(changes.at(-1).brand, 'visa');
});

test('Mercado Pago: erro do Secure Fields vira invalid_card com a mensagem do MP', async () => {
  const dom = makeDom();
  dom.window.MercadoPago = fakeMercadoPago({ fail: [{ message: 'Número do cartão inválido.' }] });
  const adapter = await CARD_GATEWAYS.mercadopago.mount({
    container: dom.window.document.getElementById('c'),
    publicValues: { public_key: 'TEST-pub' },
    endpoints: DEFAULT_ENDPOINTS,
    window: dom.window,
    document: dom.window.document,
  });
  type(dom.window, dom.window.document.querySelector('[id^="pt-mp-holder"]'), 'Ana');
  await assert.rejects(adapter.tokenize({ customer }), (e) => e.code === 'invalid_card' && e.message === 'Número do cartão inválido.');
});
