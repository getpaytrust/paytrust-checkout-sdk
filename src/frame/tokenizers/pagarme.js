import { postJson, TokenizeError } from './common.js';

/**
 * Pagar.me (API v5): POST /tokens?appId={chave pública}.
 * Token de uso único e de vida curta (gere no envio, não na digitação).
 * Exige que o domínio do iframe da PayTrust esteja cadastrado no painel da Pagar.me.
 */
export const pagarme = {
  id: 'pagarme',
  requires: ['public_key'],
  async tokenize({ card, customer, publicValues, endpoints, fetch, signal }) {
    const appId = publicValues.public_key;
    const url = `${endpoints.pagarme}/tokens?appId=${encodeURIComponent(appId)}`;
    const doc = (customer?.document ?? '').replace(/\D/g, '');
    const { ok, status, json } = await postJson(
      fetch,
      url,
      {
        type: 'card',
        card: {
          number: card.number,
          holder_name: card.holder,
          ...(doc ? { holder_document: doc } : {}),
          exp_month: card.expMonth,
          exp_year: card.expYear,
          cvv: card.cvc,
        },
      },
      { signal },
    );
    if (!ok || !json?.id) {
      const message = json?.message || (status === 401 || status === 403
        ? 'A Pagar.me recusou a chave pública ou o domínio do checkout não está autorizado.'
        : 'A Pagar.me não gerou o token do cartão.');
      throw new TokenizeError(status === 422 || status === 400 ? 'card_rejected' : 'gateway_error', message, { status });
    }
    return { token: json.id };
  },
};
