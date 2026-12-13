import { pagarme } from './pagarme.js';
import { mercadopago } from './mercadopago.js';
import { pagseguro } from './pagseguro.js';

/** Gateways que aceitam cartão no navegador. PayPal é carteira e não entra aqui. */
export const CARD_GATEWAYS = { pagarme, mercadopago, pagseguro };

export { DEFAULT_ENDPOINTS, GatewayError } from './common.js';
