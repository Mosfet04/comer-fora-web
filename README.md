# Copiloto do Parceiro · iFood Comer Fora (UI pública)

Interface web do case técnico "Copiloto do Parceiro Comer Fora": um chat para
restaurantes que hoje só fazem delivery e querem entender o Comer Fora.
Qualquer pessoa com o link usa, sem login.

> **Protótipo de case. Dados e regras fictícios.** Não é um produto do iFood.

O backend é um orquestrador de agentes ([agno](https://github.com/agno-agi/agno))
rodando no Azure, agente `copiloto-comer-fora`. Este repositório é só a UI
pública e o BFF que fica entre o browser e o orquestrador.

## Status

| Item | Estado |
| --- | --- |
| BFF `/api/chat` com streaming, validação, limites, erros sanitizados | feito, testado (unitário + browser contra um mock do agno) |
| Chat com indicador de tool, markdown seguro, Reenviar | feito, testado no browser |
| Feedback 👍/👎 (`/api/feedback`) | feito, testado |
| **Chips de fonte e selo "Fora da base"** | **pendente:** falta o formato real do resultado de `buscar_regras_comer_fora` (ver abaixo) |
| Teste contra o orquestrador real | contrato confirmado (multipart + Bearer + SSE, `RunError` real tratado, fixtures em `tests/fixtures/`); **run completo com tool call pendente** (cota do LLM esgotada em 2026-12-21) |
| Deploy no Vercel | feito: https://comer-fora-web.vercel.app (limites **em memória** até configurar o Upstash) |
| `/avaliacao` | adiada por decisão do autor |

O extrator de fontes (`src/lib/sources.ts`) é um stub que devolve vazio de
propósito: os nomes dos campos (`doc_id`, versão, revogada, `cobertura`) só
entram depois de ver um stream real, não por suposição.

## Rodar local

Requisitos: Node 20.9+ e pnpm.

```bash
pnpm install
cp .env.example .env.local   # preencha ORQ_BASE_URL e ORQ_RUN_KEY
pnpm dev                     # http://localhost:3000
```

Outros scripts: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`.

Sem as variáveis do Upstash o app sobe com limites **em memória** e loga um
aviso (`upstash_not_configured`). Serve para dev; no Vercel cada instância
teria o seu contador.

## Variáveis de ambiente

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `ORQ_BASE_URL` | sim | URL do orquestrador (sem barra final). |
| `ORQ_RUN_KEY` | sim | Chave com escopo de run. **Server-only**: nunca use `NEXT_PUBLIC_` em segredo. Também serve de segredo do HMAC que anonimiza o IP. |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | recomendado | Redis do Upstash (free) para rate limit e contadores de feedback. |
| `DAILY_GLOBAL_CAP` | não | Teto de mensagens por dia (UTC), todos os IPs somados. Padrão 500. |
| `EVALS_SOURCE_DIR` | não | Pasta de onde `pnpm evals:sync` (e o `pnpm build`) copia os relatórios de evals para `public/evals/`. |

## Como funciona

```
browser ──POST /api/chat──▶ BFF (Next, nodejs) ──multipart + Bearer──▶ orquestrador (agno)
   ▲                          │ 1 valida o corpo (zod)                       │
   │                          │ 2 limites por IP (10/min, 40/dia)            │
   └───── SSE filtrado ◀──────┤ 3 teto global diário                         │
                              │ 4 run com prazo total de 60 s ◀──────────────┘
                              └ 5 stream: só eventos/campos da lista de permissão,
                                  RunError reescrito, log sem texto
```

- **Streaming:** o BFF repassa o SSE evento a evento. O parser do browser
  (`src/lib/useAIResponseStream.ts`) é o do playground, que extrai objetos JSON
  completos do buffer.
- **Erros:** o BFF nunca repassa texto do backend. Sobrecarga do provedor
  chega de duas formas (HTTP 5xx do orquestrador, ou `RunError` dentro de um
  HTTP 200) e as duas viram a mesma mensagem com o botão **Reenviar**.
- **Logs:** uma linha JSON por pedido com `run_id`, status, latência e tamanho
  da mensagem. O logger só aceita valores escalares, de propósito. Nunca o
  texto, nunca o IP.
- **Anonimato:** `user_id` é um UUID gerado no browser (localStorage). O IP vira
  um HMAC antes de ir ao Redis.

## Decisões

- **Copiar, não reescrever.** Do `playgroundOrquestrador` (MIT) vieram o parser
  do stream, o `classifyRunErrors`, o `streamOrchestrator`, o markdown seguro
  (`SafeLink`) e a lógica de merge de tool calls. O `useAIStreamHandler` inteiro
  ficou de fora: é amarrado a zustand, nuqs, next-intl, sessões e modo team.
  Em seu lugar há um reducer puro (`src/lib/chat-state.ts`), testável sem React.
  Lista exata em `NOTICE`.
- **Lista de permissão no stream.** Só `RunStarted`, `RunContent`,
  `RunCompleted`, `RunCancelled`, `RunError` e `ToolCall*`, e só os campos que a
  UI usa. Mensagens do sistema, instruções e metadados do agno não saem do
  servidor.
- **Limites em Redis, com rede de segurança.** Se o Upstash falhar no meio do
  pedido, cai para a memória em vez de derrubar o app. O teto global só é
  incrementado depois dos limites por IP, para IP bloqueado não gastar o teto de
  todo mundo.
- **Feedback:** um voto por `run_id` (`SET NX`); depois `INCR` em
  `feedback:util` ou `feedback:nao_util`. O schema é estrito e recusa qualquer
  campo extra, então o texto da pergunta não tem como chegar.
- **CSP com `'unsafe-inline'` em scripts.** O Next injeta scripts inline para
  hidratar; sem nonce (middleware) um `script-src 'self'` puro quebraria os
  botões em silêncio. É o custo de manter simples.
- **Sem indexação** (`noindex`): são regras fictícias.

## Deploy no Vercel

1. Crie o banco em [console.upstash.com](https://console.upstash.com) (Redis,
   free) e copie a REST URL e o REST token.
2. No Vercel, importe o repositório (framework detectado: Next.js).
3. Em **Settings → Environment Variables**, cadastre `ORQ_BASE_URL`,
   `ORQ_RUN_KEY`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` e,
   se quiser mudar, `DAILY_GLOBAL_CAP`.
4. A rota `/api/chat` declara `maxDuration = 90` (o run tem prazo de 60 s).
   **Confira o limite de duração do seu plano**; se for menor que 90 s, baixe o
   valor em `src/app/api/chat/route.ts`.
5. Depois do deploy: abra o link, clique numa pergunta sugerida, mande um 👍 e
   confira no Upstash os contadores `feedback:util` / `feedback:nao_util`.

## Relatório de evals (`/avaliacao`)

A página lê JSON de `public/evals/`. **Esses arquivos precisam estar no
repositório**: o build do Vercel roda a partir do git e não enxerga pastas
irmãs do seu computador, então `EVALS_SOURCE_DIR` só funciona num build local.
Fluxo: rode `EVALS_SOURCE_DIR=<pasta dos relatórios> pnpm evals:sync`, confira
o que entrou em `public/evals/` e faça o commit do JSON junto com o deploy.

## Origem e licença

Código reaproveitado de
[Mosfet04/playgroundOrquestrador](https://github.com/Mosfet04/playgroundOrquestrador),
licença MIT (aviso de copyright original preservado em `LICENSE`; arquivos
copiados listados em `NOTICE`).
