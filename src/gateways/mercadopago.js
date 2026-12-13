import { GatewayError, loadScript } from './common.js';

const MP_TO_BRAND = { master: 'mastercard', debmaster: 'mastercard', visa: 'visa', debvisa: 'visa', amex: 'amex', elo: 'elo', debelo: 'elo', hipercard: 'hipercard', diners: 'diners' };

/**
 * Mercado Pago com Secure Fields: número, validade e CVV ficam em iframes do próprio Mercado Pago.
 * Nem a página da loja nem o SDK da PayTrust têm acesso a esses valores. O nome do titular é um
 * campo comum. Token de uso único, válido por 7 dias.
 */
export const mercadopago = {
  id: 'mercadopago',
  label: 'Mercado Pago',
  hostedFields: true,
  async mount({ container, publicValues, endpoints, window: win, document: doc, onChange }) {
    const MercadoPago = await loadScript(win, endpoints.mercadopagoScript, 'MercadoPago');
    const mp = new MercadoPago(publicValues.public_key, { locale: 'pt-BR' });

    const root = doc.createElement('div');
    root.className = 'paytrust-fields paytrust-fields--hosted';
    const uid = Math.random().toString(36).slice(2, 8);
    const slot = (key, label) => {
      const wrap = doc.createElement('div');
      wrap.className = `paytrust-field paytrust-field--${key}`;
      const l = doc.createElement('label');
      l.textContent = label;
      const box = doc.createElement('div');
      box.className = 'paytrust-hosted';
      box.id = `pt-mp-${key}-${uid}`;
      const err = doc.createElement('p');
      err.className = 'paytrust-error';
      err.setAttribute('role', 'alert');
      wrap.append(l, box, err);
      root.append(wrap);
      return { box, err, wrap, label: l };
    };
    const number = slot('number', 'Número do cartão');
    const holderWrap = doc.createElement('div');
    holderWrap.className = 'paytrust-field paytrust-field--holder';
    const holderLabel = doc.createElement('label');
    holderLabel.textContent = 'Nome impresso no cartão';
    const holder = doc.createElement('input');
    Object.assign(holder, { id: `pt-mp-holder-${uid}`, autocomplete: 'cc-name', placeholder: 'Como está no cartão', maxLength: 60 });
    holderLabel.htmlFor = holder.id;
    const holderErr = doc.createElement('p');
    holderErr.className = 'paytrust-error';
    holderWrap.append(holderLabel, holder, holderErr);
    root.append(holderWrap);
    const expiry = slot('expiry', 'Validade');
    const cvc = slot('cvc', 'CVV');
    container.append(root);

    const state = { bin: null, paymentMethodId: null, issuerId: null, valid: { number: false, expiry: false, cvc: false } };
    const style = { height: '100%', fontSize: '16px', color: '#1d1d1f', placeholderColor: '#a1a1a6' };
    const fNumber = mp.fields.create('cardNumber', { placeholder: '0000 0000 0000 0000', style }).mount(number.box.id);
    const fExpiry = mp.fields.create('expirationDate', { placeholder: 'MM/AA', style }).mount(expiry.box.id);
    const fCvc = mp.fields.create('securityCode', { placeholder: '123', style }).mount(cvc.box.id);

    const emit = () =>
      onChange?.({
        brand: MP_TO_BRAND[state.paymentMethodId] ?? state.paymentMethodId ?? null,
        complete: state.valid.number && state.valid.expiry && state.valid.cvc && holder.value.trim().length > 1,
        empty: !state.bin && !holder.value,
        errors: {},
      });

    fNumber.on?.('binChange', async ({ bin }) => {
      state.bin = bin ?? null;
      state.paymentMethodId = null;
      state.issuerId = null;
      if (bin) {
        try {
          const { results } = await mp.getPaymentMethods({ bin });
          const pm = results?.find((r) => r.payment_type_id === 'credit_card') ?? results?.[0];
          state.paymentMethodId = pm?.id ?? null;
          state.issuerId = pm?.issuer?.id ?? null;
        } catch {
          /* segue sem; a API usa a bandeira */
        }
      }
      emit();
    });
    for (const [key, field] of [['number', fNumber], ['expiry', fExpiry], ['cvc', fCvc]]) {
      field.on?.('validityChange', ({ errorMessages }) => {
        state.valid[key] = !(errorMessages?.length > 0);
        emit();
      });
    }
    holder.addEventListener('input', emit);

    const setErr = (el, msg) => {
      el.textContent = msg || '';
    };

    return {
      async tokenize({ customer }) {
        const name = holder.value.trim();
        setErr(holderErr, name.length > 1 ? '' : 'Informe o nome impresso no cartão.');
        if (name.length < 2) throw Object.assign(new GatewayError('invalid_card', 'Confira os dados do cartão.'), { fields: { holder: 'Informe o nome impresso no cartão.' } });
        const docDigits = (customer?.document ?? '').replace(/\D/g, '');
        let token;
        try {
          token = await mp.fields.createCardToken({
            cardholderName: name,
            identificationType: docDigits.length === 14 ? 'CNPJ' : 'CPF',
            identificationNumber: docDigits,
          });
        } catch (err) {
          // O Secure Fields devolve uma lista de causas por campo.
          const causes = Array.isArray(err) ? err : err?.cause ?? [];
          const msg = causes.map?.((c) => c.message || c.description).filter(Boolean).join(' ') || 'Confira os dados do cartão.';
          throw new GatewayError('invalid_card', msg);
        }
        if (!token?.id) throw new GatewayError('tokenization_failed', 'O Mercado Pago não gerou o token do cartão.');
        const pmId = state.paymentMethodId;
        return {
          bin: (token.first_six_digits ?? state.bin ?? '').slice(0, 6) || undefined,
          last4: token.last_four_digits,
          brand: MP_TO_BRAND[pmId] ?? pmId ?? undefined,
          holder_name: name.toUpperCase(),
          token: {
            token: token.id,
            ...(pmId ? { payment_method_id: pmId } : {}),
            ...(state.issuerId ? { issuer_id: String(state.issuerId) } : {}),
          },
        };
      },
      clear() {
        holder.value = '';
        // Os campos seguros não deixam limpar por fora: remontamos.
      },
      focus(f) {
        if (f === 'holder') holder.focus();
        else fNumber.focus?.();
      },
      destroy() {
        for (const f of [fNumber, fExpiry, fCvc]) f.unmount?.();
        root.remove();
      },
    };
  },
};
