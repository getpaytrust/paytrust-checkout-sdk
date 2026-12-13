// Gateways simulados para desenvolvimento e para o teste de ponta a ponta, sem credenciais de sandbox.
// Cobre os dois lados:
//   - navegador (iframe): tokenização Pagar.me (/pagarme/tokens), Mercado Pago (/mp/v1/card_tokens,
//     /mp/v1/payment_methods/search) e um SDK falso do PagBank (/pagseguro/sdk.js);
//   - API da PayTrust: cobranças Pagar.me (/pagarme/orders) e Mercado Pago (/mp/v1/payments),
//     compatível com rodar-local/mock-gateways.mjs do projeto.
//
// Regras do simulador (centavos do valor, como no simulador da API):
//   ,13 -> Pagar.me com erro técnico (a PayTrust faz fallback para o próximo gateway)
//   ,51 -> recusa por saldo insuficiente (sem fallback)
//   resto -> aprovado
// Tokens são de uso único: reusar um token devolve erro, como nos gateways reais.
//
// Uso: node dev/mock-gateways.mjs [porta]   (padrão 4010). GET /__mock/log mostra o que chegou.
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const port = Number(process.argv[2] || process.env.MOCK_PORT || 4010);
const tokens = new Map(); // token -> { gateway, last4, brand, used }
const log = [];
let n = 0;

const digits = (s) => String(s ?? '').replace(/\D/g, '');
const brandOf = (num) => (/^4/.test(num) ? 'visa' : /^(5[1-5]|2[2-7])/.test(num) ? 'mastercard' : /^3[47]/.test(num) ? 'amex' : 'elo');
const firstAmount = (o) => {
  if (o && typeof o === 'object') {
    if (typeof o.amount === 'number') return o.amount;
    for (const v of Object.values(o)) {
      const a = firstAmount(v);
      if (a) return a;
    }
  }
  return 0;
};
const luhn = (d) => {
  let s = 0;
  let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let x = +d[i];
    if (dbl && (x *= 2) > 9) x -= 9;
    s += x;
    dbl = !dbl;
  }
  return d.length >= 12 && s % 10 === 0;
};

const PAGSEGURO_SDK = `window.PagSeguro={encryptCard:function(c){
  var n=String(c.number||'').replace(/\\D/g,'');
  if(!c.publicKey||n.length<13)return{hasErrors:true,errors:[{code:'INVALID_NUMBER',message:'invalid'}]};
  return{hasErrors:false,errors:[],encryptedCard:'ps_enc_'+btoa(n.slice(-4)+':'+Date.now())};
}};`;

function useToken(token, gateway) {
  const t = tokens.get(token);
  if (!t || t.gateway !== gateway) return 'unknown';
  if (t.used) return 'used';
  t.used = true;
  return 'ok';
}

http
  .createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, `http://localhost:${port}`);
      const path = url.pathname;
      const cors = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Idempotency-Key',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      };
      const send = (s, o, type = 'application/json') => {
        res.writeHead(s, { 'Content-Type': type, ...cors });
        res.end(type === 'application/json' ? JSON.stringify(o) : o);
      };
      if (req.method === 'OPTIONS') return send(204, '', 'text/plain');
      let json = {};
      try {
        json = body ? JSON.parse(body) : {};
      } catch {
        return send(400, { message: 'JSON inválido' });
      }
      const entry = { at: new Date().toISOString(), method: req.method, path, origin: req.headers.origin ?? null };
      log.push(entry);

      if (path === '/__mock/log') return send(200, { log, tokens: [...tokens.entries()].map(([k, v]) => ({ token: k, ...v })) });
      if (path === '/__mock/reset' && req.method === 'POST') {
        log.length = 0;
        tokens.clear();
        return send(200, { ok: true });
      }

      // --- Navegador: tokenização ---
      if (path === '/pagarme/tokens' && req.method === 'POST') {
        const appId = url.searchParams.get('appId') ?? '';
        if (!appId.startsWith('pk_')) return send(401, { message: 'appId inválido' });
        const num = digits(json.card?.number);
        if (!luhn(num) || !json.card?.cvv || !json.card?.exp_month) return send(422, { message: 'Cartão inválido', errors: { 'card.number': ['inválido'] } });
        const id = `token_${randomBytes(8).toString('hex')}`;
        tokens.set(id, { gateway: 'pagarme', last4: num.slice(-4), brand: brandOf(num), used: false });
        entry.token = id;
        return send(200, { id, type: 'card', card: { first_six_digits: num.slice(0, 6), last_four_digits: num.slice(-4), brand: brandOf(num) } });
      }
      if (path === '/mp/v1/card_tokens' && req.method === 'POST') {
        const pk = url.searchParams.get('public_key') ?? '';
        if (!pk) return send(401, { message: 'public_key ausente' });
        const num = digits(json.card_number);
        if (!luhn(num)) return send(400, { message: 'invalid card_number', cause: [{ code: 'E301', description: 'Número de cartão inválido.' }] });
        const id = randomBytes(16).toString('hex');
        tokens.set(id, { gateway: 'mercadopago', last4: num.slice(-4), brand: brandOf(num), used: false });
        entry.token = id;
        return send(201, { id, first_six_digits: num.slice(0, 6), last_four_digits: num.slice(-4), status: 'active' });
      }
      if (path === '/mp/v1/payment_methods/search') {
        const bin = url.searchParams.get('bins') ?? '';
        const b = brandOf(bin);
        return send(200, { results: [{ id: b === 'mastercard' ? 'master' : b, payment_type_id: 'credit_card', issuer: { id: 24 } }] });
      }
      if (path === '/pagseguro/sdk.js') return send(200, PAGSEGURO_SDK, 'application/javascript');

      // --- API da PayTrust: cobranças ---
      if (path.startsWith('/pagarme/orders') && req.method === 'GET') return send(200, { data: [] });
      if (path.startsWith('/pagarme/orders') && req.method === 'POST') {
        n++;
        const amount = firstAmount(json);
        const payment = json.payments?.[0] ?? {};
        const pix = JSON.stringify(json).includes('"pix"');
        let charge;
        if (!pix) {
          const tokenState = useToken(payment.credit_card?.card_token, 'pagarme');
          entry.token = payment.credit_card?.card_token;
          if (tokenState !== 'ok') {
            return send(422, { message: tokenState === 'used' ? 'Token já utilizado' : 'Token inválido' });
          }
        }
        const cents = amount % 100;
        if (pix) charge = { id: `ch_${n}`, status: 'pending', last_transaction: { status: 'waiting_payment', qr_code: '00020101021226820014br.gov.bcb.pix2560pix.example/qr/demo', qr_code_url: 'https://example.com/qr.png', expires_at: new Date(Date.now() + 3600e3).toISOString() } };
        else if (cents === 13) charge = { id: `ch_${n}`, status: 'failed', last_transaction: { status: 'with_error', gateway_response: { code: '500', errors: [{ message: 'Adquirente indisponível' }] } } };
        else if (cents === 51) charge = { id: `ch_${n}`, status: 'failed', last_transaction: { status: 'not_authorized', acquirer_return_code: '51', acquirer_message: 'Saldo insuficiente' } };
        else charge = { id: `ch_${n}`, status: 'paid', paid_amount: amount, last_transaction: { status: 'captured', acquirer_return_code: '00' } };
        return send(200, { id: `or_${n}`, status: charge.status, charges: [charge] });
      }
      if (path.startsWith('/mp/users/me')) return send(200, { id: 1 });
      if (path === '/mp/v1/payments' && req.method === 'POST') {
        n++;
        if (json.payment_method_id !== 'pix') {
          const tokenState = useToken(json.token, 'mercadopago');
          entry.token = json.token;
          if (tokenState !== 'ok') return send(400, { message: tokenState === 'used' ? 'Card Token already used' : 'Card Token not found', status: 400 });
        }
        return send(201, { id: 9000 + n, status: 'approved', status_detail: 'accredited', transaction_amount: json.transaction_amount ?? 0 });
      }
      send(404, { message: `mock: ${req.method} ${path}` });
    });
  })
  .listen(port, () => console.log(`gateways simulados em http://localhost:${port}`));
