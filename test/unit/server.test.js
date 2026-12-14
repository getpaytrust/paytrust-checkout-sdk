import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPayTrustServer, toBrowser, PayTrustApiError } from '../../src/server/index.js';

function fakeFetch(status = 201, body = { id: 'p1', status: 'paid' }) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    return { ok: status < 400, status, text: async () => JSON.stringify(body) };
  };
  f.calls = calls;
  return f;
}

test('exige chave secreta', () => {
  assert.throws(() => createPayTrustServer({ secretKey: 'pk_test_x' }), /chave secreta/);
});

test('valor do pedido vem do servidor; campos extras do navegador são descartados', async () => {
  const fetch = fakeFetch();
  const pt = createPayTrustServer({ secretKey: 'sk_test_abc', apiUrl: 'https://api.test/', fetch });
  await pt.createPayment(
    { method: 'card', amount: 1, capture: false, card: { tokens: { pagarme: { token: 't' } } }, customer: { name: 'A' }, evil: true },
    { amount: 15090, orderId: 'pedido-1', idempotencyKey: 'pedido-1-2' },
  );
  const c = fetch.calls[0];
  assert.equal(c.url, 'https://api.test/v1/payments');
  assert.equal(c.init.headers.Authorization, 'Bearer sk_test_abc');
  assert.equal(c.init.headers['Idempotency-Key'], 'pedido-1-2');
  assert.equal(c.body.order_id, 'pedido-1');
  assert.equal(c.body.amount, 15090);
  assert.equal(c.body.capture, undefined);
  assert.equal(c.body.evil, undefined);
  assert.deepEqual(c.body.card, { tokens: { pagarme: { token: 't' } } });
});

test('exige amount e idempotencyKey', async () => {
  const pt = createPayTrustServer({ secretKey: 'sk_test_abc', fetch: fakeFetch() });
  await assert.rejects(pt.createPayment({ method: 'pix' }, { idempotencyKey: 'x' }), /centavos/);
  await assert.rejects(pt.createPayment({ method: 'pix' }, { amount: 100 }), /idempotencyKey/);
  assert.throws(() => pt.refundPayment('p1', { amount: 100 }), /idempotencyKey/);
});

test('erro da API vira PayTrustApiError com code', async () => {
  const pt = createPayTrustServer({ secretKey: 'sk_test_abc', fetch: fakeFetch(422, { title: 'Recebemos o que parece ser um número de cartão.', code: 'raw_card_number_rejected' }) });
  await assert.rejects(pt.createPayment({ method: 'card' }, { amount: 100, idempotencyKey: 'k' }), (e) => e instanceof PayTrustApiError && e.code === 'raw_card_number_rejected' && e.status === 422);
});

test('toBrowser tira tentativas e metadados internos', () => {
  const out = toBrowser({ id: 'p', status: 'paid', attempts: [{}], gateway_payment_id: 'g', metadata: { a: 1 }, pix: null, retry_allowed: false });
  assert.deepEqual(Object.keys(out).sort(), ['action_url', 'amount', 'currency', 'failure_category', 'failure_code', 'id', 'installments', 'method', 'mode', 'next_card_gateway', 'order_id', 'pix', 'pix_available', 'retry_allowed', 'status']);
  assert.equal(out.attempts, undefined);
});
