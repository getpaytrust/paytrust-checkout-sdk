// Aplicação que roda DENTRO do iframe servido pela PayTrust.
// É o único lugar onde o número do cartão e o CVV existem. Daqui eles só saem direto para os
// gateways (HTTPS, hosts fixos e travados pelo CSP). Para o site da loja vão apenas bandeira,
// BIN, últimos 4, nome do titular e os tokens.

import { accept, envelope, FromFrame, sanitizeStyle, ToFrame } from '../shared/protocol.js';
import { digitsOnly, formatExpiry, formatNumber, detectBrand, parseExpiry, safeSummary, validateCard } from '../shared/card.js';
import { tokenizeAll } from './tokenizers/index.js';
import { DEFAULT_ENDPOINTS } from './tokenizers/common.js';

/* global __PAYTRUST_ALLOW_OVERRIDES__ */
const ALLOW_OVERRIDES = typeof __PAYTRUST_ALLOW_OVERRIDES__ !== 'undefined' && __PAYTRUST_ALLOW_OVERRIDES__;

function readHostConfig(doc) {
  // Configuração escrita por quem hospeda o frame (deploy da PayTrust), nunca pelo site da loja.
  try {
    return JSON.parse(doc.getElementById('paytrust-frame-config')?.textContent || '{}');
  } catch {
    return {};
  }
}

function readParams(loc) {
  const p = new URLSearchParams(loc.hash.slice(1));
  return { channel: p.get('channel'), origin: p.get('origin'), pk: p.get('pk') };
}

function isOrigin(value) {
  try {
    const u = new URL(value);
    return u.origin === value && (u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

const FIELDS = [
  { key: 'number', label: 'Número do cartão', autocomplete: 'cc-number', inputmode: 'numeric', placeholder: '0000 0000 0000 0000', maxlength: 23 },
  { key: 'holder', label: 'Nome impresso no cartão', autocomplete: 'cc-name', inputmode: 'text', placeholder: 'Como está no cartão', maxlength: 60 },
  { key: 'expiry', label: 'Validade', autocomplete: 'cc-exp', inputmode: 'numeric', placeholder: 'MM/AA', maxlength: 5 },
  { key: 'cvc', label: 'CVV', autocomplete: 'cc-csc', inputmode: 'numeric', placeholder: '123', maxlength: 4 },
];

export function startFrame({ window: win = globalThis.window, fetch: fetchImpl = globalThis.fetch?.bind(globalThis), parent: parentWin } = {}) {
  const doc = win.document;
  const host = readHostConfig(doc);
  const { channel, origin, pk } = readParams(win.location);

  // Na mesma origem do site, a loja conseguiria ler os campos: recusamos.
  if (!channel || !isOrigin(origin) || origin === win.location.origin || !/^pk_(test|live)_/.test(pk || '')) {
    doc.body.textContent = 'Checkout PayTrust: parâmetros inválidos.';
    return null;
  }

  const apiUrl = String(host.apiUrl || '').replace(/\/$/, '');
  const endpoints = { ...DEFAULT_ENDPOINTS, ...(ALLOW_OVERRIDES ? host.endpoints : {}) };
  const parent = parentWin ?? win.parent;
  const send = (type, payload, id) => parent.postMessage(envelope(channel, type, payload, id), origin);

  // Estado sensível: só nesta closure, nunca no DOM fora dos inputs, nunca em mensagens.
  const inputs = {};
  const errorsEl = {};
  const touched = {};
  let configPromise = null;
  let busy = false;

  const form = doc.createElement('form');
  form.className = 'pt-form';
  form.noValidate = true;
  form.setAttribute('autocomplete', 'on');
  form.addEventListener('submit', (e) => e.preventDefault());

  for (const f of FIELDS) {
    const wrap = doc.createElement('div');
    wrap.className = `pt-field pt-field--${f.key}`;
    const label = doc.createElement('label');
    label.htmlFor = `pt-${f.key}`;
    label.textContent = f.label;
    const input = doc.createElement('input');
    Object.assign(input, { id: `pt-${f.key}`, name: f.autocomplete, autocomplete: f.autocomplete, placeholder: f.placeholder, maxLength: f.maxlength, spellcheck: false });
    input.setAttribute('inputmode', f.inputmode);
    input.setAttribute('aria-describedby', `pt-${f.key}-error`);
    if (f.key === 'cvc') input.type = 'password';
    const err = doc.createElement('p');
    err.className = 'pt-error';
    err.id = `pt-${f.key}-error`;
    err.setAttribute('role', 'alert');
    wrap.append(label, input, err);
    if (f.key === 'number') {
      const badge = doc.createElement('span');
      badge.className = 'pt-brand';
      badge.setAttribute('aria-live', 'polite');
      wrap.append(badge);
    }
    form.append(wrap);
    inputs[f.key] = input;
    errorsEl[f.key] = err;
  }
  doc.body.append(form);

  const values = () => ({
    number: digitsOnly(inputs.number.value),
    holder: inputs.holder.value,
    expiry: inputs.expiry.value,
    cvc: digitsOnly(inputs.cvc.value),
  });

  function render(state, showAll = false) {
    for (const key of Object.keys(inputs)) {
      const msg = showAll || touched[key] ? state.errors[key] : '';
      errorsEl[key].textContent = msg || '';
      inputs[key].setAttribute('aria-invalid', msg ? 'true' : 'false');
      inputs[key].parentElement.classList.toggle('pt-field--invalid', Boolean(msg));
    }
    const badge = form.querySelector('.pt-brand');
    badge.textContent = state.brand ? detectBrand(inputs.number.value)?.label ?? '' : '';
  }

  function emitChange() {
    const state = validateCard(values());
    render(state);
    send(FromFrame.Change, {
      brand: state.brand,
      complete: state.complete,
      empty: state.empty,
      // Só os campos já visitados, para a loja não mostrar erro antes da hora.
      errors: Object.fromEntries(Object.entries(state.errors).filter(([k]) => touched[k])),
    });
  }

  inputs.number.addEventListener('input', () => {
    const brand = detectBrand(inputs.number.value);
    inputs.number.value = formatNumber(inputs.number.value);
    inputs.cvc.maxLength = brand?.cvc ?? 4;
    emitChange();
  });
  inputs.expiry.addEventListener('input', (e) => {
    if (e.inputType?.startsWith('delete')) return emitChange();
    inputs.expiry.value = formatExpiry(inputs.expiry.value);
    emitChange();
  });
  inputs.cvc.addEventListener('input', () => {
    inputs.cvc.value = digitsOnly(inputs.cvc.value);
    emitChange();
  });
  inputs.holder.addEventListener('input', emitChange);
  for (const [key, input] of Object.entries(inputs)) {
    input.addEventListener('blur', () => {
      touched[key] = true;
      emitChange();
    });
  }

  function loadConfig() {
    if (!configPromise) {
      configPromise = fetchImpl(`${apiUrl}/v1/checkout/config`, {
        headers: { 'X-Paytrust-Public-Key': pk },
        credentials: 'omit',
      }).then(async (res) => {
        if (!res.ok) throw Object.assign(new Error('config'), { status: res.status });
        return res.json();
      });
      configPromise.catch(() => {
        configPromise = null;
      });
    }
    return configPromise;
  }

  const loadedScripts = new Map();
  function loadScript(src, globalName) {
    if (win[globalName]) return Promise.resolve(win[globalName]);
    if (!loadedScripts.has(src)) {
      loadedScripts.set(
        src,
        new Promise((resolve, reject) => {
          const s = doc.createElement('script');
          s.src = src;
          s.async = true;
          s.onload = () => resolve(win[globalName]);
          s.onerror = () => {
            loadedScripts.delete(src);
            reject(new Error(`script ${src}`));
          };
          doc.head.append(s);
        }),
      );
    }
    return loadedScripts.get(src);
  }

  async function tokenize(payload) {
    const v = values();
    const state = validateCard(v);
    for (const k of Object.keys(inputs)) touched[k] = true;
    render(state, true);
    if (!state.complete) {
      return { ok: false, error: { code: 'invalid_card', message: 'Confira os dados do cartão.', fields: state.errors } };
    }

    let config;
    try {
      config = await loadConfig();
    } catch (err) {
      return {
        ok: false,
        error: err.status === 401
          ? { code: 'invalid_public_key', message: 'Chave pública da PayTrust inválida ou revogada.' }
          : { code: 'config_unavailable', message: 'Não foi possível carregar o checkout. Tente de novo.' },
      };
    }

    const exp = parseExpiry(v.expiry);
    const card = {
      number: v.number,
      holder: v.holder.trim(),
      expMonth: exp.month,
      expYear: exp.year,
      cvc: v.cvc,
      brand: state.brand,
    };

    const { tokens, failures, attempted } = await tokenizeAll({
      gateways: config.gateways ?? [],
      card,
      customer: { document: payload?.customer?.document },
      endpoints,
      fetch: fetchImpl,
      loadScript,
    });

    if (attempted.length === 0) {
      return { ok: false, error: { code: 'no_card_gateway', message: 'A loja não tem gateway de cartão conectado.' } };
    }
    if (Object.keys(tokens).length === 0) {
      const first = Object.values(failures)[0];
      return {
        ok: false,
        error: {
          code: Object.values(failures).every((f) => f.code === 'card_rejected') ? 'card_rejected' : 'tokenization_failed',
          message: first?.message ?? 'Não foi possível processar o cartão.',
          failures,
        },
      };
    }

    return { ok: true, card: { ...safeSummary(card.number, card.holder), tokens }, failures };
  }

  function applyStyle(style) {
    const s = sanitizeStyle(style);
    const map = {
      color: '--pt-text',
      fontFamily: '--pt-font',
      fontSize: '--pt-font-size',
      fontWeight: '--pt-font-weight',
      letterSpacing: '--pt-letter-spacing',
      lineHeight: '--pt-line-height',
      backgroundColor: '--pt-bg',
      borderColor: '--pt-border',
      borderRadius: '--pt-radius',
      borderWidth: '--pt-border-width',
      padding: '--pt-padding',
      placeholderColor: '--pt-placeholder',
      labelColor: '--pt-label',
      errorColor: '--pt-error',
      focusColor: '--pt-focus',
    };
    for (const [k, v] of Object.entries(s)) doc.documentElement.style.setProperty(map[k], v);
  }

  win.addEventListener('message', async (event) => {
    const msg = accept(event, { channel, origin, source: parent });
    if (!msg) return;
    switch (msg.type) {
      case ToFrame.Style:
        applyStyle(msg.payload);
        break;
      case ToFrame.Focus:
        inputs[msg.payload?.field in inputs ? msg.payload.field : 'number'].focus();
        break;
      case ToFrame.Clear:
        for (const i of Object.values(inputs)) i.value = '';
        for (const k of Object.keys(touched)) delete touched[k];
        emitChange();
        break;
      case ToFrame.Tokenize: {
        if (busy) return send(FromFrame.Result, { ok: false, error: { code: 'busy', message: 'Pagamento em andamento.' } }, msg.id);
        busy = true;
        form.setAttribute('aria-busy', 'true');
        try {
          send(FromFrame.Result, await tokenize(msg.payload), msg.id);
        } catch {
          send(FromFrame.Result, { ok: false, error: { code: 'unexpected_error', message: 'Erro inesperado no checkout.' } }, msg.id);
        } finally {
          busy = false;
          form.removeAttribute('aria-busy');
        }
        break;
      }
      default:
        break;
    }
  });

  if (typeof win.ResizeObserver === 'function') {
    new win.ResizeObserver(() => send(FromFrame.Resize, { height: Math.ceil(doc.documentElement.scrollHeight) })).observe(doc.body);
  }

  // Pré-carrega a configuração para o envio ficar rápido.
  loadConfig().catch(() => {});
  send(FromFrame.Ready, { height: Math.ceil(doc.documentElement.scrollHeight) });
  return { tokenize, inputs };
}

if (typeof window !== 'undefined' && window.document?.getElementById('paytrust-frame-config')) {
  startFrame();
}
