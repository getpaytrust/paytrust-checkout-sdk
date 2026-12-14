// SDK de checkout da PayTrust para o navegador.
//
//   const paytrust = PayTrust('pk_test_...');
//   const checkout = paytrust.checkout({ amount: 15090, createPayment: (payload) => fetch('/pagar', ...).then(r => r.json()) });
//   await checkout.mount('#checkout');
//   checkout.on('success', ...); checkout.on('error', ...);
//   await checkout.confirm({ customer, installments: 3 });
//
// O cartão é digitado nos campos do gateway escolhido pela PayTrust e vira token no próprio gateway.
// A PayTrust (e o servidor da loja) recebem só o token e dados não sensíveis.

import { Checkout, CheckoutError, availableMethods, cardGatewayOrder, cardGatewayEntries } from './checkout.js';
import { DEFAULT_ENDPOINTS } from './gateways/index.js';

/* global __PAYTRUST_API_URL__, __PAYTRUST_VERSION__ */
const DEFAULT_API_URL = typeof __PAYTRUST_API_URL__ !== 'undefined' ? __PAYTRUST_API_URL__ : 'http://localhost:5035';
export const VERSION = typeof __PAYTRUST_VERSION__ !== 'undefined' ? __PAYTRUST_VERSION__ : '0.0.0-dev';

class PayTrustClient {
  constructor(publicKey, options = {}) {
    if (!/^pk_(test|live)_[A-Za-z0-9_-]+$/.test(publicKey ?? '')) {
      throw new CheckoutError('invalid_public_key', 'Use a chave pública (pk_test_... ou pk_live_...). Nunca coloque a chave secreta (sk_) no navegador.');
    }
    this.publicKey = publicKey;
    this.apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, '');
    this.window = options.window ?? globalThis.window;
    this.fetch = options.fetch ?? globalThis.fetch?.bind(globalThis);
    // Só para testes locais com o simulador de gateways. Em produção, use os endereços oficiais.
    this.endpoints = { ...DEFAULT_ENDPOINTS, ...(options.endpoints ?? {}) };
    this._configs = new Map();
  }

  /** GET /v1/checkout/config: gateways conectados, chaves públicas e a ordem dos gateways de cartão por custo. */
  loadConfig({ amount, installments } = {}) {
    const q = new URLSearchParams();
    if (Number.isInteger(amount) && amount > 0) q.set('amount', String(amount));
    if (Number.isInteger(installments) && installments > 0) q.set('installments', String(installments));
    const key = q.toString();
    if (!this._configs.has(key)) {
      const p = this.fetch(`${this.apiUrl}/v1/checkout/config${key ? `?${key}` : ''}`, {
        headers: { 'X-Paytrust-Public-Key': this.publicKey },
        credentials: 'omit',
      }).then(async (res) => {
        if (res.status === 401) throw new CheckoutError('invalid_public_key', 'Chave pública da PayTrust inválida ou revogada.');
        if (!res.ok) throw new CheckoutError('config_unavailable', 'Não foi possível carregar o checkout.');
        return res.json();
      });
      p.catch(() => this._configs.delete(key));
      this._configs.set(key, p);
    }
    return this._configs.get(key);
  }

  checkout(options) {
    return new Checkout(this, options);
  }
}

export function PayTrust(publicKey, options) {
  return new PayTrustClient(publicKey, options);
}

PayTrust.version = VERSION;
export { Checkout, CheckoutError, availableMethods, cardGatewayOrder, cardGatewayEntries };
export default PayTrust;
