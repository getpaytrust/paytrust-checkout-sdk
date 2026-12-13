import { TokenizeError } from './common.js';

/**
 * PagBank (PagSeguro): o SDK deles criptografa o cartão no navegador com a chave pública da conta
 * (PagSeguro.encryptCard). O resultado vai como card.encrypted na API de Pedidos.
 * Não é um token guardado no PagBank: é o cartão cifrado, que só o PagBank abre.
 */
export const pagseguro = {
  id: 'pagseguro',
  requires: ['public_key'],
  async tokenize({ card, publicValues, loadScript, endpoints }) {
    const sdk = await loadScript(endpoints.pagseguroScript, 'PagSeguro');
    if (!sdk?.encryptCard) throw new TokenizeError('gateway_unavailable', 'O SDK do PagBank não carregou.');
    let result;
    try {
      result = sdk.encryptCard({
        publicKey: publicValues.public_key,
        holder: card.holder,
        number: card.number,
        expMonth: String(card.expMonth).padStart(2, '0'),
        expYear: String(card.expYear),
        securityCode: card.cvc,
      });
    } catch {
      throw new TokenizeError('gateway_error', 'O PagBank não conseguiu criptografar o cartão.');
    }
    if (!result || result.hasErrors || !result.encryptedCard) {
      const codes = (result?.errors ?? []).map((e) => e.code).join(', ');
      throw new TokenizeError('card_rejected', `O PagBank recusou os dados do cartão${codes ? ` (${codes})` : ''}.`);
    }
    return { token: result.encryptedCard };
  },
};
