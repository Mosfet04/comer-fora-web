import { describe, expect, it, vi } from 'vitest'

import {
  classifyUpstreamStatus,
  describeException,
  httpRunError,
  inspectRunError,
  runErrorLogFields,
  type RunErrorDetail
} from '@/lib/run-error'
import { createRunStream, type RunSummary } from '@/lib/run-stream'

import { collect, events, fixture, neverAborted, streamOf } from './helpers/pipeline'

// Eventos SINTÉTICOS no formato SSE do agno: só para os casos que nenhuma fixture real cobre.
const sse = (event: string, data: Record<string, unknown>) =>
  `event: ${event}\ndata: ${JSON.stringify({ event, ...data })}\n\n`

interface RunOptions {
  failWith?: Error
  deadline?: AbortSignal
  clientSignal?: AbortSignal
}

async function run(chunks: string[], opts: RunOptions = {}) {
  const errors: RunErrorDetail[] = []
  const onFinish = vi.fn<(summary: RunSummary) => void>()
  const stream = createRunStream(streamOf(chunks, opts.failWith), {
    deadline: opts.deadline ?? neverAborted,
    clientSignal: opts.clientSignal,
    onFinish,
    onRunError: (detail) => errors.push(detail),
    upstreamStatus: 200,
    startedAt: 1_000,
    now: () => 1_850 // 850 ms depois de o pedido chegar
  })
  const out = await collect(stream)
  return { errors, onFinish, out }
}

// --- trechos de runs REAIS -----------------------------------------------------------------------

const blocksOf = (raw: string) =>
  raw
    .split('\n\n')
    .filter(Boolean)
    .map((block) => `${block}\n\n`)
const payload = (block: string) =>
  JSON.parse(block.split('\n').find((line) => line.startsWith('data:'))!.slice(5)) as Record<string, unknown>
const eventOf = (block: string) => payload(block).event as string

const realError = (file: string) => blocksOf(fixture(file)).find((block) => eventOf(block) === 'RunError')!
const ERROR_503 = realError('run-error-503-alta-demanda.sse')
const ERROR_429 = realError('run-error-429-cota-diaria.sse')

/** Eventos de um run real (o primeiro `stop` e tudo antes), com o RunError real no lugar do resto. */
function realRunThenError(file: string, stopAfter: (block: string, index: number, all: string[]) => boolean) {
  const blocks = blocksOf(fixture(file))
  const end = blocks.findIndex(stopAfter)
  expect(end, `ponto de corte em ${file}`).toBeGreaterThanOrEqual(0)
  const kept = blocks.slice(0, end + 1)
  const deltas = kept.filter((b) => eventOf(b) === 'RunContent' && typeof payload(b).content === 'string').length
  return { chunks: [...kept, ERROR_503], deltas }
}

describe('RunError real: o que o BFF registra', () => {
  it('503 "alta demanda" (fixture real): sobrecarga, antes de qualquer tool', async () => {
    const { errors } = await run([fixture('run-error-503-alta-demanda.sse')])

    expect(errors).toEqual([
      {
        event: 'RunError',
        code: 'overloaded',
        phase: 'before_tool',
        elapsedMs: 850,
        runId: '00000000-0000-4000-8000-00000000run1',
        upstreamStatus: 200,
        providerCode: 503,
        providerStatus: 'UNAVAILABLE',
        errorType: 'model_provider_error',
        contentLen: 198,
        // ModelRequestStarted o BFF não repassa ao browser, mas conta para o contexto do erro.
        lastEvent: 'ModelRequestStarted',
        toolsStarted: 0,
        toolsCompleted: 0,
        contentEvents: 0
      }
    ])
  })

  it('429 de cota diária (fixture real): quota, código e status do provedor', async () => {
    const { errors } = await run([fixture('run-error-429-cota-diaria.sse')])

    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      event: 'RunError',
      code: 'quota',
      providerCode: 429,
      providerStatus: 'RESOURCE_EXHAUSTED',
      errorType: 'model_provider_error',
      contentLen: 1638,
      phase: 'before_tool'
    })
  })

  it.each([
    ['run-error-503-alta-demanda.sse', ['high demand', 'experiencing', 'Spikes in demand']],
    ['run-error-429-cota-diaria.sse', ['exceeded your current quota', 'aistudio.google.com', 'free_tier', 'Please retry in']]
  ])('nada do texto do provedor chega ao detalhe nem ao log (%s)', async (file, phrases) => {
    const raw = fixture(file)
    for (const phrase of phrases) expect(raw, 'a fixture de fato traz o texto cru').toContain(phrase)
    const { errors } = await run([raw])

    // O que o log recebe é só o mapa de runErrorLogFields.
    const logged = JSON.stringify(runErrorLogFields(errors[0]))
    const content = JSON.parse(payload(realError(file)).content as string)
    const leaves: string[] = []
    const walk = (value: unknown) => {
      if (typeof value === 'string') leaves.push(value)
      else if (value && typeof value === 'object') Object.values(value).forEach(walk)
    }
    walk(content)
    // `status` (UNAVAILABLE...) é um dos poucos valores que SAEM de propósito, por ser de lista fechada.
    const allowed = new Set([content.error.status])
    const forbidden = leaves.filter((leaf) => leaf.length >= 3 && !allowed.has(leaf))
    expect(forbidden.length).toBeGreaterThan(0)
    for (const leaf of forbidden) expect(logged).not.toContain(leaf)
    for (const phrase of [...phrases, 'googleapis', 'gemini-helium', 'Google']) expect(logged).not.toContain(phrase)
  })

  it('cada valor de texto do log é um identificador curto: sem espaço, ponto, barra nem dois-pontos', async () => {
    for (const file of ['run-error-503-alta-demanda.sse', 'run-error-429-cota-diaria.sse']) {
      const { errors } = await run([fixture(file)])
      for (const [key, value] of Object.entries(runErrorLogFields(errors[0]))) {
        if (typeof value === 'string') expect(value, key).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
        else expect(['number', 'undefined'], key).toContain(typeof value)
      }
    }
  })

  it('o conjunto de campos do log é fechado: acrescentar um exige mexer neste teste', async () => {
    const { errors } = await run([fixture('run-error-503-alta-demanda.sse')])
    const full = runErrorLogFields({ ...errors[0], errorClass: 'X', errorCode: 'Y' })
    expect(Object.keys(full).sort()).toEqual(
      [
        'code',
        'content_events',
        'content_len',
        'error_class',
        'error_code',
        'error_type',
        'event',
        'last_event',
        'latency_ms',
        'phase',
        'provider_code',
        'provider_status',
        'run_id',
        'tools_completed',
        'tools_started',
        'upstream_status'
      ].sort()
    )
  })
})

describe('em que ponto do run o erro apareceu', () => {
  it('depois da tool terminar, antes da resposta', async () => {
    const { chunks, deltas } = realRunThenError('run-giftback-mudou.sse', (b, i, all) =>
      // ToolCallCompleted e o ModelRequestStarted que vem logo depois.
      i > 0 && eventOf(all[i - 1]) === 'ToolCallCompleted' && eventOf(b) === 'ModelRequestStarted'
    )
    const { errors } = await run(chunks)

    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      code: 'overloaded',
      phase: 'after_tool',
      toolsStarted: 1,
      toolsCompleted: 1,
      lastEvent: 'ModelRequestStarted',
      contentEvents: deltas
    })
  })

  it('com a tool ainda rodando', async () => {
    const { chunks } = realRunThenError('run-giftback-mudou.sse', (b) => eventOf(b) === 'ToolCallStarted')
    const { errors } = await run(chunks)

    expect(errors[0]).toMatchObject({ phase: 'in_tool', toolsStarted: 1, toolsCompleted: 0, lastEvent: 'ToolCallStarted' })
  })

  it('no meio da resposta: já havia texto entregue ao browser (o caso do erro intermitente)', async () => {
    let seen = 0
    let afterTool = false
    const { chunks, deltas } = realRunThenError('run-giftback-mudou.sse', (b) => {
      if (eventOf(b) === 'ToolCallCompleted') afterTool = true
      if (afterTool && eventOf(b) === 'RunContent') seen += 1
      return seen === 3
    })
    const { errors, out } = await run(chunks)

    expect(errors[0]).toMatchObject({ phase: 'after_tool', lastEvent: 'RunContent', contentEvents: deltas })
    expect(deltas).toBeGreaterThanOrEqual(3)
    // O browser recebeu o texto parcial e depois o RunError (para mostrar "Reenviar").
    expect(events(out).at(-1)).toMatchObject({ event: 'RunError', error: { kind: 'overloaded' } })
  })

  it.each([
    'run-giftback-mudou.sse',
    'run-fora-da-base-baixa.sse',
    'run-simulacao-giftback.sse',
    'run-regras-duas-chamadas.sse',
    'run-sem-tool.sse'
  ])('run real que completa não gera erro (%s)', async (file) => {
    const { errors, onFinish } = await run([fixture(file)])
    expect(errors).toEqual([])
    expect(onFinish).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'completed' }))
  })
})

describe('texto de erro que não é o JSON do Google', () => {
  it('classe de erro e código no texto livre, sem a mensagem', async () => {
    const content =
      'APIConnectionError: Connection error. (host orq-interno.azure:443) Bearer sk-live-SEGREDO123 token=abc'
    const { errors, out } = await run([sse('RunError', { run_id: 'r1', error_type: 'model_provider_error', content })])

    expect(errors[0]).toMatchObject({
      code: 'other',
      errorType: 'model_provider_error',
      errorClass: 'APIConnectionError',
      contentLen: content.length
    })
    expect(errors[0].providerCode).toBeUndefined()
    expect(JSON.stringify(errors[0])).not.toMatch(/SEGREDO|Bearer|orq-interno|token/)
    expect(out).not.toMatch(/SEGREDO|Bearer|orq-interno/)
  })

  it('"Error code: 500 - {...}" (estilo do SDK do OpenAI) vira provider_code 500', () => {
    const info = inspectRunError({ content: "Error code: 500 - {'error': {'message': 'segredo interno'}}" })
    expect(info.providerCode).toBe(500)
    expect(JSON.stringify(info)).not.toContain('segredo')
  })

  it('RunError sem content: só o tamanho zero e o tipo', () => {
    expect(inspectRunError({ error_type: 'model_provider_error', content: '' })).toEqual({
      errorType: 'model_provider_error',
      contentLen: 0
    })
    expect(inspectRunError({})).toEqual({})
  })

  it('JSON do OpenAI: o tipo do erro vira status do provedor', () => {
    const info = inspectRunError({
      content: JSON.stringify({ error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' } })
    })
    expect(info).toMatchObject({ providerStatus: 'insufficient_quota' })
    expect(info.providerCode).toBeUndefined()
  })

  it('payload hostil: um segredo ecoado em status, tipo, código ou classe é descartado', async () => {
    const secret = 'sk-live-SEGREDO123'
    const hostile = {
      error: { code: 503, status: secret, type: `Bearer ${secret}`, message: `chave ${secret}` }
    }
    const { errors, out } = await run([
      sse('RunError', { run_id: 'r2', error_type: secret, content: JSON.stringify(hostile) })
    ])

    expect(errors[0].providerCode).toBe(503) // o número é seguro e útil
    expect(errors[0].providerStatus).toBeUndefined()
    expect(errors[0].errorType).toBeUndefined()
    expect(JSON.stringify(errors[0])).not.toContain('SEGREDO')
    expect(JSON.stringify(runErrorLogFields(errors[0]))).not.toContain('SEGREDO')
    expect(out).not.toContain('SEGREDO')
  })

  it('run_id hostil não vai para o log', async () => {
    const { errors } = await run([sse('RunError', { run_id: 'r 3 / texto livre: 10.0.0.9', content: 'x' })])
    expect(errors[0].runId).toBeUndefined()
  })

  it('número fora de 100–599 não é código HTTP', () => {
    expect(inspectRunError({ content: '{"error":{"code":99999}}' }).providerCode).toBeUndefined()
    expect(inspectRunError({ content: '{"error":{"code":42}}' }).providerCode).toBeUndefined()
    expect(inspectRunError({ content: '{"error":{"code":"429"}}' }).providerCode).toBe(429)
  })

  it('content gigante não é interpretado como JSON, mas o código no começo do texto ainda é achado', () => {
    const big = `{"error":{"code":503,"message":"${'x'.repeat(30_000)}"}}`
    const info = inspectRunError({ content: big })
    expect(info.providerCode).toBe(503)
    expect(info.contentLen).toBe(big.length)
    expect(JSON.stringify(info)).not.toContain('xxx')
    // E um código além dos primeiros 8000 caracteres não é procurado.
    const late = inspectRunError({ content: `${'x'.repeat(9_000)} "code": 503` })
    expect(late.providerCode).toBeUndefined()
  })
})

describe('falhas sem RunError', () => {
  it('conexão cortada no meio: classe e código de sistema, nunca a mensagem (que cita host e porta)', async () => {
    const cut = new TypeError('terminated', {
      cause: Object.assign(new Error('read ECONNRESET 10.1.2.3:443'), { code: 'ECONNRESET' })
    })
    const { errors, onFinish } = await run([sse('RunStarted', { run_id: 'r' })], { failWith: cut })

    expect(errors).toEqual([
      expect.objectContaining({
        event: 'stream_exception',
        code: 'other',
        errorClass: 'TypeError',
        errorCode: 'ECONNRESET',
        phase: 'before_tool',
        lastEvent: 'RunStarted',
        runId: 'r',
        elapsedMs: 850
      })
    ])
    expect(JSON.stringify(errors)).not.toMatch(/10\.1\.2\.3|443|terminated/)
    expect(onFinish).toHaveBeenCalledWith({ runId: 'r', outcome: 'error' })
  })

  it('prazo estourado: timeout', async () => {
    const expired = AbortSignal.abort(new DOMException('prazo', 'TimeoutError'))
    const { errors } = await run([sse('RunStarted', { run_id: 'r' })], {
      failWith: new DOMException('prazo', 'TimeoutError'),
      deadline: expired
    })
    expect(errors[0]).toMatchObject({ event: 'stream_exception', code: 'timeout', errorClass: 'TimeoutError' })
  })

  it('o browser sair não é falha do run: sem erro, desfecho "aborted", nada para avisar', async () => {
    const { errors, onFinish, out } = await run([sse('RunStarted', { run_id: 'r' })], {
      failWith: new DOMException('This operation was aborted', 'AbortError'),
      clientSignal: AbortSignal.abort()
    })
    expect(errors).toEqual([])
    expect(onFinish).toHaveBeenCalledWith({ runId: 'r', outcome: 'aborted' })
    expect(events(out).map((e) => e.event)).toEqual(['RunStarted']) // nenhum RunError sintético
  })

  it('o prazo vence mesmo com o browser já fora: continua sendo timeout', async () => {
    const { errors } = await run([sse('RunStarted', { run_id: 'r' })], {
      failWith: new DOMException('prazo', 'TimeoutError'),
      deadline: AbortSignal.abort(new DOMException('prazo', 'TimeoutError')),
      clientSignal: AbortSignal.abort()
    })
    expect(errors[0]).toMatchObject({ code: 'timeout' })
  })

  it('stream que acaba sem RunCompleted: other, event stream_closed', async () => {
    const { errors } = await run([sse('RunStarted', { run_id: 'r' }), sse('RunContent', { run_id: 'r', content: 'a' })])
    expect(errors).toEqual([
      expect.objectContaining({ event: 'stream_closed', code: 'other', lastEvent: 'RunContent', contentEvents: 1 })
    ])
  })

  it('erro depois de um evento terminal não conta (a resposta já estava completa)', async () => {
    const { errors } = await run([sse('RunCompleted', { run_id: 'r', content: 'ok' })], {
      failWith: new TypeError('terminated')
    })
    expect(errors).toEqual([])
  })

  it('RunError seguido de conexão cortada conta uma vez só', async () => {
    const { errors } = await run([ERROR_503], { failWith: new TypeError('terminated') })
    expect(errors).toHaveLength(1)
    expect(errors[0].event).toBe('RunError')
  })

  it('um onRunError que lança não derruba o stream', async () => {
    const onFinish = vi.fn()
    const stream = createRunStream(streamOf([ERROR_429]), {
      deadline: neverAborted,
      onFinish,
      onRunError: () => {
        throw new Error('log quebrado')
      }
    })
    expect(events(await collect(stream)).at(-1)).toMatchObject({ event: 'RunError', error: { kind: 'quota' } })
    expect(onFinish).toHaveBeenCalledOnce()
  })
})

describe('falha antes do stream (HTTP do orquestrador)', () => {
  it.each([
    [429, false, 'overloaded'],
    [502, false, 'overloaded'],
    [503, false, 'overloaded'],
    [529, false, 'overloaded'],
    [504, false, 'timeout'],
    [408, false, 'timeout'],
    [undefined, true, 'timeout'],
    [500, false, 'other'],
    [401, false, 'other'],
    [403, false, 'other'],
    [404, false, 'other'],
    [422, false, 'other'],
    [undefined, false, 'other']
  ] as const)('status %s (prazo estourado: %s) → %s', (status, timedOut, expected) => {
    expect(classifyUpstreamStatus(status, timedOut)).toBe(expected)
  })

  it('httpRunError distingue resposta não-2xx de nenhuma resposta', () => {
    expect(httpRunError({ status: 503, timedOut: false, elapsedMs: 420 })).toEqual({
      event: 'http_status',
      code: 'overloaded',
      phase: 'before_stream',
      elapsedMs: 420,
      upstreamStatus: 503,
      toolsStarted: 0,
      toolsCompleted: 0,
      contentEvents: 0
    })
    expect(httpRunError({ timedOut: false, elapsedMs: 5, errorClass: 'TypeError', errorCode: 'ECONNREFUSED' })).toMatchObject({
      event: 'fetch_failed',
      code: 'other',
      errorClass: 'TypeError',
      errorCode: 'ECONNREFUSED'
    })
  })

  it('describeException só devolve identificadores', () => {
    expect(describeException(new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }))).toEqual({
      errorClass: 'TypeError',
      errorCode: 'UND_ERR_CONNECT_TIMEOUT'
    })
    expect(describeException(Object.assign(new Error('x'), { name: 'with space 10.0.0.1', code: 'sk-live-1' }))).toEqual({})
    expect(describeException('texto solto')).toEqual({})
    expect(describeException(undefined)).toEqual({})
  })
})
