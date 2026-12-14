// Campos de cartão para gateways que NÃO oferecem campos hospedados (Pagar.me e PagBank).
// Ficam na página da loja e o valor vai direto do navegador para o gateway, que devolve o token.
// O SDK nunca envia número, validade ou CVV para a loja nem para a PayTrust.
import { detectBrand, digitsOnly, formatExpiry, formatNumber, parseExpiry, safeSummary, validateCard } from '../shared/card.js';

const FIELDS = [
  { key: 'number', label: 'Número do cartão', autocomplete: 'cc-number', inputmode: 'numeric', placeholder: '0000 0000 0000 0000', maxlength: 23 },
  { key: 'holder', label: 'Nome impresso no cartão', autocomplete: 'cc-name', inputmode: 'text', placeholder: 'Como está no cartão', maxlength: 60 },
  { key: 'expiry', label: 'Validade', autocomplete: 'cc-exp', inputmode: 'numeric', placeholder: 'MM/AA', maxlength: 5 },
  { key: 'cvc', label: 'CVV', autocomplete: 'cc-csc', inputmode: 'numeric', placeholder: '123', maxlength: 4 },
];

export function createPlainFields(doc, container, { onChange, idPrefix = 'pt' }) {
  const form = doc.createElement('div');
  form.className = 'paytrust-fields';
  const inputs = {};
  const errorsEl = {};
  const touched = {};

  for (const f of FIELDS) {
    const wrap = doc.createElement('div');
    wrap.className = `paytrust-field paytrust-field--${f.key}`;
    const label = doc.createElement('label');
    label.htmlFor = `${idPrefix}-${f.key}`;
    label.textContent = f.label;
    const input = doc.createElement('input');
    Object.assign(input, { id: `${idPrefix}-${f.key}`, autocomplete: f.autocomplete, placeholder: f.placeholder, maxLength: f.maxlength, spellcheck: false });
    // Sem atributo name: o campo não vai junto se a loja enviar um <form> por engano.
    input.setAttribute('inputmode', f.inputmode);
    input.setAttribute('data-paytrust-field', f.key);
    if (f.key === 'cvc') input.type = 'password';
    const err = doc.createElement('p');
    err.className = 'paytrust-error';
    err.id = `${idPrefix}-${f.key}-error`;
    err.setAttribute('role', 'alert');
    input.setAttribute('aria-describedby', err.id);
    wrap.append(label, input, err);
    if (f.key === 'number') {
      const badge = doc.createElement('span');
      badge.className = 'paytrust-brand';
      wrap.append(badge);
    }
    form.append(wrap);
    inputs[f.key] = input;
    errorsEl[f.key] = err;
  }
  container.append(form);

  const values = () => ({
    number: digitsOnly(inputs.number.value),
    holder: inputs.holder.value,
    expiry: inputs.expiry.value,
    cvc: digitsOnly(inputs.cvc.value),
  });

  function render(state, all = false) {
    for (const key of Object.keys(inputs)) {
      const msg = all || touched[key] ? state.errors[key] : '';
      errorsEl[key].textContent = msg || '';
      inputs[key].setAttribute('aria-invalid', msg ? 'true' : 'false');
      inputs[key].parentElement.classList.toggle('paytrust-field--invalid', Boolean(msg));
    }
    form.querySelector('.paytrust-brand').textContent = detectBrand(inputs.number.value)?.label ?? '';
  }

  function emit() {
    const state = validateCard(values());
    render(state);
    onChange?.({
      brand: state.brand,
      complete: state.complete,
      empty: state.empty,
      errors: Object.fromEntries(Object.entries(state.errors).filter(([k]) => touched[k])),
    });
  }

  inputs.number.addEventListener('input', () => {
    inputs.number.value = formatNumber(inputs.number.value);
    inputs.cvc.maxLength = detectBrand(inputs.number.value)?.cvc ?? 4;
    emit();
  });
  inputs.expiry.addEventListener('input', (e) => {
    if (!e.inputType?.startsWith('delete')) inputs.expiry.value = formatExpiry(inputs.expiry.value);
    emit();
  });
  inputs.cvc.addEventListener('input', () => {
    inputs.cvc.value = digitsOnly(inputs.cvc.value);
    emit();
  });
  inputs.holder.addEventListener('input', emit);
  for (const [key, input] of Object.entries(inputs)) {
    input.addEventListener('blur', () => {
      touched[key] = true;
      emit();
    });
  }

  return {
    /** Valida e devolve o cartão para a função de tokenização do gateway, ou os erros. */
    read() {
      const v = values();
      const state = validateCard(v);
      for (const k of Object.keys(inputs)) touched[k] = true;
      render(state, true);
      if (!state.complete) return { ok: false, errors: state.errors };
      const exp = parseExpiry(v.expiry);
      return {
        ok: true,
        card: { number: v.number, holder: v.holder.trim(), expMonth: exp.month, expYear: exp.year, cvc: v.cvc, brand: state.brand },
        summary: safeSummary(v.number, v.holder),
      };
    },
    clear() {
      for (const i of Object.values(inputs)) i.value = '';
      for (const k of Object.keys(touched)) delete touched[k];
      emit();
    },
    focus(field = 'number') {
      inputs[field in inputs ? field : 'number'].focus();
    },
    destroy() {
      for (const i of Object.values(inputs)) i.value = '';
      form.remove();
    },
  };
}
