# paytrust-checkout-sdk

SDK JavaScript de checkout da PayTrust. A loja coloca o checkout na página e o SDK:

1. pergunta à API da PayTrust **qual gateway de cartão é o mais barato** para esta loja e este valor;
2. mostra **os campos de cartão desse gateway** (Secure Fields do Mercado Pago, ou campos na página com tokenização direta no Pagar.me / PagBank);
3. no envio, o **gateway gera o token** no navegador do comprador e o SDK entrega para a loja só o token e dados não sensíveis (BIN, últimos 4, bandeira, titular);
4. o servidor da loja manda isso para a API da PayTrust, que cobra no gateway;
5. resolve **Pix** (QR Code e copia e cola) e **PayPal** (redireciona para aprovação).

**A PayTrust nunca recebe, guarda ou encaminha número de cartão, validade ou CVV.** Nem o servidor da loja. Por isso a PayTrust fica fora do escopo PCI DSS do cartão.

```
 Navegador do comprador
 ┌──────────────────────────── site da loja ───────────────────────────┐
 │  SDK (paytrust.js) ── GET /v1/checkout/config ──▶ API: "use Pagar.me"│
 │                                                                     │
 │  campos do gateway escolhido ── cartão ──▶ Pagar.me / Mercado Pago / PagBank
 │                               ◀── token ──                          │
 │        │ createPayment({ card: { tokens: { pagarme: ... } } })      │
 └────────┼────────────────────────────────────────────────────────────┘
          ▼
   servidor da loja ── + valor do pedido, chave secreta ──▶ API PayTrust POST /v1/payments ──▶ gateway
```

> Estado: MVP. O pacote **não está publicado no npm** (`private: true`) e o script ainda não tem domínio de produção.

## Recusa e nova tentativa

O token de cartão só vale no gateway que o gerou. Então **não existe fallback automático de cartão entre gateways**: se o Pagar.me recusar, a API não tem como cobrar o mesmo cartão no Mercado Pago. O que o SDK faz:

| O que aconteceu | O que o comprador vê |
| --- | --- |
| Aprovado | Evento `success` |
| **Recusa temporária**: gateway instável (`technical`), recusa reversível do emissor (`soft_decline`) ou o gateway não gerou o token | Mensagem + botões **"Tentar outro cartão"** e **"Pagar com Pix"** |
| Recusa definitiva: saldo/limite, cartão inválido, suspeita de fraude | Mensagem + **"Pagar com Pix"** (sem nova tentativa de cartão: as bandeiras cobram por retentativa) |

"Tentar outro cartão":

- só aparece quando a API permite: o pagamento recusado volta com `retry_allowed: true` e `next_card_gateway` (1ª tentativa de cartão do pedido, recusa `soft_decline` ou `technical`, nenhum outro pagamento do pedido em andamento, e um gateway de cartão ainda não usado). Contra uma API sem esses campos, o SDK aplica a mesma regra localmente;
- troca os campos para o **próximo gateway** (o `next_card_gateway`);
- **descarta o cartão digitado**: os campos antigos são destruídos e o comprador digita de novo (pode ser o mesmo cartão ou outro);
- vale **uma vez por pedido** (`maxCardRetries`, padrão 1);
- o **pedido continua o mesmo**: o servidor da loja manda o mesmo `order_id` em todas as tentativas, cada uma com `Idempotency-Key` própria (veja o servidor abaixo).

"Pagar com Pix" aparece em qualquer recusa enquanto a API disser `pix_available: true` (num timeout sem confirmação, o pagamento fica `processing` e nenhuma das duas opções aparece até a conciliação).

Se a loja tentar algo que a API não permite no pedido, a API responde 409 e o SDK mostra a mensagem certa sem oferecer nova tentativa de cartão: `order_already_paid`, `order_processing`, `order_in_progress`, `card_retry_limit_reached`, `card_retry_not_allowed`, `card_gateway_already_tried`. Repasse o `code` da API no erro que o seu servidor devolve (o exemplo abaixo faz isso).

Pix continua com fallback entre gateways na API (se um falhar ao gerar o QR, a API tenta o próximo).

## Integração em 3 passos

### 1. Página de checkout (navegador)

```html
<div id="checkout"></div>
<button id="pagar">Pagar</button>

<script src="https://js.paytrust.com.br/v1/paytrust.js"></script> <!-- domínio a definir -->
<script>
  const pedidoId = '123'; // o mesmo em todas as tentativas

  const paytrust = PayTrust('pk_test_...'); // chave PÚBLICA, do painel

  const checkout = paytrust.checkout({
    amount: 15090,        // em centavos, só para a PayTrust escolher o gateway mais barato
    installments: 1,
    // Manda o payload do SDK para o SEU servidor. Devolva o pagamento que a API da PayTrust respondeu.
    createPayment: async (payload) => {
      const res = await fetch(`/pedidos/${pedidoId}/pagar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error((await res.json()).message);
      return res.json();
    },
    // Opcional: para o Pix virar "pago" na tela sozinho.
    getPayment: (id) => fetch(`/pagamentos/${id}`).then((r) => r.json()),
  });

  checkout.on('success', ({ payment }) => location.assign(`/obrigado?pedido=${pedidoId}`));
  checkout.on('pending', ({ pix }) => console.log('Pix gerado', pix.qr_code));
  checkout.on('error', (err) => console.log(err.code, err.message, err.canRetryCard));

  await checkout.mount('#checkout');

  document.getElementById('pagar').onclick = () =>
    checkout.confirm({
      installments: 3,
      customer: { name: 'Ana Souza', email: 'ana@example.com', document: '12345678909', phone: '+5511988887777' },
    }).catch(() => {}); // o evento error já tratou
</script>
```

Com bundler: `import PayTrust from '@paytrust/checkout-sdk'` (mesma API).

### 2. Servidor da loja (Node 18+)

O valor **sempre** vem do seu banco, nunca do navegador. Mande o **mesmo `orderId`** em todas as tentativas do pedido e **uma `idempotencyKey` por tentativa** (`pedido-123-1`, `pedido-123-2`...): um clique duplo ou uma retentativa de rede não cobra duas vezes, e "Tentar outro cartão" ou "Pagar com Pix" viram pagamentos novos do mesmo pedido.

```js
import { createPayTrustServer, toBrowser } from '@paytrust/checkout-sdk/server';

const paytrust = createPayTrustServer({ secretKey: process.env.PAYTRUST_SECRET_KEY, apiUrl: process.env.PAYTRUST_API_URL });

app.post('/pedidos/:id/pagar', async (req, res) => {
  const pedido = await db.pedidos.find(req.params.id);
  if (pedido.pago) return res.status(409).json({ message: 'Pedido já pago.' });
  const tentativa = await db.pedidos.novaTentativa(pedido.id); // 1, 2, 3...
  try {
    const payment = await paytrust.createPayment(req.body, {
      amount: pedido.totalEmCentavos,
      orderId: pedido.id,
      idempotencyKey: `${pedido.id}-${tentativa}`,
    });
    await db.pedidos.salvarPagamento(pedido.id, payment.id, payment.status);
    res.json(toBrowser(payment)); // só o necessário para a tela
  } catch (err) {
    res.status(err.status ?? 502).json({ code: err.code, message: err.message });
  }
});

app.get('/pagamentos/:id', async (req, res) => res.json(toBrowser(await paytrust.getPayment(req.params.id))));
```

Outras linguagens: é um `POST /v1/payments` com `Authorization: Bearer sk_...` e `Idempotency-Key`, mandando o corpo do SDK mais `amount` e `order_id`. Contrato no README da API (`getpaytrust/paytrust.api`).

### 3. Confirme pelo webhook

A tela de sucesso é para o comprador. Para liberar o pedido, confie no status consultado no servidor (`getPayment`) ou no webhook da PayTrust, não no evento do navegador.

## Configuração de cada gateway

O cartão só aparece para gateways conectados no painel **com a chave pública**, porque é ela que gera o token no navegador.

| Gateway | Campos | O que a loja configura | PCI da loja |
| --- | --- | --- | --- |
| **Mercado Pago** | Secure Fields: número, validade e CVV ficam em iframes do Mercado Pago. Nem a página nem o SDK leem esses valores | Public key no painel da PayTrust | SAQ A |
| **Pagar.me** | Campos na página da loja; o navegador chama `POST /core/v5/tokens?appId=<chave pública>` direto na Pagar.me | Chave pública no painel da PayTrust e **o domínio do site da loja** em "domínios autorizados" no painel da Pagar.me (senão o token é recusado) | SAQ A-EP |
| **PagBank** | Campos na página da loja; o SDK oficial do PagBank cifra o cartão (`PagSeguro.encryptCard`) | Chave pública no painel da PayTrust (campo opcional na API) | SAQ A-EP |
| **PayPal** | Sem cartão: o comprador aprova no PayPal | Client ID e secret no painel | n/a |

Detalhes dos tokens:

- **Mercado Pago**: uso único, válido por 7 dias. O `payment_method_id` e o `issuer_id` vêm da busca por BIN do próprio SDK do Mercado Pago.
- **Pagar.me**: uso único e vida curta. O SDK só gera o token no envio, nunca na digitação.
- **PagBank**: é o cartão cifrado pela chave pública da conta, que só o PagBank abre. O SDK gera um novo a cada envio. Ainda não testado em sandbox real.

Pagar.me e PagBank não oferecem campos hospedados, então o cartão passa pela página da loja (sem sair para o servidor dela). Isso põe a loja no SAQ A-EP. Para a loja ficar no SAQ A, ela pode limitar o cartão ao Mercado Pago: `paytrust.checkout({ cardGateways: ['mercadopago'], ... })`.

## Referência

### `PayTrust(publicKey, options?)`

| Opção | Padrão | |
| --- | --- | --- |
| `apiUrl` | definido no build | URL da API da PayTrust |

Recusa chaves `sk_`: a chave secreta nunca vai para o navegador.

### `paytrust.checkout(options)`

| Opção | | |
| --- | --- | --- |
| `createPayment(payload)` | obrigatório | Envia ao seu servidor e devolve o pagamento da API |
| `getPayment(id)` | opcional | Consulta o status (Pix) |
| `amount`, `installments` | opcional | Usados só para a API escolher o gateway de cartão mais barato |
| `methods` | `['card','pix','paypal']` | Filtra os métodos oferecidos |
| `cardGateways` | todos | Limita os gateways de cartão (ex.: `['mercadopago']`) |
| `defaultMethod` | primeiro disponível | |
| `maxCardRetries` | `1` | Quantas vezes "Tentar outro cartão" pode ser usado no pedido |
| `showRecoveryOptions` | `true` | `false` para desenhar você mesmo os botões de recusa (use `err.canRetryCard`, `useNextCardGateway()` e `selectMethod('pix')`) |
| `appearance` | | `color`, `labelColor`, `placeholderColor`, `backgroundColor`, `borderColor`, `borderRadius`, `errorColor`, `focusColor`, `fontSize` (campos na página; os Secure Fields do MP têm estilo próprio) |
| `paypal.returnUrl` / `paypal.cancelUrl` | página atual | Para onde o PayPal devolve o comprador |
| `redirect` | `true` | `false` para tratar o redirecionamento do PayPal você mesmo (evento `action`) |
| `pixPollIntervalMs` / `pixPollTimeoutMs` | 3 s / 15 min | |

### Métodos do checkout

- `mount(seletorOuElemento)`: monta e resolve quando os campos do gateway estão prontos. Se o script de um gateway não carregar, usa o próximo.
- `confirm({ customer, installments?, description?, metadata?, method? })`: resolve com `{ status, payment }` em sucesso, Pix gerado (`pending`) ou redirecionamento (`requires_action`). Rejeita com `CheckoutError`.
- `useNextCardGateway()`: "Tentar outro cartão". Só depois de uma recusa temporária e dentro de `maxCardRetries`.
- `selectMethod('card' | 'pix' | 'paypal')`, `focus(campo)`, `clear()`, `destroy()`.
- Propriedades: `cardGateway` (gateway de cartão em uso), `methods`, `method`.

### Eventos (`checkout.on(nome, fn)`)

| Evento | Dados |
| --- | --- |
| `ready` | `{ methods, mode, cardGateway }` |
| `card_gateway` | `{ gateway, hostedFields }`: campos de cartão montados (também depois de "Tentar outro cartão") |
| `change` | `{ method: 'card', gateway, brand, complete, empty, errors }`, sem dígitos |
| `method_change` | `{ method }` |
| `success` | `{ payment }` (pago ou autorizado; no Pix, quando `getPayment` vê `paid`) |
| `pending` | `{ payment, pix }` |
| `action` | `{ payment, url }` (PayPal) |
| `processing` | `{ payment }`: resultado ambíguo, a PayTrust concilia. Não cobre de novo |
| `error` | `CheckoutError` (abaixo) |
| `retry_card` | `{ gateway }`: o comprador escolheu "Tentar outro cartão" |
| `warning` | `{ code, gateway?, message }`: ex. script de um gateway não carregou e o próximo foi usado |

`CheckoutError` tem `code`, `message` (já em português para mostrar) e, quando couber: `payment` (com `order_id`, `retry_allowed`, `next_card_gateway`, `pix_available`), `category` (`technical`, `soft_decline`, `insufficient_funds`, `hard_decline`, `fraud`), `fields`, `gateway`, `temporary`, `canRetryCard`, `nextCardGateway`, `canUsePix`.

Códigos mais comuns: `invalid_card`, `card_rejected`, `tokenization_failed`, `gateway_unavailable`, `invalid_public_key`, `config_unavailable`, `no_payment_methods`, `no_next_card_gateway`, `busy`, os 409 do pedido listados acima, e o `failure_code` do pagamento recusado.

## Segurança

- Nenhum dado de cartão vai para a loja nem para a PayTrust: o payload tem só token, BIN de 6, últimos 4, bandeira e titular. Os testes conferem isso.
- Os campos que o SDK desenha (Pagar.me, PagBank) não têm atributo `name`, então um `<form>` da loja não envia o cartão por engano. Eles são apagados quando o comprador troca de gateway.
- A API da PayTrust recusa qualquer requisição com algo que pareça número de cartão (`raw_card_number_rejected`).
- O SDK recusa chave secreta no navegador. O ajudante de servidor põe o valor e a `Idempotency-Key` do lado do servidor e descarta campos extras vindos do navegador.
- A loja deve servir o checkout com HTTPS e uma política de scripts (CSP) que permita só o SDK da PayTrust e os scripts dos gateways (`sdk.mercadopago.com`, `assets.pagseguro.com.br`) e as chamadas para `api.pagar.me`.

## Rodar localmente

```bash
npm ci
npm test                     # testes unitários (jsdom)
```

### Loja de exemplo

`examples/sandbox/` tem uma loja (`http://localhost:4300`) e serve o SDK como se fosse o CDN (`http://localhost:4400`).

Com os **gateways simulados** (sem credenciais de sandbox):

```bash
node dev/mock-gateways.mjs &                          # tokenização, SDKs falsos e cobrança simuladas em :4010
# API da PayTrust apontando para o simulador (no repositório paytrust.api):
#   Gateways__Endpoints__PagarMe=http://localhost:4010/pagarme Gateways__Endpoints__MercadoPago=http://localhost:4010/mp dotnet run ...
eval "$(node scripts/setup-local-merchant.mjs)"      # cria loja de teste, conecta os gateways e exporta as chaves
PAYTRUST_GATEWAYS_SIMULADOS=1 npm run sandbox         # abre em http://localhost:4300
```

No simulador, os centavos decidem o resultado no Pagar.me: `,05` recusa reversível (aparece "Tentar outro cartão"), `,13` falha técnica, `,51` saldo insuficiente, o resto aprova. O Mercado Pago simulado aprova sempre.

Com **sandbox de verdade**: conecte as credenciais de teste dos gateways no painel, pegue as chaves `pk_test_`/`sk_test_` e rode `PAYTRUST_PUBLIC_KEY=... PAYTRUST_SECRET_KEY=... npm run sandbox`. Para a Pagar.me, cadastre `localhost:4300` nos domínios autorizados da conta de teste.

### Teste de ponta a ponta

Chrome de verdade + loja de exemplo + API local + gateways simulados:

```bash
PAYTRUST_API_DIR=../paytrust.api bash scripts/e2e-local.sh
```

Cenários: cartão aprovado (um token só e nada sensível no servidor da loja), recusa temporária com "Tentar outro cartão" no Mercado Pago no mesmo pedido, falha técnica resolvida com Pix no mesmo pedido, saldo insuficiente sem nova tentativa de cartão, cartão inválido que não chega ao gateway, Pix, e campos sem `name`.

## Publicação

Ainda não feito:

1. Domínio do script (ex.: `js.paytrust.com.br/v1/paytrust.js`).
2. `PAYTRUST_API_URL=https://... npm run build` e publicar `dist/`.
3. Publicar o pacote `@paytrust/checkout-sdk` no npm (hoje `private: true`).

## Estrutura

| Caminho | |
| --- | --- |
| `src/index.js`, `src/checkout.js` | SDK que roda no site da loja |
| `src/gateways/` | Campos e tokenização de cada gateway (Mercado Pago, Pagar.me, PagBank) |
| `src/shared/card.js` | Validação e formatação dos campos que o SDK desenha |
| `src/server/` | Ajudante para o servidor da loja |
| `dev/mock-gateways.mjs` | Gateways simulados |
| `examples/sandbox/` | Loja de exemplo |
| `test/unit`, `test/e2e` | Testes |
