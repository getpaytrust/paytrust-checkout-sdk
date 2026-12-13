import { getJson, postJson, TokenizeError } from './common.js';

const BRAND_TO_MP = { mastercard: 'master', amex: 'amex', visa: 'visa', elo: 'elo', hipercard: 'hipercard', diners: 'diners' };

/**
 * Mercado Pago: POST /v1/card_tokens?public_key=...
 * Token de uso único, válido por 7 dias. O payment_method_id sai da busca por BIN.
 */
export const mercadopago = {
  id: 'mercadopago',
  requires: ['public_key'],
  async tokenize({ card, customer, publicValues, endpoints, fetch, signal }) {
    const pk = encodeURIComponent(publicValues.public_key);
    const doc = (customer?.document ?? '').replace(/\D/g, '');
    const body = {
      card_number: card.number,
      security_code: card.cvc,
      expiration_month: card.expMonth,
      expiration_year: card.expYear,
      cardholder: {
        name: card.holder,
        ...(doc ? { identification: { type: doc.length === 14 ? 'CNPJ' : 'CPF', number: doc } } : {}),
      },
    };

    const [tokenRes, method] = await Promise.all([
      postJson(fetch, `${endpoints.mercadopago}/v1/card_tokens?public_key=${pk}`, body, { signal }),
      lookupMethod({ bin: card.number.slice(0, 6), pk, endpoints, fetch, signal }).catch(() => null),
    ]);

    if (!tokenRes.ok || !tokenRes.json?.id) {
      const cause = tokenRes.json?.cause?.[0]?.description || tokenRes.json?.message;
      throw new TokenizeError(
        tokenRes.status === 400 ? 'card_rejected' : 'gateway_error',
        cause || 'O Mercado Pago não gerou o token do cartão.',
        { status: tokenRes.status },
      );
    }

    return {
      token: tokenRes.json.id,
      payment_method_id: method?.id ?? BRAND_TO_MP[card.brand] ?? card.brand ?? undefined,
      ...(method?.issuerId ? { issuer_id: String(method.issuerId) } : {}),
    };
  },
};

async function lookupMethod({ bin, pk, endpoints, fetch, signal }) {
  const url = `${endpoints.mercadopago}/v1/payment_methods/search?public_key=${pk}&bins=${bin}&marketplace=NONE&status=active`;
  const { ok, json } = await getJson(fetch, url, { signal });
  if (!ok) return null;
  const credit = (json?.results ?? []).find((r) => r.payment_type_id === 'credit_card') ?? json?.results?.[0];
  if (!credit) return null;
  return { id: credit.id, issuerId: credit.issuer?.id };
}
