// Peças comuns aos tokenizadores. Rodam só dentro do iframe da PayTrust.

/** Endereços oficiais. Em produção o iframe só fala com estes hosts (também travados pelo CSP do frame). */
export const DEFAULT_ENDPOINTS = Object.freeze({
  pagarme: 'https://api.pagar.me/core/v5',
  mercadopago: 'https://api.mercadopago.com',
  pagseguroScript: 'https://assets.pagseguro.com.br/checkout-sdk-js/rc/dist/browser/pagseguro.min.js',
});

export class TokenizeError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'TokenizeError';
    this.code = code;
    this.detail = detail;
  }
}

export async function postJson(fetchImpl, url, body, { signal, headers } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
      credentials: 'omit',
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw new TokenizeError('timeout', 'O gateway demorou para responder.');
    throw new TokenizeError('network_error', 'Não foi possível falar com o gateway.');
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* corpo vazio ou não-JSON */
  }
  return { status: res.status, ok: res.ok, json };
}

export async function getJson(fetchImpl, url, { signal } = {}) {
  const res = await fetchImpl(url, { method: 'GET', signal, credentials: 'omit' });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* ignora */
  }
  return { status: res.status, ok: res.ok, json };
}
