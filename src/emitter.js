export class Emitter {
  constructor() {
    this._handlers = new Map();
  }

  on(event, handler) {
    if (!this._handlers.has(event)) this._handlers.set(event, new Set());
    this._handlers.get(event).add(handler);
    return () => this.off(event, handler);
  }

  off(event, handler) {
    this._handlers.get(event)?.delete(handler);
  }

  emit(event, payload) {
    for (const h of this._handlers.get(event) ?? []) {
      try {
        h(payload);
      } catch (err) {
        // Erro no código da loja não pode quebrar o checkout.
        globalThis.console?.error?.('[PayTrust] erro no handler de', event, err);
      }
    }
  }

  removeAllListeners() {
    this._handlers.clear();
  }
}
