# paytrust-checkout-sdk

SDK JavaScript de checkout da PayTrust. A loja coloca o checkout na página e o SDK:

1. mostra os campos do cartão num **iframe da PayTrust**, isolado do site da loja;
2. no envio, **gera um token do cartão em cada gateway conectado** (Pagar.me, Mercado Pago, PagBank), direto do navegador do comprador para o gateway;
3. entrega para a loja só os **tokens e dados não sensíveis** (BIN, últimos 4, bandeira, titular), que o servidor da loja manda para a API da PayTrust criar o pagamento, com roteamento e fallback;
4. resolve **Pix** (QR Code e copia e cola, sem cartão) e **PayPal** (redireciona para aprovação).

O número do cartão e o CVV nunca passam pelo site da loja nem pelos servidores da PayTrust.

```
 Navegador do comprador                                         Servidores
 ┌──────────────────────────── site da loja ─────────────────┐
 │  SDK (paytrust.js)                                        │
 │   ┌───────── iframe PayTrust (outra origem) ──────────┐   │     ┌─────────────┐
 │   │ número, validade, CVV, titular                    │──────────▶ Pagar.me    │ token_...
 │   │                                                   │──────────▶ Mercado Pago│ token
 │   │                                                   │──────────▶ PagBank SDK │ cartão cifrado
 │   └──────── só tokens + BIN/últimos 4 ────────────────┘   │     └─────────────┘
 │        │ createPayment(payload)                           │
 └────────┼──────────────────────────────────────────────────┘
          ▼
   servidor da loja ── + valor do pedido, chave secreta ──▶ API PayTrust POST /v1/payments
                                                             (escolhe o gateway, faz fallback)
```

> Estado: MVP. O pacote **não está publicado no npm** e o iframe ainda não tem domínio de produção. **A forma de aceitar cartão em produção ainda não foi decidida**: veja [Dois caminhos para o cartão](#dois-caminhos-para-o-cartão). O que está implementado hoje é o caminho A.

## Dois caminhos para o cartão

Decisão em aberto. Pix e PayPal funcionam igual nos dois caminhos; só o cartão muda.

| | **A. Fallback de cartão (implementado)** | **B. Cartão em um gateway só** |
| --- | --- | --- |
| Onde o comprador digita | Iframe da PayTrust | Campos do próprio gateway (ex.: Secure Fields do Mercado Pago, SDK do PagBank) |
| Tokens por pagamento | Um em cada gateway conectado | Um, só no gateway escolhido |
| Fallback de cartão entre gateways | Sim (ex.: Pagar.me cai, Mercado Pago aprova) | Não. Se o gateway falhar, o comprador tenta de novo ou paga com Pix |
| Fallback de Pix | Sim | Sim |
| Roteamento por custo no cartão | Sim, a cada pagamento | Só na escolha do gateway de cartão da loja |
| PCI DSS da PayTrust | **Prestadora de serviço no escopo** (avaliação SAQ D de prestador ou ROC, controles de deploy do iframe) antes de cartão real | Fora do escopo do cartão: quem toca no número é o gateway |
| PCI DSS da loja | SAQ A | SAQ A |
| Domínio do iframe da PayTrust | Necessário, e cada loja autoriza esse domínio na Pagar.me | Não precisa |
| Para lançar | Domínio + avaliação PCI + sandboxes | Implementar o modo gateway único no SDK + sandboxes |

O caminho A entrega o diferencial do produto (fallback e roteamento também no cartão), com custo e prazo de certificação. O caminho B lança sem certificação, mas o cartão perde o fallback. Dá para começar pelo B e migrar para o A depois da certificação, sem mudar a API: o payload continua o mesmo, só com um token em `card.tokens`.

## Integração em 3 passos

### 1. Página de checkout (navegador)

```html
<div id="checkout"></div>
<button id="pagar">Pagar</button>

<script src="https://js.paytrust.com.br/v1/paytrust.js"></script> <!-- domínio a definir -->
<script>
  const paytrust = PayTrust('pk_test_...'); // chave PÚBLICA, do painel

  const checkout = paytrust.checkout({
    // Manda o payload do SDK para o SEU servidor. Devolva o pagamento que a API da PayTrust respondeu.
    createPayment: async (payload) => {
      const res = await fetch('/pedidos/123/pagar', {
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

  checkout.on('success', ({ payment }) => location.assign(`/obrigado?pedido=123`));
  checkout.on('pending', ({ pix }) => console.log('Pix gerado', pix.qr_code));
  checkout.on('error', (err) => alert(err.message));

  await checkout.mount('#checkout');

  document.getElementById('pagar').onclick = () =>
    checkout.confirm({
      installments: 3,
      customer: { name: 'Ana Souza', email: 'ana@example.com', document: '12345678909', phone: '+5511988887777' },
    });
</script>
```

Com bundler: `import PayTrust from '@paytrust/checkout-sdk'` (mesma API).

### 2. Servidor da loja (Node 18+)

O valor **sempre** vem do seu banco, nunca do navegador. A `idempotencyKey` garante que um clique duplo ou uma retentativa de rede não cobre duas vezes.

```js
import { createPayTrustServer, toBrowser } from '@paytrust/checkout-sdk/server';

const paytrust = createPayTrustServer({ secretKey: process.env.PAYTRUST_SECRET_KEY, apiUrl: process.env.PAYTRUST_API_URL });

app.post('/pedidos/:id/pagar', async (req, res) => {
  const pedido = await db.pedidos.find(req.params.id);
  try {
    const payment = await paytrust.createPayment(req.body, {
      amount: pedido.totalEmCentavos,
      idempotencyKey: `${pedido.id}-${pedido.tentativas + 1}`, // nova chave a cada envio do comprador
    });
    await db.pedidos.salvarPagamento(pedido.id, payment.id);
    res.json(toBrowser(payment)); // só o necessário para a tela
  } catch (err) {
    res.status(err.status ?? 502).json({ code: err.code, message: err.message });
  }
});

app.get('/pagamentos/:id', async (req, res) => res.json(toBrowser(await paytrust.getPayment(req.params.id))));
```

Outras linguagens: é um `POST /v1/payments` com `Authorization: Bearer sk_...` e `Idempotency-Key`, mandando o corpo do SDK mais `amount`. Contrato no README da API (`getpaytrust/paytrust.api`).

### 3. Confirme pelo webhook

A tela de sucesso é para o comprador. Para liberar o pedido, confie no status consultado no servidor (`getPayment`) ou no webhook da PayTrust, não no evento do navegador.

## Métodos de pagamento

| Método | Quando aparece | O que o SDK faz |
| --- | --- | --- |
| `card` | Pagar.me, Mercado Pago ou PagBank conectados **com chave pública** | Iframe de cartão, token em cada gateway, `card` no payload |
| `pix` | Pagar.me, Mercado Pago ou PagBank conectados | Nada de cartão. Depois de criar, mostra QR Code, copia e cola e validade, e acompanha com `getPayment` |
| `paypal` | PayPal conectado | Manda `return_url`/`cancel_url` e redireciona para a aprovação. Na volta, seu servidor chama `paytrust.confirmPayment(id)` |

A lista vem de `GET /v1/checkout/config` (gateways que a loja ligou no painel). Para limitar: `paytrust.checkout({ methods: ['card', 'pix'] })`.

## Referência

### `PayTrust(publicKey, options?)`

| Opção | Padrão | |
| --- | --- | --- |
| `apiUrl` | definido no build | URL da API da PayTrust |
| `frameUrl` | definido no build | URL do iframe de cartão |

Recusa chaves `sk_`: a chave secreta nunca vai para o navegador.

### `paytrust.checkout(options)`

| Opção | | |
| --- | --- | --- |
| `createPayment(payload)` | obrigatório | Envia ao seu servidor e devolve o pagamento da API |
| `getPayment(id)` | opcional | Consulta o status (Pix) |
| `methods` | `['card','pix','paypal']` | Filtra os métodos oferecidos |
| `defaultMethod` | primeiro disponível | |
| `appearance` | | Cores e fontes dos campos: `color`, `fontFamily`, `fontSize`, `fontWeight`, `letterSpacing`, `lineHeight`, `backgroundColor`, `borderColor`, `borderRadius`, `borderWidth`, `padding`, `placeholderColor`, `labelColor`, `errorColor`, `focusColor`. Lista fechada, sem `url()` |
| `paypal.returnUrl` / `paypal.cancelUrl` | página atual | Para onde o PayPal devolve o comprador |
| `redirect` | `true` | `false` para tratar o redirecionamento do PayPal você mesmo (evento `action`) |
| `pixPollIntervalMs` / `pixPollTimeoutMs` | 3 s / 15 min | |

### Métodos do checkout

- `mount(seletorOuElemento)`: monta e resolve quando o iframe está pronto.
- `confirm({ customer, installments?, description?, metadata?, method? })`: resolve com `{ status, payment }` em sucesso, Pix gerado (`pending`) ou redirecionamento (`requires_action`). Rejeita com `CheckoutError`.
- `selectMethod('card' | 'pix' | 'paypal')`, `focus(campo)`, `clear()`, `destroy()`.

### Eventos (`checkout.on(nome, fn)`)

| Evento | Dados |
| --- | --- |
| `ready` | `{ methods, mode }` |
| `change` | `{ method: 'card', brand, complete, empty, errors }`, sem dígitos |
| `method_change` | `{ method }` |
| `success` | `{ payment }` (pago ou autorizado; no Pix, quando `getPayment` vê `paid`) |
| `pending` | `{ payment, pix }` |
| `action` | `{ payment, url }` (PayPal) |
| `processing` | `{ payment }`: resultado ambíguo, a PayTrust concilia. Não cobre de novo |
| `warning` | `{ code: 'partial_tokenization', failures }`: algum gateway não tokenizou; o pagamento segue sem fallback para ele |
| `error` | `CheckoutError` com `code`, `message` e, quando houver, `payment`, `fields`, `failures` |

Códigos de erro mais comuns: `invalid_card`, `card_rejected`, `tokenization_failed`, `no_card_gateway`, `invalid_public_key`, `config_unavailable`, `frame_timeout`, `no_payment_methods`, `busy`, e o `failure_code` do pagamento recusado (mensagem já traduzida pela categoria: saldo, recusa do emissor, fraude, falha técnica).

## Limitações de cada gateway

O SDK gera, **no mesmo checkout, um token por gateway** para o mesmo cartão. Isso é o que permite o fallback: token de um gateway não serve em outro. Os gateways não se importam com o cartão ter sido tokenizado em outro lugar; o que muda é o que cada token aguenta.

| Gateway | O que o SDK gera | Reuso | Validade | Pegadinhas |
| --- | --- | --- | --- | --- |
| **Pagar.me** | `token_...` via `POST /core/v5/tokens?appId=<chave pública>` | Uso único | Curta (gere no envio, nunca na digitação) | A loja precisa **cadastrar o domínio do iframe da PayTrust** em "domínios autorizados" no painel da Pagar.me, senão o token é recusado. O endereço de cobrança não vai no token |
| **Mercado Pago** | token via `POST /v1/card_tokens?public_key=...` + `payment_method_id`/`issuer_id` pela busca de BIN | Uso único | 7 dias | O MP pede o CPF/CNPJ do titular na tokenização (o SDK usa o `customer.document`). A integração web "oficial" do MP é o Secure Fields deles; chamar `card_tokens` com o cartão a partir do nosso iframe é o caminho para integradores PCI (veja [Segurança](#segurança-e-pci)) |
| **PagBank** | cartão cifrado com `PagSeguro.encryptCard` (SDK deles, chave pública da conta) | É o cartão cifrado, não um token guardado. A documentação não fala em limite de reuso: o SDK gera um novo a cada envio | Não documentada | Só entra se a loja preencher a chave pública do PagBank no painel (o campo é opcional na API). Ainda não testado em sandbox real |
| **PayPal** | nada | n/a | n/a | É carteira: não recebe cartão neste SDK. O comprador aprova no PayPal e volta |

Consequências práticas:

- **Um token por tentativa.** A API usa o token de cada gateway uma vez por pagamento. Se o comprador clicar em pagar de novo, o SDK gera tokens novos.
- **Se um gateway não tokenizar** (fora do ar, chave errada, domínio não autorizado), o pagamento segue com os outros e o SDK avisa com `warning`. Esse gateway fica fora do fallback daquele pagamento.
- **Se nenhum tokenizar**, o `confirm` falha antes de chamar o seu servidor.

## Segurança e PCI

O que a loja recebe: bandeira, BIN de 6 dígitos, últimos 4, nome do titular e tokens. Nunca número, validade ou CVV. Os testes conferem isso em cada mensagem.

Como:

- O iframe é servido por **outra origem** (domínio da PayTrust). O navegador impede o site da loja de ler os campos. O frame se recusa a rodar se for aberto na mesma origem da loja.
- Mensagens entre site e iframe levam um canal aleatório e conferem origem e janela dos dois lados.
- O frame só fala com hosts fixos: API da PayTrust, `api.pagar.me`, `api.mercadopago.com` e o script do PagBank, travados por CSP. O site da loja não consegue trocar esses endereços. O build `--dev` (simulador) aceita outros endereços e **não pode ser publicado**.
- A API da PayTrust recusa qualquer requisição com algo que pareça número de cartão (`raw_card_number_rejected`).

**Ponto de atenção para produção (PCI DSS):** como os campos ficam num iframe da PayTrust e é o JavaScript da PayTrust que manda o cartão para os gateways, **a PayTrust passa a ser prestadora de serviço no escopo PCI DSS**, mesmo sem o cartão chegar aos servidores. É o preço da multi-tokenização: os iframes de cada gateway (Secure Fields do MP, por exemplo) não deixam um único cartão digitado virar token em outro gateway. Na prática:

- A loja fica no questionário mais simples (SAQ A), porque os campos estão num iframe de terceiro.
- A PayTrust precisa de avaliação PCI DSS como prestadora (SAQ D de prestador ou ROC, conforme volume) antes de operar com cartão real, e de controles sobre o deploy do iframe (integridade dos arquivos, CSP, revisão de mudanças, monitoramento).
- Sem a avaliação, a saída é o caminho B de [Dois caminhos para o cartão](#dois-caminhos-para-o-cartão) (campos do próprio gateway, sem fallback de cartão). Ainda não implementado.

Cabeçalhos para o host do iframe em produção (não dá para pôr no `<meta>`): `Content-Security-Policy: frame-ancestors https:` (ou a lista de lojas), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Strict-Transport-Security`, e cache com versão (`/frame/v1/`).

## Rodar localmente

```bash
npm ci
npm test                     # testes unitários (jsdom)
```

### Loja de exemplo

`examples/sandbox/` tem uma loja de verdade em duas origens, como em produção: a loja em `http://localhost:4300` e o "CDN" da PayTrust (SDK + iframe) em `http://localhost:4400`.

Com os **gateways simulados** (sem credenciais de sandbox):

```bash
node dev/mock-gateways.mjs &                          # tokenização e cobrança simuladas em :4010
# API da PayTrust apontando para o simulador (no repositório paytrust.api):
#   Gateways__Endpoints__PagarMe=http://localhost:4010/pagarme Gateways__Endpoints__MercadoPago=http://localhost:4010/mp dotnet run ...
eval "$(node scripts/setup-local-merchant.mjs)"      # cria loja de teste, conecta os gateways e exporta as chaves
npm run sandbox                                       # abre em http://localhost:4300
```

No simulador, os centavos decidem o resultado: `,13` faz a Pagar.me falhar e o Mercado Pago aprovar (fallback), `,51` recusa por saldo, o resto aprova.

Com **sandbox de verdade**: conecte as credenciais de teste dos gateways no painel, pegue as chaves `pk_test_`/`sk_test_` e rode `npm run build` (sem `--dev`) e `PAYTRUST_PUBLIC_KEY=... PAYTRUST_SECRET_KEY=... node examples/sandbox/server.mjs`. Para a Pagar.me, cadastre `localhost:4400` nos domínios autorizados da conta de teste.

### Teste de ponta a ponta

Chrome de verdade + loja de exemplo + API local + gateways simulados:

```bash
PAYTRUST_API_DIR=../paytrust.api bash scripts/e2e-local.sh
```

Sobe PostgreSQL (Docker), a API apontando para o simulador e roda `npm run test:e2e`. Os cenários: cartão aprovado (com tokens dos dois gateways e nada sensível no servidor da loja), fallback Pagar.me → Mercado Pago, recusa por saldo, cartão inválido que não sai do iframe, Pix e tentativa da página de ler o iframe.

## Publicação

Ainda não feito. Depende da escolha entre os [dois caminhos](#dois-caminhos-para-o-cartão); os passos abaixo valem para o caminho A:

1. Domínio do iframe e do script (ex.: `js.paytrust.com.br`) com os cabeçalhos acima.
2. `PAYTRUST_API_URL=https://... PAYTRUST_FRAME_URL=https://.../frame/v1/index.html npm run build` e publicar `dist/`.
3. Publicar o pacote no npm (hoje `private: true`).

## Estrutura

| Caminho | |
| --- | --- |
| `src/index.js`, `src/checkout.js`, `src/bridge.js` | SDK que roda no site da loja |
| `src/frame/` | Iframe de cartão e tokenizadores por gateway |
| `src/shared/` | Regras de cartão e protocolo de mensagens |
| `src/server/` | Ajudante para o servidor da loja |
| `dev/mock-gateways.mjs` | Gateways simulados |
| `examples/sandbox/` | Loja de exemplo |
| `test/unit`, `test/e2e` | Testes |
