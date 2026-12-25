# Copiloto do Parceiro · iFood Comer Fora (UI pública)

Chat público, sem login, que responde dúvidas de restaurantes sobre o Comer Fora
e mostra as regras, com a versão, que a busca devolveu.

**Demo: https://comer-fora-web.vercel.app** · **Evals: [resumo no comer-fora-mcp](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/RESUMO.md)**

> **Protótipo de case técnico. Dados e regras fictícios.** Não é um produto do iFood.

**Para quem:** dono ou gerente de restaurante com salão que hoje usa o iFood só
para delivery. **Problema:** as regras mudam, e um assistente que usa a versão
errada ou chuta o que a base não cobre é pior que nenhum.

Este repositório é a camada web. O sistema tem três:

| Repositório | Papel |
| --- | --- |
| **comer-fora-web** (este) | UI e BFF no Vercel |
| [comer-fora-mcp](https://github.com/Mosfet04/comer-fora-mcp) | servidor MCP, base de regras versionada, busca, simulador, evals e CI da base |
| [orquestradorIAPythonArgo](https://github.com/Mosfet04/orquestradorIAPythonArgo) | orquestrador de agentes (agno) |

## 1. Demo em 30 segundos

Abra **https://comer-fora-web.vercel.app** (sem login, sem chave) e pergunte:

| Pergunta | O que observar |
| --- | --- |
| *O que mudou na política de Giftback?* | chips de fonte da v2.0.0, vigente, e da v1.0.0, em cinza e marcada "revogada" |
| *Com ticket de R$ 80, 300 reservas/mês, Giftback de 10% e 20% de retorno, quanto sobra?* | conta feita em código: custo de R$ 2.400, receita de R$ 4.800 e **prejuízo de R$ 480**, porque o crédito é cobrado na emissão |
| *Vocês emprestam dinheiro para eu reformar a cozinha?* | "não sei", com o selo **Fora da base** |

A demo usa uma cota gratuita de LLM e pode falhar. Em falha passageira, a UI
mostra o erro e o botão **Reenviar**. Com a cota do dia esgotada, ela pede para
voltar amanhã, sem o botão.

## 2. Arquitetura

```
Browser
  │  POST /api/chat (SSE)
  ▼
UI + BFF ─ este repositório · Next 15 no Vercel · Redis (Upstash)
  │  valida · limita uso · filtra o stream · loga só escalares
  ▼
Orquestrador agno ─ Azure · agente copiloto-comer-fora
  │  MCP sobre HTTP
  ▼
comer-fora-mcp ─ Azure · busca de regras e simulador de Giftback
```

A UI e o BFF não contêm regras do Comer Fora: elas ficam na base do
comer-fora-mcp, que também documenta
[como corrigir uma regra](https://github.com/Mosfet04/comer-fora-mcp#corrigir-uma-regra-que-mudou).

## 3. Como rodar

Requisitos: pnpm 10 e Node 22.12+ ou 24. O app aceita Node 20.9+, mas os testes
(vitest 5) não.

**Sem chaves**, para conferir o código:

```bash
pnpm install
pnpm test                    # unitários e de rota, sem rede
pnpm typecheck && pnpm lint
pnpm build
```

**Com um orquestrador**, para usar o chat:

```bash
cp .env.example .env.local   # preencha ORQ_BASE_URL e ORQ_RUN_KEY
pnpm dev                     # http://localhost:3000
```

Sem essas duas variáveis a página abre, mas toda pergunta devolve erro.

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `ORQ_BASE_URL` | sim | URL do orquestrador, com o agente `copiloto-comer-fora` |
| `ORQ_RUN_KEY` | sim | chave de run; também é o segredo do HMAC do IP |
| `MCP_BASE_URL` | não | URL do comer-fora-mcp, só no servidor, para o aquecimento. Sem ela, só o orquestrador é aquecido |
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | em produção | Redis para limites, votos e contadores. Sem ele, tudo fica na memória de cada instância |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` | alternativa | o mesmo Redis, com os nomes que a integração Upstash do Vercel cria |
| `DAILY_GLOBAL_CAP` | não | teto de mensagens por dia, somando todos os IPs (padrão 500) |

Para rodar o servidor MCP e os evals, siga o
[README do comer-fora-mcp](https://github.com/Mosfet04/comer-fora-mcp#9-como-rodar-localmente).

### CI e deploy

- **Este repositório não tem CI.** Não há workflow nem proteção da `main`: os
  testes rodam só na máquina de quem altera. O Vercel publica a `main`, e o
  `pnpm build` confere lint e tipos, mas não roda os testes.
- **O comer-fora-mcp tem [CI obrigatória](https://github.com/Mosfet04/comer-fora-mcp/actions/workflows/ci.yml).**
  Os jobs `qualidade` (ruff, mypy, pytest) e `gate-da-base` (consistência da base
  e pisos de recuperação) precisam passar para o merge na `main`. O
  [PR #1](https://github.com/Mosfet04/comer-fora-mcp/pull/1) mostra o gate
  reprovando uma regressão proposital. Ele mede a busca, não a resposta do agente.

## 4. Decisões

| Decisão | Por quê | Custo |
| --- | --- | --- |
| **Fontes saem do resultado da tool**, não do texto do modelo | o modelo não consegue inventar um chip | o chip mostra o que a busca devolveu, não qual trecho o modelo usou |
| **"Fora da base" só quando todas as buscas do run têm cobertura baixa** | se uma segunda busca cobriu a pergunta, o selo seria alarme falso | recusa sem busca nenhuma fica sem selo |
| **Conta do Giftback em código**, no servidor MCP | número não deve depender do modelo | o agente ainda escolhe os argumentos (seção 6) |
| **BFF entre o browser e o orquestrador** | a chave fica no servidor, e só eventos e campos de uma lista de permissão chegam ao browser | mais um salto na rede |
| **Erro vira código** (`overloaded`, `quota`, `timeout`, `other`) | o texto do provedor pode conter segredo; o código contado é o mesmo que escolhe a mensagem da UI | o diagnóstico depende dos campos do log |
| **Limites por IP** (10/min e 40/dia) **antes do teto global** | um IP barrado não gasta o teto de todos | usuários atrás do mesmo IP dividem o limite |
| **Redis com prazo de 3 s e limite em memória como reserva** | Redis fora do ar não derruba o chat | nesse período o limite é por instância |
| **Logs sem conteúdo** | nem pergunta, nem resposta, nem IP no log; o IP vira HMAC antes de ir ao Redis. Um [teste de rota](tests/chat-route-observability.test.ts) confere o log | não dá para investigar uma resposta ruim pelo log do BFF |

O parser do stream e o markdown seguro vieram do
[playgroundOrquestrador](https://github.com/Mosfet04/playgroundOrquestrador)
(MIT; veja [NOTICE](NOTICE)).

## 5. Evals e métricas

Os evals medem a busca e o agente, e ficam no comer-fora-mcp:

- [`RESUMO.md`](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/RESUMO.md): resultados por modo e por tipo, modelos usados e casos que falharam;
- [`CHANGELOG_EVALS.md`](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/CHANGELOG_EVALS.md): o que cada mudança alterou nas medições;
- [`casos.yaml`](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/casos.yaml): os casos.

Retrato de 22/12/2026 (o `RESUMO.md` prevalece se divergir):

| O que | Resultado |
| --- | --- |
| Busca híbrida, 30 casos | documento certo entre os 3 primeiros em 25 de 25; fora de escopo detectado em 5 de 5 |
| Resposta, checks em código | 33 de 36 aprovados (falharam A03, A04 e C06) |
| Resposta, com juiz LLM | 32 de 35 aprovados; o P02 ficou sem julgamento, porque os dois modelos de juiz falharam |

Quatro rodadas dos checks deram 33, 31, 32 e 33 de 36: diferença de um ou dois
casos é ruído, não melhoria.

**Em produção**, o BFF guarda no Redis os votos 👍/👎 (um por resposta), os runs
por dia e os erros por dia e código. A latência de cada run vai só para o log.
Não há números de uso aqui, porque os contadores incluem chamadas de teste.

## 6. Limitações

**Do produto**
- **Disponibilidade.** A demo depende de cota gratuita, e uma resposta pode ser
  cortada no meio por erro do orquestrador ou do provedor.
- **Partida a frio.** O orquestrador e o MCP ficam em zero réplicas quando
  parados, por custo, e a primeira resposta pode levar até 1 minuto. Ao abrir, a
  página chama `POST /api/warmup`, que liga os dois (no máximo uma vez por minuto,
  somando todos os visitantes), e a UI avisa depois de 8 s sem texto, exceto se o
  servidor já respondeu nos últimos 5 minutos (o tempo que os containers levam
  para desligar). O BFF espera
  a resposta completa por até 80 s; passando disso, mostra erro de tempo e o botão
  **Reenviar**.
- **Taxa inventada.** Nada impede, em produção, que o agente passe ao simulador
  uma taxa de retorno que o usuário não deu. Só o eval pega isso
  ([medição](https://github.com/Mosfet04/comer-fora-mcp/blob/main/evals/resultados/mudanca_contrato_taxa_de_retorno.md)).
- **Evals pequenos.** São 36 casos, com agente não determinístico, e o juiz não
  foi calibrado contra rótulos humanos.
- **Sem página de avaliação.** `/avaliacao` não existe; os resultados estão só no
  comer-fora-mcp.

**De privacidade (LGPD)**
- O texto da pergunta sai do BFF para o orquestrador, o provedor do LLM e, na
  busca híbrida, a API de embeddings do Gemini.
- O orquestrador grava sessões e runs no MongoDB, e **não há política de retenção
  definida**.
- A UI não tem aviso de privacidade nem filtra dado pessoal digitado na pergunta.

**De operação**
- Sem CI neste repositório (seção 3).
- O p95 de latência não é calculado em produção, e os votos não têm série por dia.
- A CSP permite `'unsafe-inline'` em scripts, por causa da hidratação do Next.

**Próximos passos:** (1) CI obrigatória aqui, com testes, tipos e lint;
(2) retenção e aviso de privacidade; (3) p95 e votos por dia; (4) medir em
produção quando o agente passa uma taxa que o usuário não deu.
