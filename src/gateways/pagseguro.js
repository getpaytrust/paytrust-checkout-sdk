import { createPlainFields } from './plain-fields.js';
import { GatewayError, loadScript } from './common.js';

/**
 * PagBank (PagSeguro). Não oferece campos hospedados: os campos ficam na página da loja e o SDK
 * oficial do PagBank cifra o cartão no navegador (PagSeguro.encryptCard) com a chave pública.
 * O resultado vai como card.encrypted; só o PagBank consegue abrir.
 */
export const pagseguro = {
  id: 'pagseguro',
  label: 'PagBank',
  hostedFields: false,
  async mount({ container, publicValues, endpoints, window: win, document: doc, onChange }) {
    const sdkPromise = loadScript(win, endpoints.pagseguroScript, 'PagSeguro');
    sdkPromise.catch(() => {});
    const fields = createPlainFields(doc, container, { onChange, idPrefix: 'pt-pagseguro' });
    return {
      async tokenize() {
        const r = fields.read();
        if (!r.ok) throw Object.assign(new GatewayError('invalid_card', 'Confira os dados do cartão.'), { fields: r.errors });
        const sdk = await sdkPromise;
        let result;
        try {
          result = sdk.encryptCard({
            publicKey: publicValues.public_key,
            holder: r.card.holder,
            number: r.card.number,
            expMonth: String(r.card.expMonth).padStart(2, '0'),
            expYear: String(r.card.expYear),
            securityCode: r.card.cvc,
          });
        } catch {
          throw new GatewayError('tokenization_failed', 'O PagBank não conseguiu cifrar o cartão.');
        }
        if (!result || result.hasErrors || !result.encryptedCard) {
          const codes = (result?.errors ?? []).map((e) => e.code).join(', ');
          throw new GatewayError('card_rejected', `O PagBank recusou os dados do cartão${codes ? ` (${codes})` : ''}.`);
        }
        return { ...r.summary, token: { token: result.encryptedCard } };
      },
      clear: () => fields.clear(),
      focus: (f) => fields.focus(f),
      destroy: () => fields.destroy(),
    };
  },
};
