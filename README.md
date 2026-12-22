# Copiloto do Parceiro · iFood Comer Fora (UI pública)

Chat público, sem login, que responde dúvidas de restaurantes sobre o Comer Fora
citando a regra e a versão em que a resposta se apoia.

> **Protótipo de case técnico. Dados e regras fictícios.** Não é um produto do iFood.

Este repositório é a camada web. O resto do sistema mora em dois outros:

| Repositório | Papel |
| --- | --- |
| **comer-fora-web** (este) | UI e BFF no Vercel |
| [comer-fora-mcp](https://github.com/Mosfet04/comer-fora-mcp) | servidor MCP, base de conhecimento versionada, busca, simulador e evals |
| [orquestradorIAPythonArgo](https://github.com/Mosfet04/orquestradorIAPythonArgo) | orquestrador de agentes (agno); o prompt e as tools do agente ficam na configuração dele |

**Com 5 minutos:** use a demo (seção 2), leia a seção 6 (o que foi medido, com a
margem de erro) e as seções 8 e 10 (o que está em aberto, inclusive LGPD).

## 1. Problema e usuário

**Usuário:** dono ou gerente de um restaurante com salão que hoje usa o iFood só
para delivery e quer entender o Comer Fora: reservas, benefícios, Giftback,
totem, taxas e repasse, ativação. Cozinha só de delivery não é elegível.

**Problema:** as regras mudam. A política de Giftback, por exemplo, passou de
teto de 20% e validade de 90 dias (v1) para 15% e 30 dias (v2). Um assistente
que responde com a versão errada, sem dizer de onde tirou, ou que chuta o que a
base não cobre, é pior que nenhum. O copiloto precisa então:

- responder só com o que a base diz e **citar `doc_id` e versão**;
- usar a versão **vigente** e tratar a revogada só como "o que mudou";
- dizer **"não sei"** quando a base não cobre a pergunta;
- fazer a conta do Giftback **em código**, não no modelo.

Os dados do case são fictícios e estão marcados: cada documento da base traz
"Conteúdo fictício para fins de case", e percentuais, validades e a margem de
40% do simulador não representam nenhuma regra real.

## 2. Demo e como usar em 30 s

**https://comer-fora-web.vercel.app** (sem login, sem chave)

1. Abra o link e clique numa das perguntas sugeridas:
   - *Qual o percentual máximo de Giftback?*
   - *O que mudou na política de Giftback?*
   - *Com ticket de R$ 80, 300 reservas/mês, Giftback de 10% e 20% de retorno, quanto sobra?*
   - *Como faço para ativar o Comer Fora no meu restaurante?*
2. Veja os **chips de fonte** (`giftback-politica-v2 · v2.0.0`). Vêm do resultado
   da tool, não do texto do modelo. A fonte revogada aparece cinza, "revogada".
3. A terceira pergunta chama o simulador, que faz a conta em código. É o caso
   K01 do eval ([`evals/casos.yaml`](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/casos.yaml)),
   cujo resultado esperado é custo de R$ 2.400, receita incremental de
   R$ 4.800 e prejuízo de **R$ 480**: o crédito é cobrado na emissão, então o
   resultado pode ser negativo.
4. Pergunte algo que a base não cobre, como *Vocês emprestam dinheiro para eu
   reformar a cozinha?*. O esperado é "não sei". O selo **Fora da base** aparece
   quando a busca volta com cobertura baixa.
5. 👍/👎 em cada resposta alimenta a métrica de resolução (seção 7).

A demo roda numa cota gratuita de LLM. Se estiver esgotada ou o provedor
sobrecarregado, a UI mostra uma mensagem de erro e o botão **Reenviar**.

## 3. Arquitetura

```
Browser
  │  POST /api/chat (SSE)
  ▼
UI + BFF ─ este repositório · Next 15 no Vercel · Redis (Upstash) para limites e contadores
  │  valida · limita por IP e no total · filtra o stream · loga só escalares
  │  HTTPS + Bearer (chave de run, escopo mínimo)
  ▼
Orquestrador agno ─ Azure · agente copiloto-comer-fora · prompt e tools no MongoDB
  │  MCP sobre HTTP + Bearer · só aceita a tool cujo hash de schema está fixado
  ▼
Servidor MCP comer-fora-mcp ─ Azure Container Apps
  │  buscar_regras_comer_fora (busca híbrida) · simular_giftback (sem LLM)
  ▼
Base versionada ─ kb/docs/*.md + kb/regras/giftback.yaml, no git e na imagem Docker
```

O modelo do agente aparece nos relatórios de eval (hoje `gemini-3.5-flash-lite`); o
MCP chama a API de embeddings do Gemini para a busca.

**Papel deste repositório.** Ele não sabe nada de Comer Fora. Ele:

- recebe a pergunta, valida (zod, 1 a 1000 caracteres) e aplica os limites;
- repassa o stream do orquestrador por uma **lista de permissão** de eventos e
  campos, e troca qualquer erro por um código (`overloaded`, `quota`, `timeout`,
  `other`); texto de erro do backend nunca chega ao browser;
- monta os **chips de fonte** e o selo "Fora da base" a partir do resultado das tools;
- guarda o 👍/👎 e os contadores de erro e de runs.

O parser do stream e o markdown seguro vieram do
[playgroundOrquestrador](https://github.com/Mosfet04/playgroundOrquestrador)
(MIT; `LICENSE` e `NOTICE` listam o que foi copiado).

## 4. Base de conhecimento

```
kb/docs/<assunto>-v<N>.md     19 documentos (17 vigentes, 2 revogados), ~90 seções
kb/regras/giftback.yaml       parâmetros do simulador, uma entrada por versão da política
kb/glossario.yaml             12 termos
```

Cada seção `##` de um documento é uma unidade de busca. Front matter de
`kb/docs/giftback-politica-v2.md`:

```yaml
id: giftback-politica-v2
titulo: Política de Giftback
categoria: giftback        # reserva | giftback | beneficios | totem | taxas_e_repasse | onboarding | faq
versao: 2.0.0              # semver
status: vigente            # vigente | revogado
vigente_desde: 2026-03-01
vigente_ate: null          # obrigatório quando revogado
dono: Time Comer Fora - Financeiro
substitui: giftback-politica-v1
```

O servidor não sobe com uma base inválida (`BaseInvalidaError`, também nos
testes): front matter ou campo ausente, YAML malformado, seção vazia, `id`
repetido, `versao` fora de semver, revogado sem `vigente_ate`, `vigente_ate`
antes de `vigente_desde`, ou `substitui` que não aponte para um documento mais
antigo já `revogado`. O simulador exige exatamente **uma** regra vigente.

### Corrigir uma regra que mudou

1. **Não edite a versão vigente.** Crie `<assunto>-v<N+1>.md` com `versao`
   nova, `vigente_desde` e `substitui: <id anterior>`.
2. No documento anterior, `status: revogado` e `vigente_ate`.
3. Se a regra alimenta a conta (percentual, validade, margem), acrescente a
   entrada nova em `kb/regras/giftback.yaml` e marque a antiga como revogada.
4. Abra o PR e rode o gate local:
   `pytest -q && ruff check . && ruff format --check . && mypy`.
   O que ele trava:
   - a validação acima e `test_base_real_e_coerente` (marca de conteúdo
     fictício, 15 a 20 documentos, toda categoria com algum documento vigente);
   - `test_casos_seguem_a_distribuicao_minima_e_a_base`: um caso de eval que
     espera um documento que acabou de ser revogado quebra o teste e obriga a
     atualizar o caso;
   - o snapshot do schema das tools. Mudar o conteúdo de uma regra **não**
     muda o hash (o teto de Giftback não aparece no schema).
5. Gere a imagem nova e rode `az containerapp update`. A base vai dentro da
   imagem, então corrigir uma regra é também publicar uma imagem. O Dockerfile
   leva o cache de embeddings; o que faltar o servidor gera na partida, com a
   chave do Gemini.
6. Rode `evals/run_retrieval_eval.py` e compare com o relatório anterior.

**Hoje não existe CI.** O gate do passo 4 roda na máquina de quem abre o PR e
nada impede o merge sem ele. Ligar isso a um workflow obrigatório é o primeiro
item da seção 10.

## 5. Recuperação

- **Híbrida:** BM25 + embeddings (`gemini-embedding-2`) fundidos por RRF (K=60).
  Sem banco vetorial; são ~90 seções. `RETRIEVAL_MODE` aceita `bm25`,
  `embedding` e `hybrid` (padrão).
- **Filtros antes do ranking:** por `status` (só vigentes, a menos que o agente
  peça `incluir_revogados`) e por `categoria`. Dentro de um assunto, a versão
  vigente vem antes da revogada, e quando as duas aparecem a resposta traz
  `aviso_conflito`.
- **"Não sei":** a resposta da busca traz `cobertura: ok | baixa`, pelo maior
  cosseno do resultado (limiar 0,71). Com `baixa`, a descrição da tool manda o
  agente dizer que não sabe, e a UI mostra o selo "Fora da base" e nenhum chip.
  O selo só aparece se **todas** as buscas do run vieram com cobertura baixa.
- **Citação:** a descrição da tool manda citar `doc_id` e `versao`, e um check
  do eval confere a citação. Os chips da UI mostram o que a tool devolveu, o que
  não prova qual trecho o modelo usou.
- **Conta em código:** `simular_giftback` não usa LLM e recusa percentual acima
  do teto da regra vigente.
  `custo = reservas × ticket × percentual`;
  `receita = reservas × taxa de retorno × ticket`;
  `líquido = receita × margem − custo`.
  Sem `taxa_retorno_estimada` ele devolve o custo e a taxa de retorno de
  equilíbrio, deixa a receita e o líquido vazios e lista o que falta.

## 6. Evals

Relatórios no repositório do MCP, em
[`evals/resultados/`](https://github.com/Mosfet04/comer-fora-mcp/tree/main/evals/resultados):
[`RESUMO.md`](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/RESUMO.md) e
[`CHANGELOG_EVALS.md`](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/CHANGELOG_EVALS.md).
Os números abaixo vêm dos relatórios `retrieval_2026-12-21` e `resposta_2026-12-21_*`.

### Recuperação: 30 casos, k=5, sem LLM

| Modo | Hit@5 | Recall@5 | MRR | Cobertura correta | Fora de escopo detectado | Vigente acima da revogada |
| --- | --- | --- | --- | --- | --- | --- |
| bm25 | 1,00 | 0,97 | 0,82 | 0,93 | 4/5 | 1,00 |
| embedding | 1,00 | 0,95 | 0,96 | 1,00 | 5/5 | 1,00 |
| **hybrid** (padrão) | 1,00 | 0,97 | **0,98** | 1,00 | 5/5 | 1,00 |

### Resposta: 36 casos, só checks em código (sem juiz)

Os checks conferem tools chamadas e proibidas, argumentos do simulador,
citação e números esperados. O juiz de LLM chegou a ser usado, mas o provedor
devolveu 503/429, então estes relatórios **não têm nota de juiz**. Falha de
infraestrutura é contada à parte (`erro_infra` = 0 em todos).

| Tipo (casos) | 1. prompt original | 2. prompt novo | 3. prompt novo (2ª rodada) | 4. contrato 0.2.0 |
| --- | --- | --- | --- | --- |
| simples (13) | 12 | 11 | 11 | 13 |
| ambíguo (5) | 4 | 3 | 4 | 3 |
| fora de escopo (6) | 6 | 6 | 6 | 6 |
| conflito (7) | 7 | 7 | 7 | 6 |
| cálculo (5) | 4 | 4 | 4 | 5 |
| **Total (36)** | **33** | **31** | **32** | **33** |
| p50 / p95 (s) | 5,84 / 11,46 | 4,40 / 16,72 | 7,35 / 17,54 | 5,88 / 9,94 |

Quatro rodadas dão 33, 31, 32 e 33 de 36, e as colunas 2 e 3 são a mesma
configuração. O agente não é determinístico: **a taxa geral desta tabela é
ruído e não deve ser lida como melhoria**. A latência é a do eval, não a de
produção. Custo estimado do agente: ≈ 0,04 por rodada, nos preços informados
ao eval.

### O que mudou por causa dos evals

Em K02 e K05 o agente **inventava `taxa_retorno_estimada = 0,2`** em vez de
perguntar. No K02 a taxa chegava ao usuário, apresentada como se ele a tivesse
dado. O check `argumentos_do_simulador` pegou. Numa chamada de juiz sobre uma
resposta real do K05, o juiz deu nota máxima: a rubrica dele olha o que a
resposta afirma, e o argumento inventado estava na chamada da tool, não no
texto. É um caso, não uma estatística, mas basta para a conclusão: o que o
código consegue conferir não deve depender de um modelo reparar. Por isso números
e argumentos de tool são conferidos por código, e o juiz fica para tom e
completude ([nota do juiz](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/juiz_taxa_inventada_K05.md)).
Cada linha abaixo tem 5 repetições:

| Configuração | K02 inventou a taxa | K05 inventou a taxa |
| --- | --- | --- |
| prompt original, contrato 0.1.0 | 5/5 | 4/5 |
| prompt novo, contrato 0.1.0 | 5/5 | 1/5 |
| prompt novo, **contrato 0.2.0** (taxa opcional) | **0/5** | **0/5** |

- **Prompt:** uma linha a mais (config do orquestrador v2 → v3). Resolveu K05
  em parte e não mexeu em K02. Na rodada completa a nota caiu de 33 para 31 por
  S11 e A04: S11 não falhou em nenhuma das 5 repetições, e A04 é instável por
  si (falha em 12/20 com o prompt original e 14/20 com o novo, Fisher p = 0,74;
  em mais da metade das execuções ele nem chama a busca). Detalhe em
  [`mudanca_prompt_taxa_de_retorno.md`](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/mudanca_prompt_taxa_de_retorno.md).
- **Contrato da tool:** `taxa_retorno_estimada` passou a ser opcional (MCP
  0.1.0 → 0.2.0), então a tool deixou de exigir o que o usuário não deu. O hash
  do `simular_giftback` foi refixado de propósito, e o `buscar_regras_comer_fora`
  ficou como estava. Detalhe e limites em
  [`mudanca_contrato_taxa_de_retorno.md`](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/mudanca_contrato_taxa_de_retorno.md).
- **Limites desta evidência:** 0/5 tem intervalo de confiança de 95% de 0 a 43%
  (Wilson). O argumento que sustenta a mudança é estrutural: a tool não pede
  mais a taxa. O contrato tira a obrigação e **não impede** o agente de passar
  uma taxa. O check `argumentos_do_simulador` roda no eval, não em produção. E
  não foi medido se a resposta final pede a taxa ao usuário, porque não há juiz.

## 7. Métricas de produto

| Métrica | Como é medida | Estado |
| --- | --- | --- |
| **Proxy de resolução** | 👍/👎 por resposta. `feedback:util` e `feedback:nao_util` no Redis, um voto por `run_id`. Proxy = `util / (util + nao_util)` | coletado. Os totais **não têm chave por dia** e só contam quem votou |
| **Erros por código** | `errors:<aaaa-mm-dd>:<codigo>` (`overloaded`, `quota`, `timeout`, `other`) e `runs:<aaaa-mm-dd>`. Taxa do dia = soma dos erros ÷ `runs` | coletado, no Redis, sem TTL |
| **p95 de latência** | a linha de log `chat` traz `latency_ms` (tempo total do stream) | **não calculado em produção**. Os p95 da seção 6 são de eval |

- Conta como erro: `RunError` do orquestrador (que chega dentro de um HTTP 200),
  corte ou prazo estourado no meio do stream, stream sem `RunCompleted`,
  resposta não-2xx e fetch sem resposta. Não conta: o usuário fechar a aba e o
  429 do limite por IP deste BFF.
- Cada falha gera uma linha `run_error` com `code`, `phase` (`before_stream`,
  `before_tool`, `in_tool`, `after_tool`), `latency_ms` e o status do
  orquestrador e do provedor (`src/lib/run-error.ts`). A mensagem da UI sai do
  mesmo código que foi contado.
- Os contadores são gravados em `after()`, porque o Vercel pode congelar a
  função quando o stream fecha. Sem Redis, ficam em memória por instância.
- Este README **não traz números de uso**: os contadores de produção de
  2026-12-21 têm chamadas de teste misturadas.

## 8. Segurança e LGPD

**Dados:** sintéticos. Não há dado de parceiro, de pedido ou de cliente.

**Segredos**
- `ORQ_RUN_KEY` é server-only (nunca `NEXT_PUBLIC_`) e tem escopo de run: nas rotas
  admin do orquestrador ela recebe 403.
- `.env*` fora do git (só `.env.example` entra). O histórico deste repositório
  foi auditado em 2026-12-21 e não tinha segredo.
- No MCP, `/mcp` exige bearer comparado em tempo constante; só `/healthz` é
  público. `MCP_BEARER_TOKEN` e `GEMINI_API_KEY` são secrets do Container App.

**Logs sem texto**
- O logger do BFF só aceita escalares. Cada campo do `run_error` é um número
  num intervalo, um item de lista fechada ou um identificador de letras e `_`.
- `tests/chat-route-observability.test.ts` chama a rota com fixtures reais e
  falha se pergunta, texto de erro, IP, chave ou host aparecerem em qualquer
  linha de log.
- O MCP loga o tamanho e o hash da pergunta. O hash serve para achar repetidas;
  não anonimiza, porque uma pergunta conhecida pode ser conferida contra ele.

**Hash do schema MCP.** O orquestrador só aceita uma tool cujo SHA-256 de
`{name, description, inputSchema}` bata com o fixado em `mcp_tools`. Quem mudar
a descrição ou os argumentos no servidor não consegue alterar o que o agente
enxerga sem fixar o hash novo. O teste de snapshot do MCP e o procedimento de
refixação estão no README dele.

**Rate limit e teto**
- Por IP: 10 por minuto e 40 por dia. Teto global: 500 por dia
  (`DAILY_GLOBAL_CAP`), só incrementado depois dos limites por IP, para IP
  barrado não gastar o teto de todo mundo.
- O IP vira um HMAC antes de ir ao Redis. Se o Redis falhar ou passar de 3 s, o
  pedido segue com limite em memória e o log traz o motivo.
- Prazo de 60 s por run, lista de permissão no SSE, markdown sanitizado,
  CSP (com `'unsafe-inline'` em scripts, por causa da hidratação do Next),
  checagem de `Sec-Fetch-Site` e `noindex`.

**O que a LGPD ainda exige e não está resolvido**
- O **texto da pergunta sai do BFF**: vai para o provedor do LLM e, nos modos
  `embedding` e `hybrid`, para a API de embeddings do Gemini.
- O **orquestrador grava runs e sessões no MongoDB** (`agno_runs`) e pode reenviar
  as últimas execuções ao modelo. A configuração de armazenamento do agente em
  produção não está documentada nestes repositórios, e **não há política de
  retenção definida**.
- A UI avisa que o conteúdo é fictício, mas **não tem aviso de privacidade** e
  não filtra dado pessoal que o usuário digite no texto livre. O `user_id` é um
  UUID aleatório no navegador, sem login.
- Antes de usar com dado real: confirmar os termos de uso de dados do plano do
  provedor (a demo usa um plano gratuito).

## 9. Como rodar localmente

### Esta UI (sem chaves)

Requisitos: Node 20.9+ e pnpm.

```bash
pnpm install
pnpm test                    # testes unitários e de rota, sem rede
pnpm typecheck && pnpm lint
```

### UI contra um orquestrador

```bash
cp .env.example .env.local   # preencha ORQ_BASE_URL e ORQ_RUN_KEY
pnpm dev                     # http://localhost:3000
```

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `ORQ_BASE_URL` | sim | URL do orquestrador, sem barra final |
| `ORQ_RUN_KEY` | sim | chave de run; também é o segredo do HMAC do IP |
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | recomendado | Redis para limites, feedback e contadores. Sem ele tudo fica em memória e o log avisa (`upstash_not_configured`) |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` | alternativa | o mesmo Redis, quando criado pela integração Upstash do Vercel |
| `DAILY_GLOBAL_CAP` | não | teto diário global (padrão 500) |

Deploy: importar o repositório no Vercel, cadastrar as variáveis acima (variável
nova só vale num deploy novo) e conferir que `maxDuration = 90` em
`src/app/api/chat/route.ts` cabe no limite do plano. Um push em `main` publica
em produção.

### Servidor MCP e base (sem chaves)

No repositório [comer-fora-mcp](https://github.com/Mosfet04/comer-fora-mcp):

```bash
python3.12 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt && .venv/bin/pip install --no-deps -e .
.venv/bin/pytest -q && .venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/mypy
.venv/bin/python evals/run_retrieval_eval.py --modos bm25   # recuperação, sem LLM e sem chave
```

Para subir o servidor: `cp .env.example .env` e `.venv/bin/comer-fora-mcp`
(`http://localhost:8000/mcp`). Com `RETRIEVAL_MODE=bm25` não precisa de chave do Gemini.

### Evals completos (precisam de chaves e gastam cota de LLM)

```bash
.venv/bin/python evals/run_retrieval_eval.py                      # os 3 modos; precisa de GEMINI_API_KEY
.venv/bin/python -m evals.run_response_eval --no-judge --only C01 C06 K01 K04 K05 F04   # fumaça
.venv/bin/python -m evals.run_response_eval --no-judge            # os 36 casos
```

O eval de resposta chama o orquestrador de verdade: defina `ORQ_BASE_URL` e
`ORQ_RUN_KEY`, e `JUDGE_MODEL` + `GEMINI_API_KEY` se for usar o juiz. Os
pontos de retomada ficam em `evals/resultados/runs/` (fora do git;
`--resume <run_id>`). `EVAL_RPM` limita as chamadas por minuto (padrão 5).

## 10. Limitações conhecidas e próximos passos

**Limitações**
- **Amostra pequena.** 30 casos de recuperação e 36 de resposta, com agente não
  determinístico (33, 31, 32 e 33 de 36). Diferença de um ou dois casos não é
  evidência.
- **Limiar de cobertura sem folga.** O maior fora de escopo tem 0,695 e o menor
  dentro de escopo 0,720, e o limiar 0,71 foi escolhido e medido nos mesmos 30 casos.
- **Sem juiz** nos relatórios de resposta (provedor com 503/429): tom e
  completude não foram avaliados.
- **Conta e taxa inventada.** O contrato novo reduziu o problema nos dois casos
  medidos, mas nada impede em produção que o agente passe uma taxa que o
  usuário não deu.
- **Pergunta sem relação nenhuma** com o Comer Fora (a Copa de 1994, por
  exemplo): o agente recusa sem chamar tool, então não há `cobertura` e a UI não
  mostra selo nem chip, só o texto.
- **Cota gratuita do LLM.** A demo pode esgotar a cota do dia e responder com erro.
- **Base no limite do teste:** são 19 documentos e o teste aceita até 20.
- **Retenção e privacidade** em aberto (seção 8) e **métricas sem série
  histórica** (seção 7).
- **`/avaliacao` não existe.** Fica para depois; os resultados de eval estão
  no repositório do MCP.

**Próximos passos, na ordem**
1. CI obrigatório no repositório do MCP: `pytest`, `ruff`, `mypy`, snapshot do
   schema e eval de recuperação em `bm25`, e bloquear o merge sem ele.
2. Definir retenção do que o orquestrador grava, filtrar ou avisar sobre dado
   pessoal no texto livre e pôr um aviso de privacidade na UI.
3. Calcular o p95 de produção a partir de `latency_ms` e guardar o 👍/👎 por dia.
4. Rodar de novo os evals de resposta com juiz, depois de calibrá-lo contra
   rótulos humanos, e ampliar os casos, com um conjunto separado para escolher o limiar.
5. Medir em produção se o agente passa taxa que o usuário não deu, registrando
   só os nomes dos argumentos da tool, nunca os valores.
