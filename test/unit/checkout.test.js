import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { PayTrust, availableMethods } from '../../src/index.js';

const CONFIG = {
  mode: 'test',
  gateways: [
    { gateway: 'pagarme', public_values: { public_key: 'pk_test_pm' } },
    { gateway: 'mercadopago', public_values: { public_key: 'TEST' } },
    { gateway: 'paypal', public_values: {} },
  ],
};

class FakeBridge {
  static last;
  constructor(opts) {
    this.opts = opts;
    this.posts = [];
    this.result = { ok: true, card: { bin: '555555', last4: '4444', brand: 'mastercard', holder_name: 'ANA', tokens: { pagarme: { token: 't1' } } }, failures: {} };
    FakeBridge.last = this;
  }
  mount() {
    return Promise.resolve();
  }
  post(type, payload) {
    this.posts.push({ type, payload });
  }
  async tokenize(payload) {
    this.tokenizePayload = payload;
    return this.result;
  }
  destroy() {}
}

function make(options = {}, config = CONFIG) {
  const dom = new JSDOM('<!doctype html><div id="c"></div>', { url: 'https://loja.example/checkout' });
  const assigned = [];
  const fetch = async () => ({ ok: true, status: 200, json: async () => config });
  const client = PayTrust('pk_test_abc', { window: dom.window, fetch, Bridge: FakeBridge, apiUrl: 'https://api.test' });
  const events = [];
  const checkout = client.checkout({ createPayment: async (p) => ({ id: 'pay_1', method: p.method, status: 'paid' }), navigate: (u) => assigned.push(u), ...options });
  for (const e of ['ready', 'success', 'error', 'pending', 'action', 'warning', 'method_change']) checkout.on(e, (x) => events.push([e, x]));
  return { dom, checkout, events, assigned };
}

const customer = { name: 'Ana Souza', email: 'ana@example.com', document: '12345678909' };

test('recusa chave secreta no navegador', () => {
  assert.throws(() => PayTrust('sk_test_123'), /chave pública/);
});

test('métodos disponíveis vêm dos gateways conectados', () => {
  assert.deepEqual(availableMethods(CONFIG), ['card', 'pix', 'paypal']);
  assert.deepEqual(availableMethods({ gateways: [{ gateway: 'paypal' }] }), ['paypal']);
  assert.deepEqual(availableMethods({ gateways: [{ gateway: 'mercadopago', public_values: {} }] }), ['pix']);
});

test('monta, filtra métodos pedidos pela loja e avisa ready', async () => {
  const { checkout, events, dom } = make({ methods: ['card', 'pix'] });
  await checkout.mount('#c');
  assert.deepEqual(events.find((e) => e[0] === 'ready')[1], { methods: ['card', 'pix'], mode: 'test' });
  assert.equal(dom.window.document.querySelectorAll('.paytrust-method').length, 2);
  assert.match(dom.window.document.querySelector('.paytrust-test-badge').textContent, /Modo teste/);
});

test('cartão: manda à loja só tokens e dados não sensíveis, e emite success', async () => {
  let payload;
  const { checkout, events } = make({ createPayment: async (p) => ((payload = p), { id: 'pay_1', method: 'card', status: 'paid' }) });
  await checkout.mount('#c');
  const r = await checkout.confirm({ customer, installments: 3 });
  assert.equal(r.status, 'paid');
  assert.deepEqual(payload, { method: 'card', customer, installments: 3, card: FakeBridge.last.result.card });
  assert.deepEqual(FakeBridge.last.tokenizePayload, { customer: { document: '12345678909' } });
  assert.ok(events.some((e) => e[0] === 'success'));
});

test('cartão: recusa vira CheckoutError com mensagem amigável', async () => {
  const { checkout, events } = make({
    createPayment: async () => ({ id: 'p', method: 'card', status: 'declined', failure_code: '51', failure_category: 'insufficient_funds' }),
  });
  await checkout.mount('#c');
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === '51' && /saldo ou limite/.test(e.message));
  assert.ok(events.some((e) => e[0] === 'error'));
});

test('cartão: erro de validação no iframe não chama o servidor da loja', async () => {
  let called = false;
  const { checkout } = make({ createPayment: async () => ((called = true), {}) });
  await checkout.mount('#c');
  FakeBridge.last.result = { ok: false, error: { code: 'invalid_card', message: 'Confira os dados do cartão.', fields: { number: 'x' } } };
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === 'invalid_card' && e.fields.number === 'x');
  assert.equal(called, false);
});

test('cartão: tokenização parcial avisa com warning e segue', async () => {
  const { checkout, events } = make();
  await checkout.mount('#c');
  FakeBridge.last.result.failures = { mercadopago: { code: 'timeout', message: 'lento' } };
  await checkout.confirm({ customer });
  assert.deepEqual(events.find((e) => e[0] === 'warning')[1].failures, { mercadopago: { code: 'timeout', message: 'lento' } });
});

test('Pix: sem cartão, mostra QR e copia e cola, e acompanha até pago', async () => {
  let polls = 0;
  const { checkout, events, dom } = make({
    createPayment: async (p) => {
      assert.equal(p.card, undefined);
      return { id: 'pix_1', method: 'pix', status: 'pending', pix: { qr_code: '000201abc', qr_code_base64: 'iVBOR', expires_at: '2026-12-13T15:00:00Z' } };
    },
    getPayment: async () => (++polls >= 2 ? { id: 'pix_1', status: 'paid' } : { id: 'pix_1', status: 'pending' }),
    pixPollIntervalMs: 5,
  });
  await checkout.mount('#c');
  checkout.selectMethod('pix');
  const r = await checkout.confirm({ customer });
  assert.equal(r.status, 'pending');
  const doc = dom.window.document;
  assert.equal(doc.querySelector('.paytrust-pix textarea').value, '000201abc');
  assert.equal(doc.querySelector('.paytrust-pix img').src, 'data:image/png;base64,iVBOR');
  await new Promise((res) => setTimeout(res, 60));
  assert.ok(events.some((e) => e[0] === 'success' && e[1].payment.status === 'paid'));
});

test('PayPal: redireciona para a aprovação com return_url da página', async () => {
  let payload;
  const { checkout, assigned, events } = make({
    createPayment: async (p) => ((payload = p), { id: 'pp', method: 'paypal', status: 'requires_action', action_url: 'https://www.sandbox.paypal.com/checkoutnow?token=X' }),
  });
  await checkout.mount('#c');
  checkout.selectMethod('paypal');
  await checkout.confirm({ customer });
  assert.equal(payload.paypal.return_url, 'https://loja.example/checkout');
  assert.deepEqual(assigned, ['https://www.sandbox.paypal.com/checkoutnow?token=X']);
  assert.ok(events.some((e) => e[0] === 'action'));
});

test('sem gateway conectado: erro claro na montagem', async () => {
  const { checkout } = make({}, { mode: 'test', gateways: [] });
  await assert.rejects(checkout.mount('#c'), (e) => e.code === 'no_payment_methods');
});

test('createPayment que lança vira erro do checkout', async () => {
  const { checkout } = make({ createPayment: async () => { throw Object.assign(new Error('pedido expirado'), { code: 'order_expired' }); } });
  await checkout.mount('#c');
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === 'order_expired' && e.message === 'pedido expirado');
});

test('não deixa confirmar duas vezes ao mesmo tempo', async () => {
  let release;
  const { checkout } = make({ createPayment: () => new Promise((r) => (release = () => r({ id: 'p', method: 'card', status: 'paid' }))) });
  await checkout.mount('#c');
  const first = checkout.confirm({ customer });
  await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === 'busy');
  release();
  await first;
});
