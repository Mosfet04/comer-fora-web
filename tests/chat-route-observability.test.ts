import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { MemoryErrorCounter, MemoryRunsCounter } from '@/lib/error-counter'
import { classifyHttpFailure } from '@/lib/useAIResponseStream'

import { collect, events, fixture } from './helpers/pipeline'

// A garantia "nunca logar a pergunta, o texto do erro do backend nem o IP" é uma propriedade da ROTA,
// então aqui chamamos o `POST` de verdade: só o `fetch` ao orquestrador é trocado (pelas fixtures
// reais) e `after` roda na hora. Tudo o que a rota escreve no console é capturado e vasculhado.

// `after` só existe dentro de uma requisição do Next: aqui junta as tarefas para o teste esperar.
const afterTasks = vi.hoisted(() => [] as Promise<unknown>[])
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return {
    ...actual,
    after: (task: () => unknown) => {
      afterTasks.push(Promise.resolve().then(task))
    }
  }
})

const SECRET_KEY = 'orq-chave-SENTINELA-0123456789abcdef'
const MESSAGE = 'SENTINELA-PERGUNTA: qual o giftback do restaurante da Rua das Flores 123?'
const ORQ_HOST = 'orq-sentinela.interno.invalid'

let POST: (request: NextRequest) => Promise<Response>
let errorCounter: MemoryErrorCounter
let runsCounter: MemoryRunsCounter

const logs: string[] = []
let ipSeed = 0
const usedIps: string[] = []

beforeAll(async () => {
  vi.stubEnv('ORQ_BASE_URL', `https://${ORQ_HOST}`)
  vi.stubEnv('ORQ_RUN_KEY', SECRET_KEY)
  vi.stubEnv('DAILY_GLOBAL_CAP', '500')
  // Sem Redis: backend em memória, onde dá para ler o contador.
  for (const name of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN'])
    vi.stubEnv(name, '')

  for (const level of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })

  ;({ POST } = await import('@/app/api/chat/route'))
  const { getServices } = await import('@/server/services')
  errorCounter = getServices().errors as MemoryErrorCounter
  runsCounter = getServices().runs as MemoryRunsCounter
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

beforeEach(() => {
  logs.length = 0
  afterTasks.length = 0
})

const sseResponse = (raw: string) =>
  new Response(raw, { status: 200, headers: { 'content-type': 'text/event-stream' } })

function stubOrchestrator(answer: () => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async () => answer()))
}

/** Pergunta de um visitante com IP próprio (cada teste um IP, para o limite por IP não interferir). */
async function ask() {
  const ip = `203.0.113.${(ipSeed += 1)}`
  usedIps.push(ip)
  const request = new NextRequest('http://localhost:3000/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ message: MESSAGE, session_id: crypto.randomUUID(), user_id: crypto.randomUUID() })
  })
  const response = await POST(request)
  const forBrowser = response.clone() // o que o navegador lê, antes de o corpo ser consumido
  const body = response.body ? await collect(response.body) : ''
  await Promise.all(afterTasks) // os contadores rodam em `after`
  return { response, body, forBrowser }
}

const logLines = () => logs.map((line) => JSON.parse(line) as Record<string, unknown>)
const runErrors = () => logLines().filter((line) => line.evt === 'run_error')
const counted = () => errorCounter.snapshot()
const runsToday = () => Object.values(runsCounter.snapshot()).reduce((sum, n) => sum + n, 0)
const countFor = (code: string) =>
  Object.entries(counted())
    .filter(([key]) => key.endsWith(`:${code}`))
    .reduce((sum, [, n]) => sum + n, 0)

/** Nada do que é sensível pode estar em NENHUMA linha de log da requisição. */
function expectNoLeaks(extraForbidden: string[] = []) {
  const everything = logs.join('\n')
  for (const forbidden of [MESSAGE, 'SENTINELA-PERGUNTA', 'Rua das Flores', SECRET_KEY, ORQ_HOST, ...usedIps, ...extraForbidden])
    expect(everything, `"${forbidden}" apareceu no log`).not.toContain(forbidden)
}

const blocksOf = (raw: string) => raw.split('\n\n').filter(Boolean).map((block) => `${block}\n\n`)
const eventOf = (block: string) =>
  JSON.parse(block.split('\n').find((l) => l.startsWith('data:'))!.slice(5)).event as string

describe('POST /api/chat com RunError real do orquestrador', () => {
  it('503 alta demanda: um log run_error completo, contado uma vez como overloaded', async () => {
    stubOrchestrator(() => sseResponse(fixture('run-error-503-alta-demanda.sse')))
    const before = countFor('overloaded')

    const { response, body } = await ask()

    expect(response.status).toBe(200)
    expect(events(body).at(-1)).toMatchObject({ event: 'RunError', error: { kind: 'overloaded' } })

    expect(runErrors()).toHaveLength(1)
    expect(runErrors()[0]).toMatchObject({
      level: 'warn',
      evt: 'run_error',
      run_id: '00000000-0000-4000-8000-00000000run1',
      event: 'RunError',
      code: 'overloaded',
      phase: 'before_tool',
      upstream_status: 200,
      provider_code: 503,
      provider_status: 'UNAVAILABLE',
      error_type: 'model_provider_error',
      last_event: 'ModelRequestStarted',
      tools_started: 0,
      tools_completed: 0,
      content_events: 0
    })
    expect(runErrors()[0].latency_ms).toEqual(expect.any(Number))
    expect(countFor('overloaded') - before).toBe(1)

    // O desfecho de sempre continua saindo na linha `chat`.
    expect(logLines().find((l) => l.evt === 'chat' && l.reason === 'stream_end')).toMatchObject({
      outcome: 'overloaded',
      msg_len: MESSAGE.length
    })
    expectNoLeaks(['high demand', 'experiencing', 'Spikes in demand'])
  })

  it('429 cota diária: quota, e nem a URL, nem o modelo, nem o texto do Google aparecem no log', async () => {
    stubOrchestrator(() => sseResponse(fixture('run-error-429-cota-diaria.sse')))
    const before = countFor('quota')

    await ask()

    expect(runErrors()).toHaveLength(1)
    expect(runErrors()[0]).toMatchObject({
      code: 'quota',
      provider_code: 429,
      provider_status: 'RESOURCE_EXHAUSTED',
      content_len: 1638
    })
    expect(countFor('quota') - before).toBe(1)
    expectNoLeaks([
      'exceeded your current quota',
      'aistudio.google.com',
      'googleapis',
      'free_tier',
      'gemini-helium',
      'Please retry in',
      'rate-limits'
    ])
  })

  it('RunError depois da tool (trecho de run real + RunError real): phase after_tool', async () => {
    const run = blocksOf(fixture('run-giftback-mudou.sse'))
    const cut = run.findIndex((b) => eventOf(b) === 'ToolCallCompleted')
    const errorBlock = blocksOf(fixture('run-error-503-alta-demanda.sse')).find((b) => eventOf(b) === 'RunError')!
    stubOrchestrator(() => sseResponse([...run.slice(0, cut + 1), errorBlock].join('')))
    const before = countFor('overloaded')

    await ask()

    expect(runErrors()).toHaveLength(1)
    expect(runErrors()[0]).toMatchObject({ phase: 'after_tool', tools_started: 1, tools_completed: 1, last_event: 'ToolCallCompleted' })
    expect(countFor('overloaded') - before).toBe(1)
    // O resultado da tool (texto das regras) também não vai para o log.
    expectNoLeaks(['giftback-politica', 'trechos'])
  })

  it('RunError que o BFF não sabe classificar: other, level error, ainda sem o texto', async () => {
    const text = 'ValueError: tabela interna orq_regras quebrada em 10.20.30.40 (Bearer sk-live-SEGREDO999)'
    const bad = `event: RunError\ndata: ${JSON.stringify({ event: 'RunError', run_id: 'run-xyz-1', content: text })}\n\n`
    stubOrchestrator(() => sseResponse(bad))
    const before = countFor('other')

    await ask()

    expect(runErrors()[0]).toMatchObject({ level: 'error', code: 'other', error_class: 'ValueError', content_len: text.length })
    expect(countFor('other') - before).toBe(1)
    expectNoLeaks(['orq_regras', '10.20.30.40', 'SEGREDO999', 'Bearer'])
  })

  it('run que completa não gera run_error nem soma no contador', async () => {
    stubOrchestrator(() => sseResponse(fixture('run-regras-duas-chamadas.sse')))
    const before = JSON.stringify(counted())

    const { response } = await ask()

    expect(response.status).toBe(200)
    expect(runErrors()).toEqual([])
    expect(JSON.stringify(counted())).toBe(before)
    expect(logLines().find((l) => l.evt === 'chat' && l.reason === 'stream_end')).toMatchObject({ outcome: 'completed' })
    expectNoLeaks()
  })
})

describe('POST /api/chat quando o orquestrador nem abre o stream', () => {
  it('resposta 503: http_status, overloaded, corpo da resposta fica de fora do log', async () => {
    stubOrchestrator(() => new Response(`falha interna em ${ORQ_HOST} (10.0.0.9): senha=SEGREDO777`, { status: 503 }))
    const before = countFor('overloaded')

    const { response } = await ask()

    expect(response.status).toBe(503)
    expect(runErrors()).toHaveLength(1)
    expect(runErrors()[0]).toMatchObject({
      event: 'http_status',
      code: 'overloaded',
      phase: 'before_stream',
      upstream_status: 503,
      tools_started: 0
    })
    expect(runErrors()[0].run_id).toBeUndefined() // nenhum run começou
    expect(countFor('overloaded') - before).toBe(1)
    expectNoLeaks(['10.0.0.9', 'SEGREDO777', 'falha interna'])
  })

  it('401 (nossa chave não vale): other', async () => {
    stubOrchestrator(() => new Response('unauthorized', { status: 401 }))
    const before = countFor('other')
    await ask()
    expect(runErrors()[0]).toMatchObject({ event: 'http_status', code: 'other', upstream_status: 401 })
    expect(countFor('other') - before).toBe(1)
  })

  it('rede fora: fetch_failed, classe e código de sistema, sem a mensagem que cita host e porta', async () => {
    stubOrchestrator(() => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error(`connect ECONNREFUSED 10.0.0.5:443 (${ORQ_HOST})`), { code: 'ECONNREFUSED' })
      })
    })
    const before = countFor('other')

    const { response } = await ask()

    expect(response.status).toBe(503)
    expect(runErrors()[0]).toMatchObject({ event: 'fetch_failed', code: 'other', error_class: 'TypeError', error_code: 'ECONNREFUSED' })
    expect(runErrors()[0].upstream_status).toBeUndefined()
    expect(countFor('other') - before).toBe(1)
    expectNoLeaks(['10.0.0.5', 'connect ECONNREFUSED'])
  })

  it('prazo estourado antes dos cabeçalhos: timeout', async () => {
    stubOrchestrator(() => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })
    const before = countFor('timeout')
    const { response } = await ask()
    expect(response.status).toBe(504)
    expect(runErrors()[0]).toMatchObject({ event: 'fetch_failed', code: 'timeout', error_class: 'TimeoutError' })
    expect(countFor('timeout') - before).toBe(1)
  })
})

describe('o contador não interfere no chat', () => {
  it('se o contador falhar, o chat responde igual e só sai um aviso (sem texto do erro)', async () => {
    const original = errorCounter.record.bind(errorCounter)
    errorCounter.record = async () => {
      throw new Error(`redis https://${ORQ_HOST} token=SEGREDO-REDIS`)
    }
    try {
      stubOrchestrator(() => sseResponse(fixture('run-error-503-alta-demanda.sse')))
      const { response, body } = await ask()

      expect(response.status).toBe(200)
      expect(events(body).at(-1)).toMatchObject({ event: 'RunError' })
      expect(runErrors()).toHaveLength(1) // o log run_error não depende do Redis
      expect(logLines().find((l) => l.evt === 'error_counter_failed')).toMatchObject({ level: 'warn', code: 'overloaded' })
      expectNoLeaks(['SEGREDO-REDIS'])
    } finally {
      errorCounter.record = original
    }
  })
})

describe('denominador da taxa de erro: runs:<dia>', () => {
  it('todo pedido que chama o orquestrador soma 1, com sucesso ou com erro', async () => {
    const before = runsToday()
    for (const answer of [
      () => sseResponse(fixture('run-regras-duas-chamadas.sse')), // completa
      () => sseResponse(fixture('run-error-503-alta-demanda.sse')), // RunError no stream
      () => new Response('x', { status: 500 }) // falha antes do stream
    ]) {
      stubOrchestrator(answer)
      await ask()
    }
    expect(runsToday() - before).toBe(3)
    // O numerador sai da mesma população: nenhum erro a mais que pedidos.
    const dayKey = Object.keys(runsCounter.snapshot())[0]
    expect(dayKey).toMatch(/^runs:\d{4}-\d{2}-\d{2}$/)
  })

  it('o log mostra o total do dia (prova de que o INCR chegou) e nada além de números', async () => {
    stubOrchestrator(() => sseResponse(fixture('run-sem-tool.sse')))
    await ask()
    const line = logLines().find((l) => l.evt === 'run_counted')
    expect(line).toMatchObject({ level: 'info', backend: 'memory', total: runsToday() })
    expectNoLeaks()
  })

  it('pedido barrado antes do orquestrador (corpo inválido) não entra no denominador', async () => {
    stubOrchestrator(() => sseResponse(fixture('run-sem-tool.sse')))
    const before = runsToday()
    const request = new NextRequest('http://localhost:3000/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.250' },
      body: JSON.stringify({ message: '   ', session_id: crypto.randomUUID(), user_id: crypto.randomUUID() })
    })
    expect((await POST(request)).status).toBe(400)
    await Promise.all(afterTasks)
    expect(runsToday() - before).toBe(0)
  })

  it('se o contador falhar, o chat responde igual e só sai um aviso (sem texto do erro)', async () => {
    const original = runsCounter.record.bind(runsCounter)
    runsCounter.record = async () => {
      throw new Error(`redis https://${ORQ_HOST} token=SEGREDO-REDIS`)
    }
    try {
      stubOrchestrator(() => sseResponse(fixture('run-sem-tool.sse')))
      const { response, body } = await ask()

      expect(response.status).toBe(200)
      expect(events(body).at(-1)).toMatchObject({ event: 'RunCompleted' })
      const failed = logLines().find((l) => l.evt === 'run_counter_failed')
      expect(failed).toMatchObject({ level: 'warn' })
      // Só um código da lista fechada, nunca a mensagem do erro.
      expect(['timeout', 'auth', 'network', 'other']).toContain(failed?.reason)
      expectNoLeaks(['SEGREDO-REDIS'])
    } finally {
      runsCounter.record = original
    }
  })
})

describe('o que o usuário lê bate com o código que o slide conta', () => {
  // Cada falha do orquestrador: o código contado em errors:<dia>:<codigo> e a mensagem escolhida pela UI
  // têm de ser o mesmo. `other` é "indisponível"; só `overloaded` é "sobrecarregado".
  it.each([
    ['HTTP 500', () => new Response('erro interno', { status: 500 }), 503, 'other'],
    ['HTTP 503', () => new Response('x', { status: 503 }), 503, 'overloaded'],
    ['HTTP 502', () => new Response('x', { status: 502 }), 503, 'overloaded'],
    ['HTTP 429', () => new Response('x', { status: 429 }), 503, 'overloaded'],
    ['HTTP 504', () => new Response('x', { status: 504 }), 504, 'timeout'],
    ['HTTP 401 (nossa chave não vale)', () => new Response('x', { status: 401 }), 500, 'other'],
    ['HTTP 404', () => new Response('x', { status: 404 }), 500, 'other'],
    [
      'rede fora',
      () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) })
      },
      503,
      'other'
    ],
    [
      'prazo antes dos cabeçalhos',
      () => {
        throw new DOMException('timeout', 'TimeoutError')
      },
      504,
      'timeout'
    ]
  ] as const)('%s', async (_label, answer, httpStatus, code) => {
    stubOrchestrator(answer)
    const before = countFor(code)

    const { response, forBrowser } = await ask()

    expect(response.status).toBe(httpStatus)
    expect((await forBrowser.clone().json()).kind).toBe(code) // o corpo leva o código
    expect(await classifyHttpFailure(forBrowser)).toEqual({ kind: code }) // a UI usa o código
    expect(countFor(code) - before).toBe(1) // e é este o código contado
  })

  it('erro da plataforma, sem o nosso corpo: vale o status (504 = demorou, 502/503 = sobrecarga)', async () => {
    expect(await classifyHttpFailure(new Response('<html>', { status: 504 }))).toEqual({ kind: 'timeout' })
    expect(await classifyHttpFailure(new Response('<html>', { status: 502 }))).toEqual({ kind: 'overloaded' })
    expect(await classifyHttpFailure(new Response('', { status: 500 }))).toEqual({ kind: 'other' })
  })

  it('um corpo com kind inventado não vira mensagem: cai no status', async () => {
    const forged = (kind: string, status: number) =>
      new Response(JSON.stringify({ error: 'x', kind }), { status })
    expect(await classifyHttpFailure(forged('<script>', 503))).toEqual({ kind: 'overloaded' })
    expect(await classifyHttpFailure(forged('daily_limit', 500))).toEqual({ kind: 'other' })
  })
})
