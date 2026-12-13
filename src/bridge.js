// Ponte do site da loja com o iframe de cartão. Cria o iframe, confere a origem das mensagens
// e transforma pedidos (tokenize) em Promises.

import { accept, envelope, FromFrame, randomId, ToFrame } from './shared/protocol.js';

export class FrameBridge {
  constructor({ frameUrl, publicKey, window: win = globalThis.window, onChange, onResize, readyTimeoutMs = 20000 }) {
    this.win = win;
    this.frameOrigin = new URL(frameUrl, win.location.href).origin;
    this.channel = randomId();
    this.pending = new Map();
    this.onChange = onChange;
    this.onResize = onResize;

    const iframe = win.document.createElement('iframe');
    const hash = new URLSearchParams({ channel: this.channel, origin: win.location.origin, pk: publicKey });
    iframe.src = `${frameUrl}#${hash}`;
    iframe.title = 'Dados do cartão (ambiente seguro PayTrust)';
    iframe.setAttribute('allow', 'payment');
    iframe.setAttribute('scrolling', 'no');
    iframe.setAttribute('allowtransparency', 'true');
    // O isolamento vem da origem diferente: o site da loja não consegue ler o DOM do frame.
    iframe.style.cssText = 'border:0;width:100%;height:220px;display:block;background:transparent;overflow:hidden;';
    this.iframe = iframe;

    this.ready = new Promise((resolve, reject) => {
      this._resolveReady = resolve;
      this._readyTimer = win.setTimeout(
        () => reject(Object.assign(new Error('O checkout seguro não carregou. Confira frameUrl e a conexão.'), { code: 'frame_timeout' })),
        readyTimeoutMs,
      );
    });
    this.ready.catch(() => {});

    this._listener = (event) => this._onMessage(event);
    win.addEventListener('message', this._listener);
  }

  mount(container) {
    container.append(this.iframe);
    return this.ready;
  }

  _onMessage(event) {
    const msg = accept(event, { channel: this.channel, origin: this.frameOrigin, source: this.iframe.contentWindow });
    if (!msg) return;
    switch (msg.type) {
      case FromFrame.Ready:
        this.win.clearTimeout(this._readyTimer);
        this._setHeight(msg.payload?.height);
        this._resolveReady();
        break;
      case FromFrame.Resize:
        this._setHeight(msg.payload?.height);
        break;
      case FromFrame.Change:
        this.onChange?.(sanitizeChange(msg.payload));
        break;
      case FromFrame.Result: {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          this.win.clearTimeout(p.timer);
          p.resolve(msg.payload);
        }
        break;
      }
      default:
        break;
    }
  }

  _setHeight(h) {
    if (typeof h === 'number' && h > 0 && h < 2000) {
      this.iframe.style.height = `${h}px`;
      this.onResize?.(h);
    }
  }

  post(type, payload) {
    this.iframe.contentWindow?.postMessage(envelope(this.channel, type, payload), this.frameOrigin);
  }

  request(type, payload, timeoutMs = 60000) {
    const id = randomId(8);
    return new Promise((resolve, reject) => {
      const timer = this.win.setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error('O checkout seguro não respondeu.'), { code: 'frame_timeout' }));
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.iframe.contentWindow?.postMessage(envelope(this.channel, type, payload, id), this.frameOrigin);
    });
  }

  tokenize(payload) {
    return this.request(ToFrame.Tokenize, payload);
  }

  destroy() {
    this.win.removeEventListener('message', this._listener);
    this.win.clearTimeout(this._readyTimer);
    for (const p of this.pending.values()) this.win.clearTimeout(p.timer);
    this.pending.clear();
    this.iframe.remove();
  }
}

/** O frame só manda metadados, mas filtramos de novo: o site nunca recebe nada além disso. */
function sanitizeChange(p) {
  return {
    brand: typeof p?.brand === 'string' ? p.brand : null,
    complete: p?.complete === true,
    empty: p?.empty === true,
    errors: Object.fromEntries(
      Object.entries(p?.errors ?? {}).filter(([k, v]) => ['number', 'expiry', 'cvc', 'holder'].includes(k) && typeof v === 'string'),
    ),
  };
}
