import { JSDOM } from 'jsdom';

export function makeDom(url = 'https://loja.example/checkout') {
  return new JSDOM('<!doctype html><html><head></head><body><div id="c"></div></body></html>', { url });
}

export function type(win, el, value) {
  el.value = value;
  el.dispatchEvent(new win.Event('input'));
  el.dispatchEvent(new win.Event('blur'));
}

export function fakeFetch(routes) {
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

/** Imita o Secure Fields do Mercado Pago: campos que a página não consegue ler, token via createCardToken. */
export function fakeMercadoPago({ token = { id: 'mp_tok', first_six_digits: '411111', last_four_digits: '1111' }, fail } = {}) {
  const created = [];
  const handlers = {};
  function MercadoPago(pk, opts) {
    created.push({ pk, opts });
    return {
      fields: {
        create(type) {
          return {
            mount() {
              return this;
            },
            on(evt, cb) {
              handlers[`${type}:${evt}`] = cb;
              return this;
            },
            unmount() {},
          };
        },
        async createCardToken(data) {
          MercadoPago.lastTokenRequest = data;
          if (fail) throw fail;
          return token;
        },
      },
      async getPaymentMethods({ bin }) {
        return { results: [{ id: bin.startsWith('4') ? 'visa' : 'master', payment_type_id: 'credit_card', issuer: { id: 25 } }] };
      },
    };
  }
  MercadoPago.created = created;
  MercadoPago.handlers = handlers;
  return MercadoPago;
}
