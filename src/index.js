// SDK de checkout da PayTrust para o navegador.
//
//   const paytrust = PayTrust('pk_test_...');
//   const checkout = paytrust.checkout({ createPayment: (payload) => fetch('/pagar', ...).then(r => r.json()) });
//   await checkout.mount('#checkout');
//   checkout.on('success', ...); checkout.on('error', ...);
//   await checkout.confirm({ customer, installments: 3 });

import { Checkout, CheckoutError, availableMethods } from './checkout.js';

/* global __PAYTRUST_API_URL__, __PAYTRUST_FRAME_URL__, __PAYTRUST_VERSION__ */
const DEFAULT_API_URL = typeof __PAYTRUST_API_URL__ !== 'undefined' ? __PAYTRUST_API_URL__ : 'http://localhost:5035';
const DEFAULT_FRAME_URL = typeof __PAYTRUST_FRAME_URL__ !== 'undefined' ? __PAYTRUST_FRAME_URL__ : 'http://localhost:4400/frame/v1/index.html';
export const VERSION = typeof __PAYTRUST_VERSION__ !== 'undefined' ? __PAYTRUST_VERSION__ : '0.0.0-dev';

class PayTrustClient {
  constructor(publicKey, options = {}) {
    if (!/^pk_(test|live)_[A-Za-z0-9_-]+$/.test(publicKey ?? '')) {
      throw new CheckoutError('invalid_public_key', 'Use a chave pública (pk_test_... ou pk_live_...). Nunca coloque a chave secreta (sk_) no navegador.');
    }
    this.publicKey = publicKey;
    this.apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, '');
    this.frameUrl = options.frameUrl ?? DEFAULT_FRAME_URL;
    this.window = options.window ?? globalThis.window;
    this._fetch = options.fetch ?? globalThis.fetch?.bind(globalThis);
    this.Bridge = options.Bridge; // só para testes
    this._config = null;
  }

  /** GET /v1/checkout/config: gateways conectados e chaves públicas. Cacheado por instância. */
  loadConfig() {
    if (!this._config) {
      this._config = this._fetch(`${this.apiUrl}/v1/checkout/config`, {
        headers: { 'X-Paytrust-Public-Key': this.publicKey },
        credentials: 'omit',
      }).then(async (res) => {
        if (res.status === 401) throw new CheckoutError('invalid_public_key', 'Chave pública da PayTrust inválida ou revogada.');
        if (!res.ok) throw new CheckoutError('config_unavailable', 'Não foi possível carregar o checkout.');
        return res.json();
      });
      this._config.catch(() => {
        this._config = null;
      });
    }
    return this._config;
  }

  checkout(options) {
    return new Checkout(this, options);
  }
}

export function PayTrust(publicKey, options) {
  return new PayTrustClient(publicKey, options);
}

PayTrust.version = VERSION;
export { Checkout, CheckoutError, availableMethods };
export default PayTrust;
