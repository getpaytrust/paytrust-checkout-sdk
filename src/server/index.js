// Ajudante para o servidor da loja (Node 18+). Recebe o que o SDK do navegador montou,
// acrescenta o valor do pedido (que nunca deve vir do navegador) e chama a API da PayTrust
// com a chave secreta.

const ALLOWED_FROM_BROWSER = ['method', 'customer', 'installments', 'card', 'pix', 'paypal', 'description', 'metadata'];

export class PayTrustApiError extends Error {
  constructor(status, body) {
    super(body?.title || body?.detail || `PayTrust respondeu ${status}`);
    this.name = 'PayTrustApiError';
    this.status = status;
    this.code = body?.code;
    this.errors = body?.errors;
    this.body = body;
  }
}

export function createPayTrustServer({ secretKey, apiUrl = 'http://localhost:5035', fetch: fetchImpl = globalThis.fetch } = {}) {
  if (!/^sk_(test|live)_/.test(secretKey ?? '')) {
    throw new Error('Informe a chave secreta da PayTrust (sk_test_... ou sk_live_...). Ela fica só no servidor.');
  }
  const base = apiUrl.replace(/\/$/, '');

  async function call(method, path, body, idempotencyKey) {
    const headers = { Authorization: `Bearer ${secretKey}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const res = await fetchImpl(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) throw new PayTrustApiError(res.status, json);
    return json;
  }

  return {
    /**
     * Cria o pagamento a partir do payload do SDK.
     * @param {object} browserPayload o objeto que o SDK passou para createPayment.
     * @param {object} order amount (centavos, do seu banco), orderId (o mesmo em todas as tentativas),
     *   idempotencyKey (uma por tentativa, ex.: `${orderId}-${n}`), e opcionais
     *   items, statementDescriptor, capture, metadata extra.
     */
    async createPayment(browserPayload, { amount, idempotencyKey, orderId, items, statementDescriptor, capture, metadata, description } = {}) {
      if (!Number.isInteger(amount) || amount <= 0) throw new Error('amount precisa ser o valor do pedido em centavos, vindo do seu servidor.');
      if (!idempotencyKey) throw new Error('idempotencyKey é obrigatório (use o id do pedido) para nunca cobrar duas vezes.');
      const clean = Object.fromEntries(Object.entries(browserPayload ?? {}).filter(([k]) => ALLOWED_FROM_BROWSER.includes(k)));
      const body = {
        ...clean,
        amount,
        currency: 'BRL',
        // Mesmo order_id em todas as tentativas do pedido; a API controla a nova tentativa de cartão por ele.
        ...(orderId ? { order_id: String(orderId) } : {}),
        ...(items ? { items } : {}),
        ...(statementDescriptor ? { statement_descriptor: statementDescriptor } : {}),
        ...(capture === undefined ? {} : { capture }),
        ...(description ? { description } : {}),
        metadata: { ...(clean.metadata ?? {}), ...(metadata ?? {}) },
      };
      return call('POST', '/v1/payments', body, idempotencyKey);
    },
    getPayment: (id) => call('GET', `/v1/payments/${encodeURIComponent(id)}`),
    confirmPayment: (id, idempotencyKey) => call('POST', `/v1/payments/${encodeURIComponent(id)}/confirm`, undefined, idempotencyKey ?? `confirm-${id}`),
    capturePayment: (id, { amount, idempotencyKey } = {}) =>
      call('POST', `/v1/payments/${encodeURIComponent(id)}/capture`, amount ? { amount } : {}, idempotencyKey ?? `capture-${id}-${amount ?? 'total'}`),
    cancelPayment: (id, idempotencyKey) => call('POST', `/v1/payments/${encodeURIComponent(id)}/cancel`, undefined, idempotencyKey ?? `cancel-${id}`),
    refundPayment: (id, { amount, idempotencyKey } = {}) => {
      // Estornos parciais repetidos são legítimos, então a chave tem que vir de você (ex.: id da devolução).
      if (!idempotencyKey) throw new Error('idempotencyKey é obrigatório no estorno.');
      return call('POST', `/v1/payments/${encodeURIComponent(id)}/refunds`, amount ? { amount } : {}, idempotencyKey);
    },
  };
}

/** Versão segura do pagamento para devolver ao navegador (sem tentativas internas nem metadados da loja). */
export function toBrowser(payment) {
  if (!payment) return payment;
  const { id, order_id, status, method, amount, currency, installments, pix, action_url, failure_code, failure_category, mode, retry_allowed, next_card_gateway, pix_available } = payment;
  return { id, order_id, status, method, amount, currency, installments, pix, action_url, failure_code, failure_category, mode, retry_allowed, next_card_gateway, pix_available };
}
