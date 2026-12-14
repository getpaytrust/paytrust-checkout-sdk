// Regras dos campos de cartão que o SDK desenha (Pagar.me e PagBank): bandeira, Luhn, validade e formatação.
// Para a loja e para a PayTrust só saem bandeira, BIN e últimos 4. O número vai direto para o gateway.

/** Bandeiras na ordem de teste. Elo e Hipercard vêm antes de Visa/Master porque alguns BINs se sobrepõem. */
export const BRANDS = [
  {
    id: 'elo',
    label: 'Elo',
    // Faixas públicas de BIN da Elo.
    test: (d) =>
      /^(4011(78|79)|43(1274|8935)|45(1416|7393|763(1|2))|50(4175|6699|67[0-7][0-9]|9000)|627780|63(6297|6368)|650(03([^4])|04([0-9])|05(0|1)|4(0[5-9]|3[0-9]|8[5-9]|9[0-9])|5([0-2][0-9]|3[0-8])|9([2-6][0-9]|7[0-8])|541|700|720|901)|651652|655000|655021)/.test(d),
    lengths: [16],
    cvc: 3,
  },
  { id: 'hipercard', label: 'Hipercard', test: (d) => /^(606282|3841(0|4|6)0)/.test(d), lengths: [13, 16, 19], cvc: 3 },
  { id: 'amex', label: 'American Express', test: (d) => /^3[47]/.test(d), lengths: [15], cvc: 4 },
  { id: 'diners', label: 'Diners Club', test: (d) => /^3(0[0-5]|[68])/.test(d), lengths: [14, 16], cvc: 3 },
  { id: 'discover', label: 'Discover', test: (d) => /^(6011|65|64[4-9])/.test(d), lengths: [16, 19], cvc: 3 },
  { id: 'jcb', label: 'JCB', test: (d) => /^35(2[89]|[3-8])/.test(d), lengths: [16, 19], cvc: 3 },
  { id: 'mastercard', label: 'Mastercard', test: (d) => /^(5[1-5]|2(2[2-9]|[3-6]|7[01]|720))/.test(d), lengths: [16], cvc: 3 },
  { id: 'visa', label: 'Visa', test: (d) => /^4/.test(d), lengths: [13, 16, 19], cvc: 3 },
];

export const digitsOnly = (value) => String(value ?? '').replace(/\D/g, '');

export function detectBrand(number) {
  const d = digitsOnly(number);
  if (!d) return null;
  return BRANDS.find((b) => b.test(d)) ?? null;
}

export function luhn(number) {
  const d = digitsOnly(number);
  if (d.length < 12) return false;
  let sum = 0;
  let double = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Formata em grupos de 4 (Amex: 4-6-5). */
export function formatNumber(number) {
  const d = digitsOnly(number).slice(0, 19);
  const brand = detectBrand(d);
  if (brand?.id === 'amex') {
    return [d.slice(0, 4), d.slice(4, 10), d.slice(10, 15)].filter(Boolean).join(' ');
  }
  return d.replace(/(\d{4})(?=\d)/g, '$1 ');
}

/** Aceita "MM/AA", "MM/AAAA", "MMAA". Devolve { month, year } com ano de 4 dígitos ou null. */
export function parseExpiry(value) {
  const d = digitsOnly(value);
  if (d.length !== 4 && d.length !== 6) return null;
  const month = Number(d.slice(0, 2));
  let year = Number(d.slice(2));
  if (d.length === 4) year += 2000;
  if (month < 1 || month > 12) return null;
  return { month, year };
}

export function formatExpiry(value) {
  const d = digitsOnly(value).slice(0, 4);
  if (d.length === 1 && Number(d) > 1) return `0${d}`;
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}

export function isExpired({ month, year }, now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  return year < y || (year === y && month < m) || year > y + 20;
}

/**
 * Valida o formulário inteiro. Devolve só metadados seguros para mandar ao site da loja:
 * bandeira, se está completo e mensagens de erro por campo. Nunca dígitos.
 */
export function validateCard({ number, expiry, cvc, holder }, now = new Date()) {
  const d = digitsOnly(number);
  const brand = detectBrand(d);
  const errors = {};

  if (!d) errors.number = 'Informe o número do cartão.';
  else if (!(brand ? brand.lengths.includes(d.length) : d.length >= 13 && d.length <= 19) || !luhn(d)) {
    errors.number = 'Número de cartão inválido.';
  }

  const exp = parseExpiry(expiry);
  if (!digitsOnly(expiry)) errors.expiry = 'Informe a validade.';
  else if (!exp) errors.expiry = 'Validade inválida.';
  else if (isExpired(exp, now)) errors.expiry = 'Cartão vencido.';

  const c = digitsOnly(cvc);
  const cvcLen = brand?.cvc;
  if (!c) errors.cvc = 'Informe o código de segurança.';
  else if (cvcLen ? c.length !== cvcLen : c.length < 3 || c.length > 4) errors.cvc = 'Código de segurança inválido.';

  const h = String(holder ?? '').trim();
  if (!h) errors.holder = 'Informe o nome impresso no cartão.';
  else if (h.length < 2 || /\d/.test(h)) errors.holder = 'Nome inválido.';

  return {
    brand: brand?.id ?? null,
    complete: Object.keys(errors).length === 0,
    empty: !d && !digitsOnly(expiry) && !c && !h,
    errors,
  };
}

/** Dados não sensíveis que podem ir para a loja e para a API. BIN de 6 dígitos (PCI DSS permite BIN + últimos 4). */
export function safeSummary(number, holder) {
  const d = digitsOnly(number);
  return {
    bin: d.slice(0, 6),
    last4: d.slice(-4),
    brand: detectBrand(d)?.id ?? null,
    holder_name: String(holder ?? '').trim().toUpperCase(),
  };
}
