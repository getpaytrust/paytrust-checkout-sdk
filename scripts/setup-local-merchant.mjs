// Cria uma loja de teste na API local (rodando com os gateways simulados) e imprime as chaves.
//   node scripts/setup-local-merchant.mjs [--json]
// Conecta Pagar.me e Mercado Pago com chaves de mentira (o simulador aceita qualquer sk_test_/TEST-)
// e põe a Pagar.me mais barata, para ela ser a 1ª tentativa e o Mercado Pago o fallback.
export async function setupLocalMerchant({ apiUrl = process.env.PAYTRUST_API_URL || 'http://localhost:5035', fetch: f = fetch } = {}) {
  const tag = Date.now().toString(36);
  const call = async (method, path, body, token) => {
    const res = await f(`${apiUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
    return json;
  };

  const reg = await call('POST', '/auth/register', {
    merchant_name: `Loja SDK ${tag}`,
    document: '11222333000181',
    name: 'Teste SDK',
    email: `sdk-${tag}@example.com`,
    password: `Senha-forte-${tag}!`,
  });
  const jwt = reg.access_token;
  const key = await call('POST', '/panel/api-keys', { name: 'sdk e2e', mode: 'test' }, jwt);

  const pagarme = await call('PUT', '/panel/gateways/test/pagarme', { credentials: { secret_key: `sk_test_${tag}mock`, public_key: `pk_test_${tag}mock` } }, jwt);
  const mp = await call('PUT', '/panel/gateways/test/mercadopago', { credentials: { access_token: `TEST-${tag}-mock`, public_key: `TEST-pub-${tag}` } }, jwt);

  const fee = (gateway, method, bps) => ({ gateway, method, brand: null, min_installments: 1, max_installments: 12, percent_bps: bps, fixed_cents: 0, anticipation_bps_per_month: 0 });
  await call('PUT', '/panel/fees', [fee('pagarme', 'card', 199), fee('mercadopago', 'card', 449), fee('pagarme', 'pix', 99), fee('mercadopago', 'pix', 99)], jwt);

  return {
    apiUrl,
    publicKey: key.public_key ?? key.key?.public_key,
    secretKey: key.secret_key ?? key.secret,
    connections: { pagarme: pagarme.enabled ?? pagarme.connection?.enabled, mercadopago: mp.enabled ?? mp.connection?.enabled },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await setupLocalMerchant();
  if (process.argv.includes('--json')) console.log(JSON.stringify(r));
  else console.log(`export PAYTRUST_PUBLIC_KEY=${r.publicKey}\nexport PAYTRUST_SECRET_KEY=${r.secretKey}\nexport PAYTRUST_API_URL=${r.apiUrl}`);
}
