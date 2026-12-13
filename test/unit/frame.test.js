import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { startFrame } from '../../src/frame/frame.js';
import { envelope } from '../../src/shared/protocol.js';

const STORE = 'https://loja.example';

function setup({ origin = STORE, hostUrl = 'https://js.paytrust.com.br/frame/v1/index.html' } = {}) {
  const hash = new URLSearchParams({ channel: 'ch1', origin, pk: 'pk_test_abc' });
  const dom = new JSDOM(
    `<!doctype html><html><head><script id="paytrust-frame-config" type="application/json">{"apiUrl":"https://api.paytrust.test","endpoints":{"pagarme":"https://evil.example"}}</script></head><body></body></html>`,
    { url: `${hostUrl}#${hash}` },
  );
  const sent = [];
  const parent = { postMessage: (msg, target) => sent.push({ msg, target }) };
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith('/v1/checkout/config')) {
      return { ok: true, status: 200, json: async () => ({ mode: 'test', gateways: [{ gateway: 'pagarme', public_values: { public_key: 'pk_test_pm' } }] }) };
    }
    if (url.includes('/tokens')) return { ok: true, status: 200, json: async () => ({ id: 'token_123' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const app = startFrame({ window: dom.window, fetch, parent });
  const post = (type, payload, id) => {
    const ev = new dom.window.Event('message');
    Object.assign(ev, { data: envelope('ch1', type, payload, id), origin: STORE, source: parent });
    dom.window.dispatchEvent(ev);
  };
  const type = (field, value) => {
    const input = dom.window.document.getElementById(`pt-${field}`);
    input.value = value;
    input.dispatchEvent(new dom.window.Event('input'));
    input.dispatchEvent(new dom.window.Event('blur'));
  };
  return { dom, app, sent, calls, post, type };
}

const until = async (fn) => {
  for (let i = 0; i < 100; i++) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('timeout');
};

test('avisa que está pronto só para a origem da loja e busca a config com a chave pública', async () => {
  const { sent, calls } = setup();
  assert.equal(sent[0].msg.type, 'ready');
  assert.equal(sent[0].target, STORE);
  const cfg = calls.find((c) => c.url === 'https://api.paytrust.test/v1/checkout/config');
  assert.equal(cfg.init.headers['X-Paytrust-Public-Key'], 'pk_test_abc');
});

test('nenhuma mensagem para a loja contém o número, o CVV ou a validade', async () => {
  const { sent, post, type } = setup();
  type('number', '5555555555554444');
  type('holder', 'Ana Souza');
  type('expiry', '1230');
  type('cvc', '123');
  post('tokenize', { customer: { document: '12345678909' } }, 'r1');
  const result = await until(() => sent.find((s) => s.msg.type === 'result'));
  assert.equal(result.msg.payload.ok, true);
  assert.deepEqual(result.msg.payload.card, { bin: '555555', last4: '4444', brand: 'mastercard', holder_name: 'ANA SOUZA', tokens: { pagarme: { token: 'token_123' } } });
  const everything = JSON.stringify(sent.map((s) => s.msg));
  assert.ok(!everything.includes('5555555555554444'));
  assert.ok(!everything.includes('5555 5555'));
  assert.ok(!/"123"|12\/30|1230/.test(everything));
});

test('build de produção ignora endpoints trocados pela configuração', async () => {
  const { calls, post, type, sent } = setup();
  type('number', '4111111111111111');
  type('holder', 'Ana');
  type('expiry', '12/30');
  type('cvc', '123');
  post('tokenize', {}, 'r1');
  await until(() => sent.find((s) => s.msg.type === 'result'));
  const tokenCall = calls.find((c) => c.url.includes('/tokens'));
  assert.ok(tokenCall.url.startsWith('https://api.pagar.me/core/v5/tokens'), tokenCall.url);
});

test('cartão incompleto não chama gateway nenhum', async () => {
  const { calls, post, type, sent } = setup();
  type('number', '4111111111111112');
  post('tokenize', {}, 'r1');
  const result = await until(() => sent.find((s) => s.msg.type === 'result'));
  assert.equal(result.msg.payload.error.code, 'invalid_card');
  assert.equal(calls.filter((c) => c.url.includes('/tokens')).length, 0);
});

test('ignora mensagens de outra origem', async () => {
  const { dom, sent, type } = setup();
  type('number', '4111111111111111');
  const ev = new dom.window.Event('message');
  Object.assign(ev, { data: envelope('ch1', 'tokenize', {}, 'x'), origin: 'https://evil.example', source: {} });
  dom.window.dispatchEvent(ev);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sent.filter((s) => s.msg.type === 'result').length, 0);
});

test('recusa rodar na mesma origem da loja', () => {
  const { app, dom } = setup({ origin: 'https://js.paytrust.com.br' });
  assert.equal(app, null);
  assert.match(dom.window.document.body.textContent, /parâmetros inválidos/);
});

test('eventos de digitação levam só bandeira e status', () => {
  const { sent, type } = setup();
  type('number', '4111111111111111');
  const change = sent.filter((s) => s.msg.type === 'change').at(-1).msg.payload;
  assert.equal(change.brand, 'visa');
  assert.equal(change.complete, false);
  assert.ok(!JSON.stringify(change).includes('4111'));
});
