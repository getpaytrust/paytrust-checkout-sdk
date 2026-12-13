import { pagarme } from './pagarme.js';
import { mercadopago } from './mercadopago.js';
import { pagseguro } from './pagseguro.js';
import { TokenizeError } from './common.js';

/** Gateways que tokenizam cartão. PayPal não entra: é carteira, o comprador aprova no site do PayPal. */
export const TOKENIZERS = { pagarme, mercadopago, pagseguro };

export const CARD_GATEWAYS = Object.keys(TOKENIZERS);

/**
 * Gera um token em cada gateway de cartão conectado, em paralelo, com tempo-limite por gateway.
 * Basta um dar certo para o pagamento seguir; os que falharem voltam em `failures`.
 */
export async function tokenizeAll({ gateways, card, customer, endpoints, fetch, loadScript, timeoutMs = 15000 }) {
  const eligible = gateways.filter((g) => {
    const t = TOKENIZERS[g.gateway];
    return t && t.requires.every((k) => g.public_values?.[k]);
  });

  const tokens = {};
  const failures = {};
  await Promise.all(
    eligible.map(async (g) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        tokens[g.gateway] = await TOKENIZERS[g.gateway].tokenize({
          card,
          customer,
          publicValues: g.public_values,
          endpoints,
          fetch,
          loadScript,
          signal: controller.signal,
        });
      } catch (err) {
        failures[g.gateway] = {
          code: err instanceof TokenizeError ? err.code : 'unexpected_error',
          message: err instanceof TokenizeError ? err.message : 'Erro inesperado ao tokenizar.',
        };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return { tokens, failures, attempted: eligible.map((g) => g.gateway) };
}
