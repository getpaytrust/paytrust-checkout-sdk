#!/usr/bin/env bash
# Sobe API local (com gateways simulados) + roda o teste de ponta a ponta do SDK.
#
# Pré-requisitos: Node 20+, .NET 10 SDK, Docker (ou PostgreSQL 16 em localhost:5432 com usuário/senha paytrust)
# e Google Chrome (ou CHROME_PATH apontando para um Chromium).
#
# Uso: PAYTRUST_API_DIR=../paytrust.api bash scripts/e2e-local.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
API_DIR="${PAYTRUST_API_DIR:-$HERE/../paytrust.api}"
[[ -d "$API_DIR/src/Paytrust.Api" ]] || { echo "Não achei a API em $API_DIR. Clone getpaytrust/paytrust.api ou defina PAYTRUST_API_DIR."; exit 1; }

PIDS=()
cleanup() { kill "${PIDS[@]}" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

cd "$HERE"
[[ -d node_modules ]] || npm ci

# 1. Gateways simulados (tokenização + cobrança)
node dev/mock-gateways.mjs > /tmp/paytrust-mock.log 2>&1 & PIDS+=($!)

# 2. Banco
if ! pg_isready -h localhost -p 5432 >/dev/null 2>&1; then
  (cd "$API_DIR" && docker compose up -d >/dev/null)
  for _ in $(seq 1 30); do pg_isready -h localhost -p 5432 >/dev/null 2>&1 && break; sleep 1; done
fi

# 3. API apontando para o simulador (segredos efêmeros, só para este teste)
if ! curl -fs http://localhost:5035/health >/dev/null 2>&1; then
  (
    cd "$API_DIR"
    export ConnectionStrings__Paytrust="Host=localhost;Database=paytrust;Username=paytrust;Password=paytrust"
    export Auth__JwtSigningKey="$(openssl rand -base64 48)"
    export Encryption__ActiveKeyId=k1 Encryption__MasterKeys__k1="$(openssl rand -base64 32)"
    export Webhooks__SigningKey="$(openssl rand -base64 48)" Webhooks__PublicBaseUrl=http://localhost:5035
    export Gateways__Endpoints__PagarMe=http://localhost:4010/pagarme Gateways__Endpoints__MercadoPago=http://localhost:4010/mp
    export ASPNETCORE_ENVIRONMENT=Development ASPNETCORE_URLS=http://localhost:5035
    dotnet run --project src/Paytrust.Api --no-launch-profile > /tmp/paytrust-api.log 2>&1
  ) & PIDS+=($!)
  echo -n "Subindo a API"; for _ in $(seq 1 180); do curl -fs http://localhost:5035/health >/dev/null 2>&1 && break; echo -n "."; sleep 1; done; echo
  curl -fs http://localhost:5035/health >/dev/null || { tail -30 /tmp/paytrust-api.log; exit 1; }
else
  echo "Usando a API que já está em http://localhost:5035 (ela precisa estar apontando para o simulador em :4010)."
fi

# 4. Teste
npm run test:e2e
