// Peças comuns aos adaptadores de gateway.

/** Endereços oficiais. `endpoints` em PayTrust(..., { endpoints }) troca só para testes locais com o simulador. */
export const DEFAULT_ENDPOINTS = Object.freeze({
  pagarme: 'https://api.pagar.me/core/v5',
  mercadopagoScript: 'https://sdk.mercadopago.com/js/v2',
  pagseguroScript: 'https://assets.pagseguro.com.br/checkout-sdk-js/rc/dist/browser/pagseguro.min.js',
});

export class GatewayError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    this.detail = detail;
  }
}

const loading = new Map();

/** Carrega o script oficial do gateway uma vez por página e devolve o global que ele cria. */
export function loadScript(win, src, globalName) {
  if (win[globalName]) return Promise.resolve(win[globalName]);
  if (!loading.has(src)) {
    loading.set(
      src,
      new Promise((resolve, reject) => {
        const s = win.document.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = () => (win[globalName] ? resolve(win[globalName]) : reject(new GatewayError('gateway_unavailable', `O script do gateway não criou ${globalName}.`)));
        s.onerror = () => {
          loading.delete(src);
          reject(new GatewayError('gateway_unavailable', 'Não foi possível carregar o script do gateway.'));
        };
        win.document.head.append(s);
      }),
    );
  }
  return loading.get(src);
}

export async function postJson(fetchImpl, url, body, { timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw new GatewayError('timeout', 'O gateway demorou para responder.');
    throw new GatewayError('network_error', 'Não foi possível falar com o gateway.');
  } finally {
    clearTimeout(timer);
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* corpo vazio */
  }
  return { status: res.status, ok: res.ok, json };
}
