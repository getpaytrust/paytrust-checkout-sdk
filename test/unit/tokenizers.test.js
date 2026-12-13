import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenizeAll } from '../../src/frame/tokenizers/index.js';
import { pagarme } from '../../src/frame/tokenizers/pagarme.js';
import { mercadopago } from '../../src/frame/tokenizers/mercadopago.js';
import { pagseguro } from '../../src/frame/tokenizers/pagseguro.js';
import { DEFAULT_ENDPOINTS } from '../../src/frame/tokenizers/common.js';

const card = { number: '5555555555554444', holder: 'ANA SOUZA', expMonth: 12, expYear: 2030, cvc: '123', brand: 'mastercard' };
const customer = { document: '123.456.789-09' };

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    for (const [match, handler] of routes) {
      if (url.includes(match)) {
        const r = await handler(url, init);
        return { status: r.status ?? 200, ok: (r.status ?? 200) < 400, json: async () => r.body };
      }
    }
    return { status: 404, ok: false, json: async () => ({}) };
  };
  f.calls = calls;
  return f;
}

test('Pagar.me: chama /tokens com appId e corpo no formato da v5, sem Authorization', async () => {
  const fetch = fakeFetch([['/tokens', () => ({ body: { id: 'token_abc' } })]]);
  const r = await pagarme.tokenize({ card, customer, publicValues: { public_key: 'pk_test_x' }, endpoints: DEFAULT_ENDPOINTS, fetch });
  assert.deepEqual(r, { token: 'token_abc' });
  const c = fetch.calls[0];
  assert.equal(c.url, 'https://api.pagar.me/core/v5/tokens?appId=pk_test_x');
  assert.equal(c.init.headers.Authorization, undefined);
  assert.equal(c.init.credentials, 'omit');
  assert.deepEqual(c.body, { type: 'card', card: { number: card.number, holder_name: 'ANA SOUZA', holder_document: '12345678909', exp_month: 12, exp_year: 2030, cvv: '123' } });
});

test('Pagar.me: domínio não autorizado vira erro claro', async () => {
  const fetch = fakeFetch([['/tokens', () => ({ status: 401, body: {} })]]);
  await assert.rejects(
    pagarme.tokenize({ card, customer, publicValues: { public_key: 'pk_test_x' }, endpoints: DEFAULT_ENDPOINTS, fetch }),
    (e) => e.code === 'gateway_error' && /domínio/.test(e.message),
  );
});

test('Mercado Pago: token + payment_method_id e issuer pela busca de BIN', async () => {
  const fetch = fakeFetch([
    ['/v1/card_tokens', () => ({ status: 201, body: { id: 'mp_tok' } })],
    ['/v1/payment_methods/search', () => ({ body: { results: [{ id: 'master', payment_type_id: 'credit_card', issuer: { id: 24 } }] } })],
  ]);
  const r = await mercadopago.tokenize({ card, customer, publicValues: { public_key: 'TEST-pub' }, endpoints: DEFAULT_ENDPOINTS, fetch });
  assert.deepEqual(r, { token: 'mp_tok', payment_method_id: 'master', issuer_id: '24' });
  const tokenCall = fetch.calls.find((c) => c.url.includes('card_tokens'));
  assert.equal(tokenCall.body.cardholder.identification.type, 'CPF');
  assert.ok(fetch.calls.find((c) => c.url.includes('bins=555555')));
});

test('Mercado Pago: sem busca de BIN, usa a bandeira no padrão do MP', async () => {
  const fetch = fakeFetch([
    ['/v1/card_tokens', () => ({ status: 201, body: { id: 'mp_tok' } })],
    ['/v1/payment_methods/search', () => ({ status: 500, body: {} })],
  ]);
  const r = await mercadopago.tokenize({ card, customer, publicValues: { public_key: 'TEST-pub' }, endpoints: DEFAULT_ENDPOINTS, fetch });
  assert.equal(r.payment_method_id, 'master');
});

test('PagBank: usa PagSeguro.encryptCard com a chave pública', async () => {
  let args;
  const sdk = { encryptCard: (a) => ((args = a), { hasErrors: false, encryptedCard: 'enc123' }) };
  const r = await pagseguro.tokenize({ card, publicValues: { public_key: 'PUB' }, endpoints: DEFAULT_ENDPOINTS, loadScript: async () => sdk });
  assert.deepEqual(r, { token: 'enc123' });
  assert.deepEqual(args, { publicKey: 'PUB', holder: 'ANA SOUZA', number: card.number, expMonth: '12', expYear: '2030', securityCode: '123' });

  const bad = { encryptCard: () => ({ hasErrors: true, errors: [{ code: 'INVALID_NUMBER' }] }) };
  await assert.rejects(pagseguro.tokenize({ card, publicValues: { public_key: 'PUB' }, endpoints: DEFAULT_ENDPOINTS, loadScript: async () => bad }), /INVALID_NUMBER/);
});

test('tokenizeAll: paralelo, ignora PayPal e gateways sem chave pública, junta falhas', async () => {
  const fetch = fakeFetch([
    ['/tokens', () => ({ body: { id: 'token_ok' } })],
    ['/v1/card_tokens', () => ({ status: 400, body: { cause: [{ description: 'Cartão inválido.' }] } })],
    ['/v1/payment_methods/search', () => ({ body: { results: [] } })],
  ]);
  const r = await tokenizeAll({
    gateways: [
      { gateway: 'pagarme', public_values: { public_key: 'pk_test_x' } },
      { gateway: 'mercadopago', public_values: { public_key: 'TEST' } },
      { gateway: 'pagseguro', public_values: {} },
      { gateway: 'paypal', public_values: { client_id: 'abc' } },
    ],
    card,
    customer,
    endpoints: DEFAULT_ENDPOINTS,
    fetch,
  });
  assert.deepEqual(r.attempted, ['pagarme', 'mercadopago']);
  assert.deepEqual(r.tokens, { pagarme: { token: 'token_ok' } });
  assert.deepEqual(r.failures, { mercadopago: { code: 'card_rejected', message: 'Cartão inválido.' } });
});

test('tokenizeAll: gateway lento estoura o tempo-limite sem travar os outros', async () => {
  const fetch = async (url, init) => {
    if (url.includes('/tokens')) return { status: 200, ok: true, json: async () => ({ id: 'token_ok' }) };
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('abort'), { name: 'AbortError' }))));
  };
  const r = await tokenizeAll({
    gateways: [
      { gateway: 'pagarme', public_values: { public_key: 'pk' } },
      { gateway: 'mercadopago', public_values: { public_key: 'TEST' } },
    ],
    card,
    customer,
    endpoints: DEFAULT_ENDPOINTS,
    fetch,
    timeoutMs: 50,
  });
  assert.ok(r.tokens.pagarme);
  assert.equal(r.failures.mercadopago.code, 'timeout');
});
