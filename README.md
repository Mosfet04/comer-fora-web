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
| Chips de fonte e selo "Fora da base" | feito, a partir do resultado real das tools (runs gravados em `tests/fixtures/run-*.sse`); ver "Fontes e cobertura" em Decisões |
| Teste contra o orquestrador real | feito: runs completos com tool call, simulação, conflito de versões, `cobertura: "baixa"` e `RunError` real, todos gravados como fixtures |
| Deploy no Vercel | feito: https://comer-fora-web.vercel.app (limites e contadores no Redis do Upstash, lido do par `KV_REST_API_*` que a integração do Vercel injeta) |
| `/avaliacao` | adiada por decisão do autor |

## Rodar local

Requisitos: Node 20.9+ e pnpm.

```bash
pnpm install
cp .env.example .env.local   # preencha ORQ_BASE_URL e ORQ_RUN_KEY
pnpm dev                     # http://localhost:3000
```

Outros scripts: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`.

Sem Redis configurado o app sobe com limites **em memória** e loga um aviso
(`upstash_not_configured`, com o motivo). Serve para dev; no Vercel cada
instância teria o seu contador. Com Redis, o log de partida traz
`redis_configured` e a origem da configuração (nunca o valor).

## Variáveis de ambiente

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `ORQ_BASE_URL` | sim | URL do orquestrador (sem barra final). |
| `ORQ_RUN_KEY` | sim | Chave com escopo de run. **Server-only**: nunca use `NEXT_PUBLIC_` em segredo. Também serve de segredo do HMAC que anonimiza o IP. |
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | recomendado | Redis do Upstash (free) para rate limit e contadores de feedback. O par REST do console. |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` | alternativa | O mesmo Redis quando criado pela integração Upstash do Vercel (ela injeta essas variáveis). Vale se o par acima não estiver definido. `KV_REST_API_READ_ONLY_TOKEN`, `KV_URL` e `REDIS_URL` não são usados: o token só de leitura não grava e as outras são strings TCP. |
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
  chega de duas formas (HTTP 429/502/503 do orquestrador, ou `RunError` dentro
  de um HTTP 200) e as duas viram a mesma mensagem com o botão **Reenviar**.
  Um HTTP 500 do orquestrador não é sobrecarga: a UI mostra "indisponível" (ver
  "Falhas de run" em Decisões).
- **Logs:** uma linha JSON por pedido (`chat`) com `run_id`, status, latência e
  tamanho da mensagem, mais uma linha `run_error` quando o run falha (ver
  "Falhas de run" em Decisões). O logger só aceita valores escalares, de
  propósito. Nunca o texto, nunca o IP.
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
- **Limites em Redis, com rede de segurança.** Se o Upstash der erro **ou
  demorar mais de 3 s**, o pedido segue com o limite em memória daquela
  instância (e o log traz `limits_backend_error` com o motivo: `timeout`,
  `auth`, `network` ou `other`, nunca a mensagem). Sem prazo, um Redis
  inalcançável pendurava o chat inteiro antes do prazo do orquestrador começar.
  O feedback, que só faz sentido no Redis, responde 503 e o botão desfaz o voto. O teto global só é
  incrementado depois dos limites por IP, para IP bloqueado não gastar o teto de
  todo mundo.
- **Feedback:** um voto por `run_id` (`SET NX`); depois `INCR` em
  `feedback:util` ou `feedback:nao_util`. O schema é estrito e recusa qualquer
  campo extra, então o texto da pergunta não tem como chegar.
- **CSP com `'unsafe-inline'` em scripts.** O Next injeta scripts inline para
  hidratar; sem nonce (middleware) um `script-src 'self'` puro quebraria os
  botões em silêncio. É o custo de manter simples.
- **Fontes e cobertura** (`src/lib/sources.ts`). Tudo sai do **resultado das
  tools**, nunca do texto que o modelo escreveu. O nome da tool chega com
  prefixo de namespace (`comer_fora__buscar_regras_comer_fora`), então a
  comparação é pelo nome sem prefixo.
  - Chip `doc_id · vX.Y.Z` único por `doc_id@versao`: a mesma regra volta em
    vários trechos e em várias chamadas. A versão chega sem "v" (`2.0.0`).
  - `status` diferente de `vigente` (hoje só `revogado`) vira chip cinza com o
    rótulo "revogada", depois das vigentes.
  - Na simulação (`simular_giftback`) o chip é a regra usada (`regra.doc_id` e
    `regra.versao` do resultado).
  - `cobertura: "baixa"`: selo **Fora da base** e **nenhum chip**. A busca devolve
    os 5 trechos mais próximos mesmo sem cobertura, mas o agente responde
    "não sei" e esses trechos não sustentam a resposta.
  - Com várias buscas no mesmo run, o selo só aparece se **todas** vieram com
    cobertura baixa. Se o agente reformulou e a segunda cobriu, a resposta está
    fundamentada.
  - Limite conhecido: pergunta sem relação com o Comer Fora (ex.: a Copa de 1994)
    o agente recusa **sem chamar tool**. Sem resultado não há `cobertura` para
    ler, então não aparece selo nem chip; só o texto "não sei".
- **Falhas de run** (`src/lib/run-error.ts`). Todo run que falha gera uma linha
  `run_error` no log e soma 1 no contador do dia.
  - Contam: `RunError` do orquestrador (que chega dentro de um HTTP 200),
    conexão cortada ou prazo estourado no meio do stream, stream que fechou sem
    `RunCompleted`, resposta não-2xx e fetch sem resposta. Não contam: o browser
    sair e o 429 do nosso próprio limite.
  - Campos do log: `run_id`; `event` (o que revelou a falha: `RunError`,
    `stream_exception`, `stream_closed`, `http_status`, `fetch_failed`); `code`
    (`overloaded`, `quota`, `timeout`, `other`); `phase` (`before_stream`,
    `before_tool`, `in_tool`, `after_tool`); `latency_ms` até o erro;
    `upstream_status` (HTTP do orquestrador, 200 num `RunError`);
    `provider_code` e `provider_status` (ex.: 503 e `UNAVAILABLE`, lidos de dentro
    do erro do provedor); `error_type`, `error_class` e `error_code`;
    `content_len`; `last_event`; `tools_started`, `tools_completed` e
    `content_events` (maior que 0 quer dizer que o erro veio no meio da resposta).
  - **Nunca o texto.** Cada campo é um número num intervalo, um item de lista
    fechada ou um identificador só de letras e `_`. Mensagem, URL, host ou chave
    que o provedor ecoe não cabem nesses formatos e são descartados.
    `tests/chat-route-observability.test.ts` chama a rota com as fixtures reais e
    falha se a pergunta, o texto do erro, o IP, a chave ou o host aparecerem em
    qualquer linha do log.
  - **Contador:** `errors:<yyyy-mm-dd>:<codigo>` no Redis (dia UTC, `INCR`, sem
    TTL: são no máximo 4 chaves por dia). É gravado depois da resposta, em
    `after()`, porque o Vercel pode congelar a função assim que o stream fecha.
    Se o Redis falhar, sai um aviso `error_counter_failed` e a linha `run_error`
    continua sendo o registro. Sem Redis o contador fica em memória, por instância.
  - **Taxa de erro do dia** = soma de `errors:<yyyy-mm-dd>:*` ÷ `runs:<yyyy-mm-dd>`.
    `runs:<dia>` (`INCR`, sem TTL) conta cada pedido que chega a chamar o
    orquestrador, com sucesso ou com erro: quem foi barrado antes (corpo
    inválido, limite por IP, teto global) fica de fora, como o contador de erros
    também deixa. É gravado em `after()`, igual ao de erros. Não dá para usar
    `cf:cap:<dia>` de denominador: ele expira em 48 h. Se o Redis falhar, sai o
    aviso `run_counter_failed` e o dia fica com um pedido a menos.
  - **A mensagem da UI sai do código contado.** Nas falhas antes do stream o BFF
    devolve no corpo o mesmo `kind` que vai para `errors:<dia>:<codigo>`, e o
    navegador escolhe o texto por ele: `overloaded` = "sobrecarregado",
    `timeout` = "demorou mais", `other` = "indisponível" (HTTP 500 do
    orquestrador, rede fora, chave recusada). Sem esse corpo (erro da própria
    plataforma) vale o status HTTP.
- **Sem indexação** (`noindex`): são regras fictícias.

## Deploy no Vercel

1. Crie o banco em [console.upstash.com](https://console.upstash.com) (Redis,
   free) e copie a REST URL e o REST token.
2. No Vercel, importe o repositório (framework detectado: Next.js).
3. Em **Settings → Environment Variables**, cadastre `ORQ_BASE_URL`,
   `ORQ_RUN_KEY`, o Redis (a integração Upstash do Vercel já injeta
   `KV_REST_API_URL`/`KV_REST_API_TOKEN`; ou cadastre
   `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`) e, se quiser mudar,
   `DAILY_GLOBAL_CAP`. Variável nova só vale num deploy novo.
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
