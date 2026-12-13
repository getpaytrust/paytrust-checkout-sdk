// Checkout montado no site da loja: escolha do método, campos de cartão do gateway escolhido, Pix e PayPal.
//
// Cartão (sem PCI para a PayTrust): a API diz qual gateway é o mais barato para esta loja. O SDK mostra
// os campos DESSE gateway (Secure Fields do Mercado Pago, ou campos na página + tokenização direta no
// gateway para Pagar.me e PagBank) e manda para a loja só o token. Como o token vale só naquele
// gateway, não há fallback automático de cartão. Em recusa temporária (instabilidade do gateway ou
// recusa reversível do emissor) o checkout oferece "Tentar outro cartão" (campos do próximo gateway,
// cartão digitado de novo, no máximo uma vez por pedido) e "Pagar com Pix".

import { CARD_GATEWAYS, GatewayError } from './gateways/index.js';
import { Emitter } from './emitter.js';
import { applyAppearance, injectStyles } from './styles.js';

const PIX_GATEWAYS = ['pagarme', 'mercadopago', 'pagseguro'];

const METHOD_LABELS = { card: 'Cartão de crédito', pix: 'Pix', paypal: 'PayPal' };

// Falhas em que o gateway nem chegou a decidir: dá para tentar em outro.
const SWITCHABLE_CODES = new Set(['tokenization_failed', 'gateway_unavailable', 'timeout', 'network_error']);
// Recusas temporárias. Saldo, recusa definitiva e fraude ficam de fora: as bandeiras cobram por retentativa.
const TEMPORARY_CATEGORIES = new Set(['technical', 'soft_decline']);

const DECLINE_MESSAGES = {
  insufficient_funds: 'Pagamento recusado por saldo ou limite insuficiente. Tente outro cartão.',
  hard_decline: 'O banco emissor recusou o pagamento. Use outro cartão ou fale com o banco.',
  soft_decline: 'O banco emissor não aprovou agora. Tente de novo em instantes ou use outro cartão.',
  fraud: 'Pagamento recusado pela análise de segurança. Use outro meio de pagamento.',
  technical: 'Os processadores de pagamento não responderam. Tente de novo em instantes.',
};

export class CheckoutError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'CheckoutError';
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Gateways de cartão na ordem da API (menor custo primeiro), só os que têm chave pública e que a loja permitiu. */
export function cardGatewayOrder(config, allow) {
  const connected = new Map((config?.gateways ?? []).map((g) => [g.gateway, g.public_values ?? {}]));
  const ranked = config?.card?.gateways ?? Object.keys(CARD_GATEWAYS).filter((g) => connected.has(g));
  return ranked.filter((g) => CARD_GATEWAYS[g] && connected.get(g)?.public_key && (!allow || allow.includes(g)));
}

/** Quais métodos a loja pode oferecer, a partir dos gateways conectados em GET /v1/checkout/config. */
export function availableMethods(config, { cardGateways } = {}) {
  const connected = new Map((config?.gateways ?? []).map((g) => [g.gateway, g.public_values ?? {}]));
  const out = [];
  if (cardGatewayOrder(config, cardGateways).length) out.push('card');
  if (PIX_GATEWAYS.some((g) => connected.has(g))) out.push('pix');
  if (connected.has('paypal')) out.push('paypal');
  return out;
}

export class Checkout extends Emitter {
  constructor(client, options = {}) {
    super();
    if (typeof options.createPayment !== 'function') {
      throw new CheckoutError('invalid_options', 'Informe createPayment: a função que manda o pagamento para o servidor da loja.');
    }
    this.client = client;
    this.options = {
      methods: ['card', 'pix', 'paypal'],
      redirect: true,
      maxCardRetries: 1,
      showRecoveryOptions: true,
      pixPollIntervalMs: 3000,
      pixPollTimeoutMs: 15 * 60 * 1000,
      ...options,
    };
    this.win = client.window;
    this.state = { method: null, card: { complete: false, empty: true, brand: null, errors: {} }, busy: false };
    this.cardRetriesUsed = 0;
    this.methods = [];
  }

  get method() {
    return this.state.method;
  }

  async mount(target) {
    const doc = this.win.document;
    const container = typeof target === 'string' ? doc.querySelector(target) : target;
    if (!container) throw new CheckoutError('mount_target_not_found', `Elemento ${target} não encontrado.`);
    if (this.root) throw new CheckoutError('already_mounted', 'Este checkout já está montado.');

    injectStyles(doc);
    const root = doc.createElement('div');
    root.className = 'paytrust-checkout';
    root.setAttribute('aria-live', 'polite');
    applyAppearance(root, this.options.appearance);
    container.append(root);
    this.root = root;

    let config;
    try {
      config = await this.client.loadConfig({ amount: this.options.amount, installments: this.options.installments });
    } catch (err) {
      const error = err instanceof CheckoutError ? err : new CheckoutError('config_unavailable', 'Não foi possível carregar o checkout.');
      root.textContent = error.message;
      this.emit('error', error);
      throw error;
    }
    this.config = config;
    this.mode = config.mode;

    this.cardOrder = cardGatewayOrder(config, this.options.cardGateways);
    this.cardIndex = 0;
    const offered = availableMethods(config, { cardGateways: this.options.cardGateways });
    this.methods = this.options.methods.filter((m) => offered.includes(m));
    if (this.methods.length === 0) {
      const error = new CheckoutError('no_payment_methods', 'Nenhum meio de pagamento disponível. A loja precisa conectar um gateway no painel da PayTrust.');
      root.textContent = error.message;
      this.emit('error', error);
      throw error;
    }

    this._render();
    this.selectMethod(this.options.defaultMethod && this.methods.includes(this.options.defaultMethod) ? this.options.defaultMethod : this.methods[0]);

    if (this.methods.includes('card')) {
      try {
        await this._mountCardGateway();
      } catch (err) {
        // Nenhum gateway de cartão carregou: segue só com os outros métodos.
        this.methods = this.methods.filter((m) => m !== 'card');
        this.tabs.card?.remove();
        this.panels.card?.remove();
        if (this.methods.length === 0) {
          this.emit('error', err);
          throw err;
        }
        this.emit('warning', { code: 'card_unavailable', message: err.message });
        this.selectMethod(this.methods[0]);
      }
    }
    this.emit('ready', { methods: [...this.methods], mode: this.mode, cardGateway: this.cardGateway ?? null });
    return this;
  }

  _render() {
    const doc = this.win.document;
    const root = this.root;
    root.textContent = '';

    if (this.mode === 'test') {
      const badge = doc.createElement('p');
      badge.className = 'paytrust-test-badge';
      badge.textContent = 'Modo teste: nenhuma cobrança real será feita.';
      root.append(badge);
    }

    this.tabs = {};
    if (this.methods.length > 1) {
      const list = doc.createElement('div');
      list.className = 'paytrust-methods';
      list.setAttribute('role', 'radiogroup');
      list.setAttribute('aria-label', 'Forma de pagamento');
      for (const m of this.methods) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'paytrust-method';
        b.dataset.method = m;
        b.setAttribute('role', 'radio');
        b.textContent = METHOD_LABELS[m];
        b.addEventListener('click', () => this.selectMethod(m));
        list.append(b);
        this.tabs[m] = b;
      }
      root.append(list);
    }

    this.panels = {};
    for (const m of this.methods) {
      const panel = doc.createElement('div');
      panel.className = `paytrust-panel paytrust-panel--${m}`;
      panel.dataset.method = m;
      this.panels[m] = panel;
      root.append(panel);
    }

    if (this.panels.card) {
      this.cardPanel = this.panels.card;
      this.cardFields = doc.createElement('div');
      this.cardNote = doc.createElement('p');
      this.cardNote.className = 'paytrust-hint paytrust-processor';
      this.cardPanel.append(this.cardFields, this.cardNote);
    }
    if (this.panels.pix) {
      const p = doc.createElement('p');
      p.className = 'paytrust-hint';
      p.textContent = 'Ao confirmar, mostramos o QR Code e o código copia e cola. A aprovação é imediata.';
      this.panels.pix.append(p);
    }
    if (this.panels.paypal) {
      const p = doc.createElement('p');
      p.className = 'paytrust-hint';
      p.textContent = 'Ao confirmar, você vai para o PayPal para aprovar o pagamento e volta para a loja.';
      this.panels.paypal.append(p);
    }
  }

  selectMethod(method) {
    if (!this.methods.includes(method)) throw new CheckoutError('method_unavailable', `Método ${method} indisponível nesta loja.`);
    if (this.state.busy) return;
    this.state.method = method;
    for (const [m, panel] of Object.entries(this.panels)) panel.hidden = m !== method;
    for (const [m, tab] of Object.entries(this.tabs)) tab.setAttribute('aria-checked', String(m === method));
    this.emit('method_change', { method });
  }

  /** Gateway de cartão em uso (o token só vale nele). */
  get cardGateway() {
    return this.cardOrder?.[this.cardIndex];
  }

  /** Há outro gateway de cartão e ainda sobra tentativa neste pedido? */
  get hasNextCardGateway() {
    return Boolean(this.cardOrder && this.cardIndex + 1 < this.cardOrder.length && this.cardRetriesUsed < this.options.maxCardRetries);
  }

  async _mountCardGateway() {
    let lastErr;
    while (this.cardIndex < this.cardOrder.length) {
      const id = this.cardOrder[this.cardIndex];
      this.cardAdapter?.destroy();
      this.cardAdapter = null;
      this.cardFields.textContent = '';
      this.state.card = { complete: false, empty: true, brand: null, errors: {} };
      const publicValues = this.config.gateways.find((g) => g.gateway === id)?.public_values ?? {};
      try {
        this.cardAdapter = await CARD_GATEWAYS[id].mount({
          container: this.cardFields,
          publicValues,
          endpoints: this.client.endpoints,
          fetch: this.client.fetch,
          window: this.win,
          document: this.win.document,
          onChange: (s) => {
            this.state.card = s;
            this.emit('change', { method: 'card', gateway: id, ...s });
          },
        });
        this.cardNote.textContent = `Cartão processado com segurança por ${CARD_GATEWAYS[id].label}.`;
        this.emit('card_gateway', { gateway: id, hostedFields: CARD_GATEWAYS[id].hostedFields });
        return id;
      } catch (err) {
        lastErr = err;
        this.emit('warning', { code: 'card_gateway_unavailable', gateway: id, message: err.message });
        this.cardIndex++;
      }
    }
    throw new CheckoutError('card_unavailable', lastErr?.message ?? 'Nenhum gateway de cartão disponível.');
  }

  /**
   * "Tentar outro cartão": troca os campos para o próximo gateway (o que a API indicou no pagamento
   * recusado, ou o seguinte na ordem de custo) e descarta o cartão digitado. Só depois de uma recusa
   * temporária (error.canRetryCard) e no máximo `maxCardRetries` vez(es) por checkout/pedido.
   */
  async useNextCardGateway(preferred) {
    if (!this.hasNextCardGateway) throw new CheckoutError('no_next_card_gateway', 'Não há outro processador de cartão disponível.');
    if (this.state.busy) throw new CheckoutError('busy', 'Já existe um pagamento em andamento.');
    this.cardRetriesUsed++;
    const target = preferred ?? this._nextHint;
    const idx = target ? this.cardOrder.indexOf(target) : -1;
    this.cardIndex = idx > this.cardIndex ? idx : this.cardIndex + 1;
    this._nextHint = null;
    this._clearRecovery();
    const id = await this._mountCardGateway();
    this.selectMethod('card');
    this.emit('retry_card', { gateway: id });
    return id;
  }

  _nextCardGatewayFor(payment) {
    if (!this.hasNextCardGateway) return null;
    const hinted = payment?.next_card_gateway;
    if (hinted && this.cardOrder.indexOf(hinted) > this.cardIndex) return hinted;
    return this.cardOrder[this.cardIndex + 1];
  }

  _clearRecovery() {
    this.recoveryBox?.remove();
    this.recoveryBox = null;
  }

  /** Opções depois de uma recusa: "Tentar outro cartão" (se permitido) e "Pagar com Pix" (se a loja tiver Pix). */
  _renderRecovery(error) {
    this._clearRecovery();
    if (!this.options.showRecoveryOptions || !this.root) return;
    const canPix = this.methods.includes('pix');
    if (!error.canRetryCard && !canPix) return;
    const doc = this.win.document;
    const box = doc.createElement('div');
    box.className = 'paytrust-recovery';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Outras formas de concluir o pagamento');
    const msg = doc.createElement('p');
    msg.className = 'paytrust-recovery-message';
    msg.textContent = error.message;
    box.append(msg);
    const actions = doc.createElement('div');
    actions.className = 'paytrust-recovery-actions';
    if (error.canRetryCard) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'paytrust-recovery-retry';
      b.textContent = 'Tentar outro cartão';
      b.addEventListener('click', () => this.useNextCardGateway().catch((e) => this.emit('error', e)));
      actions.append(b);
    }
    if (canPix) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'paytrust-recovery-pix';
      b.textContent = 'Pagar com Pix';
      b.addEventListener('click', () => {
        this._clearRecovery();
        this.selectMethod('pix');
      });
      actions.append(b);
    }
    box.append(actions);
    this.root.append(box);
    this.recoveryBox = box;
  }

  focus(field = 'number') {
    this.cardAdapter?.focus(field);
  }

  clear() {
    this.cardAdapter?.clear();
  }

  /**
   * Confirma o pagamento.
   * @param {object} params customer (name, email, document, phone), installments, description, metadata.
   * @returns {Promise<{status: string, payment: object}>} Resolve em sucesso, Pix gerado ou redirecionamento; rejeita com CheckoutError.
   */
  async confirm(params = {}) {
    if (!this.root) throw new CheckoutError('not_mounted', 'Chame mount() antes de confirm().');
    if (this.state.busy) throw new CheckoutError('busy', 'Já existe um pagamento em andamento.');
    const method = params.method ?? this.state.method;
    if (!this.methods.includes(method)) throw new CheckoutError('method_unavailable', `Método ${method} indisponível nesta loja.`);

    this._setBusy(true);
    this._clearRecovery();
    try {
      const payload = await this._buildPayload(method, params);
      let payment;
      try {
        payment = await this.options.createPayment(payload);
      } catch (err) {
        throw new CheckoutError(err?.code ?? 'create_payment_failed', err?.message || 'O servidor da loja não conseguiu criar o pagamento.', { cause: err });
      }
      if (!payment || typeof payment !== 'object' || !payment.status) {
        throw new CheckoutError('invalid_payment_response', 'createPayment precisa devolver o pagamento retornado pela API da PayTrust.');
      }
      return await this._handlePayment(payment);
    } catch (err) {
      const error = err instanceof CheckoutError ? err : new CheckoutError('unexpected_error', err?.message || 'Erro inesperado.', { cause: err });
      if (method === 'card') {
        error.gateway = this.cardGateway;
        error.temporary = SWITCHABLE_CODES.has(error.code) || TEMPORARY_CATEGORIES.has(error.category);
        error.nextCardGateway = error.temporary ? this._nextCardGatewayFor(error.payment) : null;
        error.canRetryCard = Boolean(error.nextCardGateway);
        this._nextHint = error.nextCardGateway;
        if (error.code !== 'invalid_card') this._renderRecovery(error);
      }
      error.canUsePix = this.methods.includes('pix') && method !== 'pix';
      this.emit('error', error);
      throw error;
    } finally {
      this._setBusy(false);
    }
  }

  async _buildPayload(method, params) {
    const base = {
      method,
      customer: params.customer,
      ...(params.description ? { description: params.description } : {}),
      ...(params.metadata ? { metadata: params.metadata } : {}),
    };
    if (method === 'card') {
      const gateway = this.cardGateway;
      let result;
      try {
        result = await this.cardAdapter.tokenize({ customer: { document: params.customer?.document } });
      } catch (err) {
        throw new CheckoutError(err instanceof GatewayError ? err.code : 'tokenization_failed', err?.message || 'Não foi possível processar o cartão.', {
          fields: err?.fields,
        });
      }
      const { token, ...summary } = result;
      const card = Object.fromEntries(Object.entries(summary).filter(([, v]) => v !== undefined && v !== null && v !== ''));
      return { ...base, installments: params.installments ?? 1, card: { ...card, tokens: { [gateway]: token } } };
    }
    if (method === 'pix') {
      return { ...base, pix: params.pix ?? {} };
    }
    const loc = this.win.location;
    return {
      ...base,
      paypal: {
        return_url: params.paypal?.return_url ?? this.options.paypal?.returnUrl ?? loc.href,
        cancel_url: params.paypal?.cancel_url ?? this.options.paypal?.cancelUrl ?? loc.href,
      },
    };
  }

  async _handlePayment(payment) {
    switch (payment.status) {
      case 'paid':
      case 'authorized':
        this.emit('success', { payment });
        return { status: payment.status, payment };
      case 'pending':
        if (payment.method === 'pix' && payment.pix) {
          this._renderPix(payment.pix);
          this.emit('pending', { payment, pix: payment.pix });
          this._pollPix(payment);
          return { status: 'pending', payment };
        }
        this.emit('pending', { payment });
        return { status: 'pending', payment };
      case 'requires_action':
        this.emit('action', { payment, url: payment.action_url });
        if (this.options.redirect && payment.action_url) (this.options.navigate ?? ((u) => this.win.location.assign(u)))(payment.action_url);
        return { status: 'requires_action', payment };
      case 'processing':
        this.emit('processing', { payment });
        return { status: 'processing', payment };
      default: {
        const category = payment.failure_category;
        throw new CheckoutError(payment.failure_code || `payment_${payment.status}`, DECLINE_MESSAGES[category] ?? 'Pagamento não aprovado. Tente outro meio de pagamento.', {
          payment,
          category,
        });
      }
    }
  }

  _renderPix(pix) {
    const doc = this.win.document;
    const panel = this.panels.pix;
    panel.textContent = '';
    const box = doc.createElement('div');
    box.className = 'paytrust-pix';
    if (pix.qr_code_base64 || pix.qr_code_url) {
      const img = doc.createElement('img');
      img.alt = 'QR Code Pix';
      img.width = 220;
      img.height = 220;
      img.onerror = () => img.remove(); // QR indisponível: fica o copia e cola
      img.src = pix.qr_code_base64 ? `data:image/png;base64,${pix.qr_code_base64}` : pix.qr_code_url;
      box.append(img);
    }
    const label = doc.createElement('label');
    label.textContent = 'Pix copia e cola';
    const code = doc.createElement('textarea');
    code.readOnly = true;
    code.value = pix.qr_code;
    code.rows = 3;
    label.append(code);
    const copy = doc.createElement('button');
    copy.type = 'button';
    copy.className = 'paytrust-copy';
    copy.textContent = 'Copiar código';
    copy.addEventListener('click', async () => {
      try {
        await this.win.navigator.clipboard.writeText(pix.qr_code);
        copy.textContent = 'Copiado';
      } catch {
        code.select();
      }
    });
    box.append(label, copy);
    if (pix.expires_at) {
      const exp = doc.createElement('p');
      exp.className = 'paytrust-hint';
      exp.textContent = `Válido até ${new Date(pix.expires_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}.`;
      box.append(exp);
    }
    panel.append(box);
  }

  _pollPix(payment) {
    const getPayment = this.options.getPayment;
    if (typeof getPayment !== 'function') return;
    const started = Date.now();
    const tick = async () => {
      if (!this.root) return;
      if (Date.now() - started > this.options.pixPollTimeoutMs) return;
      try {
        const current = await getPayment(payment.id);
        if (current?.status === 'paid') {
          this.emit('success', { payment: current });
          return;
        }
        if (current && ['canceled', 'failed', 'declined'].includes(current.status)) {
          this.emit('error', new CheckoutError('pix_expired', 'O Pix expirou ou foi cancelado. Gere um novo.', { payment: current }));
          return;
        }
      } catch {
        /* rede instável: tenta de novo no próximo ciclo */
      }
      this._pollTimer = this.win.setTimeout(tick, this.options.pixPollIntervalMs);
    };
    this._pollTimer = this.win.setTimeout(tick, this.options.pixPollIntervalMs);
  }

  _setBusy(busy) {
    this.state.busy = busy;
    this.root?.classList.toggle('paytrust-checkout--busy', busy);
    for (const tab of Object.values(this.tabs ?? {})) tab.disabled = busy;
  }

  destroy() {
    this.win.clearTimeout(this._pollTimer);
    this.cardAdapter?.destroy();
    this.root?.remove();
    this.root = null;
    this.removeAllListeners();
  }
}
