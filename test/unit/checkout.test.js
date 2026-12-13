import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PayTrust, availableMethods, cardGatewayOrder } from '../../src/index.js';
import { makeDom, type, fakeMercadoPago } from './helpers.js';

const CONFIG = {
  mode: 'test',
  card: { gateways: ['pagarme', 'mercadopago'] },
  gateways: [
    { gateway: 'mercadopago', public_values: { public_key: 'TEST' } },
    { gateway: 'pagarme', public_values: { public_key: 'pk_test_pm' } },
    { gateway: 'paypal', public_values: {} },
  ],
};

function make(options = {}, config = CONFIG, { tokenStatus = 200 } = {}) {
  const dom = makeDom();
  dom.window.MercadoPago = fakeMercadoPago();
  const configCalls = [];
  const fetch = async (url, init) => {
    if (url.includes('/v1/checkout/config')) {
      configCalls.push(url);
      return { ok: true, status: 200, json: async () => config };
    }
    if (url.includes('/tokens')) return { ok: tokenStatus < 400, status: tokenStatus, json: async () => (tokenStatus < 400 ? { id: 'token_pm' } : {}) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const client = PayTrust('pk_test_abc', { window: dom.window, fetch, apiUrl: 'https://api.test' });
  const events = [];
  const navigated = [];
  const checkout = client.checkout({
    createPayment: async (p) => ({ id: 'pay_1', method: p.method, status: 'paid' }),
    navigate: (u) => navigated.push(u),
    ...options,
  });
  for (const e of ['ready', 'success', 'error', 'pending', 'action', 'warning', 'method_change', 'card_gateway']) checkout.on(e, (x) => events.push([e, x]));
  const fillPagarme = (n = '5555555555554444') => {
    const $ = (k) => dom.window.document.getElementById(`pt-pagarme-${k}`);
    type(dom.window, $('number'), n);
    type(dom.window, $('holder'), 'Ana Souza');
    type(dom.window, $('expiry'), '12/30');
    type(dom.window, $('cvc'), '123');
  };
  return { dom, checkout, events, navigated, fillPagarme, configCalls };
}

const customer = { name: 'Ana Souza', email: 'ana@example.com', document: '12345678909' };

test('recusa chave secreta no navegador', () => {
  assert.throws(() => PayTrust('sk_test_123'), /chave pública/);
});

test('ordem do cartão vem da API, só com chave pública e respeitando a lista da loja', () => {
  assert.deepEqual(cardGatewayOrder(CONFIG), ['pagarme', 'mercadopago']);
  assert.deepEqual(cardGatewayOrder(CONFIG, ['mercadopago']), ['mercadopago']);
  assert.deepEqual(cardGatewayOrder({ card: { gateways: ['pagseguro'] }, gateways: [{ gateway: 'pagseguro', public_values: {} }] }), []);
  assert.deepEqual(availableMethods(CONFIG), ['card', 'pix', 'paypal']);
  assert.deepEqual(availableMethods({ gateways: [{ gateway: 'mercadopago', public_values: {} }] }), ['pix']);
});

test('monta com os campos do gateway mais barato e manda o valor para a API escolher', async () => {
  const { checkout, events, dom, configCalls } = make({ methods: ['card', 'pix'], amount: 15090, installments: 3 });
  await checkout.mount('#c');
  assert.equal(configCalls[0], 'https://api.test/v1/checkout/config?amount=15090&installments=3');
  assert.deepEqual(events.find((e) => e[0] === 'ready')[1], { methods: ['card', 'pix'], mode: 'test', cardGateway: 'pagarme' });
  assert.ok(dom.window.document.getElementById('pt-pagarme-number'));
  assert.match(dom.window.document.querySelector('.paytrust-processor').textContent, /Pagar\.me/);
  assert.equal(dom.window.document.querySelectorAll('iframe').length, 0);
});

test('cartão: payload com um token só, do gateway em uso', async () => {
  let payload;
  const { checkout, events, fillPagarme } = make({ createPayment: async (p) => ((payload = p), { id: 'pay_1', method: 'card', status: 'paid' }) });
  await checkout.mount('#c');
  fillPagarme();
  const r = await checkout.confirm({ customer, installments: 3 });
  assert.equal(r.status, 'paid');
  assert.deepEqual(payload, {
    method: 'card',
    customer,
    installments: 3,
    card: { bin: '555555', last4: '4444', brand: 'mastercard', holder_name: 'ANA SOUZA', tokens: { pagarme: { token: 'token_pm' } } },
  });
  assert.ok(events.some((e) => e[0] === 'success'));
});

test('falha técnica: erro aponta o próximo gateway e useNextCardGateway troca e limpa os campos', async () => {
  const { checkout, dom, fillPagarme, events } = make({
    createPayment: async () => ({ id: 'p', method: 'card', status: 'failed', failure_code: 'gateway_error', failure_category: 'technical' }),
  });
  await checkout.mount('#c');
  fillPagarme();
  await assert.rejects(checkout.confirm({ customer }), (e) => e.gateway === 'pagarme' && e.nextCardGateway === 'mercadopago' && /processadores/.test(e.message));
  assert.equal(await checkout.useNextCardGateway(), 'mercadopago');
  assert.equal(checkout.cardGateway, 'mercadopago');
  assert.equal(dom.window.document.getElementById('pt-pagarme-number'), null, 'campos antigos removidos');
  assert.ok(dom.window.document.querySelector('[id^="pt-mp-holder"]'));
  assert.ok(events.some((e) => e[0] === 'card_gateway' && e[1].gateway === 'mercadopago' && e[1].hostedFields));
  await assert.rejects(checkout.useNextCardGateway(), (e) => e.code === 'no_next_card_gateway');
});

test('recusa do banco não oferece outro gateway', async () => {
  const { checkout, fillPagarme } = make({
    createPayment: async () => ({ id: 'p', method: 'card', status: 'declined', failure_code: '51', failure_category: 'insufficient_funds' }),
  });
  await checkout.mount('#c');
  fillPagarme();
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === '51' && /saldo ou limite/.test(e.message) && e.nextCardGateway === null);
});

test('gateway que não gera token também pode trocar para o próximo', async () => {
  const { checkout, fillPagarme } = make({}, CONFIG, { tokenStatus: 503 });
  let called = false;
  checkout.options.createPayment = async () => ((called = true), {});
  await checkout.mount('#c');
  fillPagarme();
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === 'tokenization_failed' && e.nextCardGateway === 'mercadopago');
  assert.equal(called, false);
});

test('cartão inválido não chama o servidor da loja', async () => {
  let called = false;
  const { checkout, fillPagarme } = make({ createPayment: async () => ((called = true), {}) });
  await checkout.mount('#c');
  fillPagarme('4111111111111112');
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === 'invalid_card' && e.nextCardGateway === null);
  assert.equal(called, false);
});

test('se o script do 1º gateway não carrega, monta o próximo', async () => {
  const { checkout, dom, events } = make({}, { ...CONFIG, card: { gateways: ['mercadopago', 'pagarme'] } });
  delete dom.window.MercadoPago;
  // Sem MercadoPago no window, o carregamento do script falha no jsdom (não executa scripts externos).
  const mounting = checkout.mount('#c');
  setTimeout(() => dom.window.document.querySelector('script[src*="mercadopago"]')?.onerror?.(), 5);
  await mounting;
  assert.equal(checkout.cardGateway, 'pagarme');
  assert.ok(events.some((e) => e[0] === 'warning' && e[1].gateway === 'mercadopago'));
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
  const { checkout, navigated, events } = make({
    createPayment: async (p) => ((payload = p), { id: 'pp', method: 'paypal', status: 'requires_action', action_url: 'https://www.sandbox.paypal.com/checkoutnow?token=X' }),
  });
  await checkout.mount('#c');
  checkout.selectMethod('paypal');
  await checkout.confirm({ customer });
  assert.equal(payload.paypal.return_url, 'https://loja.example/checkout');
  assert.deepEqual(navigated, ['https://www.sandbox.paypal.com/checkoutnow?token=X']);
  assert.ok(events.some((e) => e[0] === 'action'));
});

test('sem gateway conectado: erro claro na montagem', async () => {
  const { checkout } = make({}, { mode: 'test', gateways: [] });
  await assert.rejects(checkout.mount('#c'), (e) => e.code === 'no_payment_methods');
});

test('não deixa confirmar duas vezes ao mesmo tempo', async () => {
  let release;
  const { checkout } = make({ methods: ['pix'], createPayment: () => new Promise((r) => (release = () => r({ id: 'p', method: 'pix', status: 'paid' }))) });
  await checkout.mount('#c');
  const first = checkout.confirm({ customer });
  await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === 'busy');
  release();
  await first;
});

const THREE = {
  ...CONFIG,
  card: { gateways: ['pagarme', 'mercadopago', 'pagseguro'] },
  gateways: [...CONFIG.gateways, { gateway: 'pagseguro', public_values: { public_key: 'PS' } }],
};

test('recusa reversível do emissor oferece outro cartão e Pix na própria tela', async () => {
  const { checkout, dom, fillPagarme } = make({
    createPayment: async () => ({ id: 'p', method: 'card', status: 'declined', failure_code: '05', failure_category: 'soft_decline' }),
  });
  await checkout.mount('#c');
  fillPagarme();
  await assert.rejects(checkout.confirm({ customer }), (e) => e.temporary && e.canRetryCard && e.canUsePix);
  const doc = dom.window.document;
  assert.equal(doc.querySelector('.paytrust-recovery-retry').textContent, 'Tentar outro cartão');
  assert.equal(doc.querySelector('.paytrust-recovery-pix').textContent, 'Pagar com Pix');
  doc.querySelector('.paytrust-recovery-pix').click();
  assert.equal(checkout.method, 'pix');
  assert.equal(doc.querySelector('.paytrust-recovery'), null);
});

test('"Tentar outro cartão" só uma vez por pedido', async () => {
  const { checkout, fillPagarme, dom } = make(
    { createPayment: async () => ({ id: 'p', method: 'card', status: 'failed', failure_code: 'x', failure_category: 'technical' }) },
    THREE,
  );
  dom.window.PagSeguro = { encryptCard: () => ({ hasErrors: false, encryptedCard: 'enc' }) };
  await checkout.mount('#c');
  fillPagarme();
  await assert.rejects(checkout.confirm({ customer }), (e) => e.canRetryCard);
  await checkout.useNextCardGateway();
  assert.equal(checkout.cardGateway, 'mercadopago');
  type(dom.window, dom.window.document.querySelector('[id^="pt-mp-holder"]'), 'Ana');
  await assert.rejects(checkout.confirm({ customer }), (e) => e.temporary && !e.canRetryCard && e.nextCardGateway === null);
  assert.equal(dom.window.document.querySelector('.paytrust-recovery-retry'), null);
  assert.ok(dom.window.document.querySelector('.paytrust-recovery-pix'));
});

test('usa o próximo gateway indicado pela API no pagamento recusado', async () => {
  const { checkout, fillPagarme, dom } = make(
    { createPayment: async () => ({ id: 'p', method: 'card', status: 'failed', failure_category: 'technical', retry_allowed: true, next_card_gateway: 'pagseguro', pix_available: true }) },
    THREE,
  );
  dom.window.PagSeguro = { encryptCard: () => ({ hasErrors: false, encryptedCard: 'enc' }) };
  await checkout.mount('#c');
  fillPagarme();
  await assert.rejects(checkout.confirm({ customer }), (e) => e.nextCardGateway === 'pagseguro');
  dom.window.document.querySelector('.paytrust-recovery-retry').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(checkout.cardGateway, 'pagseguro');
  assert.equal(dom.window.document.getElementById('pt-pagseguro-number').value, '', 'cartão limpo');
});

test('contrato da API: card.gateways com public_values e pix.available', () => {
  const cfg = {
    mode: 'test',
    card: { gateways: [{ gateway: 'mercadopago', public_values: { public_key: 'TEST-x' } }, { gateway: 'pagarme', public_values: { public_key: 'pk_test_y' } }] },
    pix: { available: false },
    gateways: [{ gateway: 'mercadopago', public_values: {} }, { gateway: 'pagarme', public_values: {} }],
  };
  assert.deepEqual(cardGatewayOrder(cfg), ['mercadopago', 'pagarme']);
  assert.deepEqual(availableMethods(cfg), ['card']);
});

test('API manda: retry_allowed=false não oferece outro cartão, pix_available=false esconde o Pix', async () => {
  const { checkout, fillPagarme, dom } = make({
    createPayment: async () => ({ id: 'p', method: 'card', status: 'processing', failure_category: 'technical', retry_allowed: false, pix_available: false }),
  });
  await checkout.mount('#c');
  fillPagarme();
  const r = await checkout.confirm({ customer });
  assert.equal(r.status, 'processing');
  const { checkout: c2, fillPagarme: f2, dom: d2 } = make({
    createPayment: async () => ({ id: 'p', method: 'card', status: 'declined', failure_category: 'soft_decline', retry_allowed: false, pix_available: false }),
  });
  await c2.mount('#c');
  f2();
  await assert.rejects(c2.confirm({ customer }), (e) => e.temporary && !e.canRetryCard && !e.canUsePix);
  assert.equal(d2.window.document.querySelector('.paytrust-recovery'), null);
  assert.ok(dom);
});

test('409 da API sobre o pedido vira mensagem e desliga nova tentativa de cartão', async () => {
  const { checkout, fillPagarme, dom } = make({
    createPayment: async () => {
      throw Object.assign(new Error('Conflict'), { code: 'card_retry_limit_reached' });
    },
  });
  await checkout.mount('#c');
  fillPagarme();
  await assert.rejects(checkout.confirm({ customer }), (e) => e.code === 'card_retry_limit_reached' && /Pague com Pix/.test(e.message) && !e.canRetryCard && e.canUsePix);
  assert.equal(dom.window.document.querySelector('.paytrust-recovery-retry'), null);
  assert.ok(dom.window.document.querySelector('.paytrust-recovery-pix'));
});
