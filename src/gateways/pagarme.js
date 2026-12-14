import { createPlainFields } from './plain-fields.js';
import { GatewayError, postJson } from './common.js';

/**
 * Pagar.me (API v5). Não oferece campos hospedados: os campos ficam na página da loja e o
 * navegador chama POST /tokens?appId={chave pública}. Token de uso único e vida curta.
 * A loja precisa cadastrar o domínio do site em "domínios autorizados" no painel da Pagar.me.
 */
export const pagarme = {
  id: 'pagarme',
  label: 'Pagar.me',
  hostedFields: false,
  async mount({ container, publicValues, endpoints, fetch, document: doc, onChange }) {
    const fields = createPlainFields(doc, container, { onChange, idPrefix: 'pt-pagarme' });
    return {
      async tokenize({ customer }) {
        const r = fields.read();
        if (!r.ok) throw Object.assign(new GatewayError('invalid_card', 'Confira os dados do cartão.'), { fields: r.errors });
        const doc_ = (customer?.document ?? '').replace(/\D/g, '');
        const { ok, status, json } = await postJson(fetch, `${endpoints.pagarme}/tokens?appId=${encodeURIComponent(publicValues.public_key)}`, {
          type: 'card',
          card: {
            number: r.card.number,
            holder_name: r.card.holder,
            ...(doc_ ? { holder_document: doc_ } : {}),
            exp_month: r.card.expMonth,
            exp_year: r.card.expYear,
            cvv: r.card.cvc,
          },
        });
        if (!ok || !json?.id) {
          throw new GatewayError(
            status === 400 || status === 422 ? 'card_rejected' : 'tokenization_failed',
            json?.message ||
              (status === 401 || status === 403
                ? 'A Pagar.me recusou a chave pública ou o domínio do site não está autorizado no painel da Pagar.me.'
                : 'A Pagar.me não gerou o token do cartão.'),
            { status },
          );
        }
        return { ...r.summary, token: { token: json.id } };
      },
      clear: () => fields.clear(),
      focus: (f) => fields.focus(f),
      destroy: () => fields.destroy(),
    };
  },
};
