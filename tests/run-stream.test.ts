import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { chatReducer, type AgentMessage, type Message } from '@/lib/chat-state'
import { classifyRunError, createRunStream, type RunSummary } from '@/lib/run-stream'
import { parseBuffer } from '@/lib/useAIResponseStream'

// Eventos SINTÉTICOS no formato SSE do agno (nomes do enum do playground).
// Não são um run gravado: servem só para provar o filtro e a sanitização.
const sse = (event: string, data: Record<string, unknown>) =>
  `event: ${event}\ndata: ${JSON.stringify({ event, ...data })}\n\n`

function streamOf(chunks: string[], failWith?: Error) {
  const encoder = new TextEncoder()
  let i = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(encoder.encode(chunks[i++]))
      else if (failWith) controller.error(failWith)
      else controller.close()
    }
  })
}

async function collect(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out
    out += decoder.decode(value, { stream: true })
  }
}

const events = (raw: string) =>
  raw
    .split('\n\n')
    .filter(Boolean)
    .map((block) => JSON.parse(block.split('\n').find((l) => l.startsWith('data:'))!.slice(5)))

const neverAborted = new AbortController().signal

function run(chunks: string[], opts: { failWith?: Error; deadline?: AbortSignal } = {}) {
  const onFinish = vi.fn<(summary: RunSummary) => void>()
  const stream = createRunStream(streamOf(chunks, opts.failWith), {
    deadline: opts.deadline ?? neverAborted,
    onFinish
  })
  return { stream, onFinish }
}

describe('createRunStream', () => {
  it('repassa os eventos que a UI usa e guarda run_id e desfecho', async () => {
    const { stream, onFinish } = run([
      sse('RunStarted', { run_id: 'run-123', session_id: 's1', created_at: 1 }),
      sse('RunContent', { run_id: 'run-123', content: 'Olá' }),
      sse('RunContent', { run_id: 'run-123', content: ', parceiro' }),
      sse('RunCompleted', { run_id: 'run-123', content: 'Olá, parceiro' })
    ])
    const out = events(await collect(stream))

    expect(out.map((e) => e.event)).toEqual(['RunStarted', 'RunContent', 'RunContent', 'RunCompleted'])
    expect(out[1].content).toBe('Olá')
    // Já houve deltas: o texto final não é reenviado (seria duplicado).
    expect(out[3].content).toBeUndefined()
    expect(onFinish).toHaveBeenCalledOnce()
    expect(onFinish).toHaveBeenCalledWith({ runId: 'run-123', outcome: 'completed' })
  })

  it('sem deltas, o RunCompleted leva o texto final', async () => {
    const { stream } = run([sse('RunCompleted', { run_id: 'r', content: 'resposta inteira' })])
    expect(events(await collect(stream))[0].content).toBe('resposta inteira')
  })

  it('só deixa passar os campos da lista de permissão (nada de messages, modelo, instruções)', async () => {
    const { stream } = run([
      sse('RunContent', {
        run_id: 'r',
        content: 'oi',
        messages: [{ role: 'system', content: 'INSTRUÇÕES SECRETAS' }],
        model: 'gemini-x',
        agent_id: 'copiloto-comer-fora',
        additional_input: ['x']
      })
    ])
    const raw = await collect(stream)
    expect(raw).not.toContain('INSTRUÇÕES SECRETAS')
    expect(raw).not.toContain('gemini-x')
    expect(raw).not.toContain('additional_input')
  })

  it('descarta eventos que a UI não usa', async () => {
    const { stream } = run([
      sse('ReasoningStep', { content: 'pensando' }),
      sse('UpdatingMemory', {}),
      sse('RunContent', { content: 'ok' })
    ])
    expect(events(await collect(stream)).map((e) => e.event)).toEqual(['RunContent'])
  })

  it('RunContent sem texto (só raciocínio) não vira evento', async () => {
    const { stream } = run([sse('RunContent', { content: null }), sse('RunContent', { content: 'a' })])
    expect(events(await collect(stream))).toHaveLength(1)
  })

  it('mantém o resultado da tool (de onde saem os chips de fonte)', async () => {
    const { stream } = run([
      sse('ToolCallStarted', {
        run_id: 'r',
        tool: { tool_call_id: 't1', tool_name: 'buscar_regras_comer_fora', tool_args: { query: 'giftback' } }
      }),
      sse('ToolCallCompleted', {
        run_id: 'r',
        tool: { tool_call_id: 't1', tool_name: 'buscar_regras_comer_fora', result: '{"x":1}', metrics: { duration: 1 } }
      })
    ])
    const out = events(await collect(stream))
    expect(out[1].tool).toMatchObject({ tool_call_id: 't1', result: '{"x":1}' })
    expect(out[1].tool.metrics).toBeUndefined() // campo fora da lista
  })

  it('reescreve o RunError: nem texto do provedor, nem stack, nem chave chegam ao browser', async () => {
    const providerError =
      '503 UNAVAILABLE. {"error":{"message":"The model is overloaded. Bearer sk-live-SEGREDO123 at https://orq.interno.azure/v1"}}\n' +
      'Traceback (most recent call last):\n  File "/app/agno/models/google.py", line 88, in invoke\nValueError: boom'
    const { stream, onFinish } = run([sse('RunError', { run_id: 'r9', content: providerError })])
    const raw = await collect(stream)

    for (const leak of ['SEGREDO123', 'Traceback', 'google.py', 'orq.interno', 'The model is overloaded', 'Bearer'])
      expect(raw).not.toContain(leak)
    const [event] = events(raw)
    expect(event).toMatchObject({ event: 'RunError', run_id: 'r9', error: { kind: 'overloaded' } })
    expect(onFinish).toHaveBeenCalledWith({ runId: 'r9', outcome: 'overloaded' })
  })

  it('RunError que não é sobrecarga vira kind "other"', async () => {
    const { stream, onFinish } = run([sse('RunError', { run_id: 'r', content: 'KeyError: campo' })])
    expect(events(await collect(stream))[0].error).toEqual({ kind: 'other' })
    expect(onFinish).toHaveBeenCalledWith({ runId: 'r', outcome: 'error' })
  })

  it('junta evento partido em vários chunks', async () => {
    const full = sse('RunContent', { run_id: 'r', content: 'texto dividido' })
    const { stream } = run([full.slice(0, 20), full.slice(20, 55), full.slice(55)])
    expect(events(await collect(stream))[0].content).toBe('texto dividido')
  })

  it('conexão cortada no meio vira RunError "other" e o desfecho é "error"', async () => {
    const { stream, onFinish } = run([sse('RunContent', { run_id: 'r', content: 'meio' })], {
      failWith: new TypeError('terminated')
    })
    const out = events(await collect(stream))
    expect(out.at(-1)).toMatchObject({ event: 'RunError', error: { kind: 'other' } })
    expect(onFinish).toHaveBeenCalledWith({ runId: 'r', outcome: 'error' })
  })

  it('prazo estourado vira RunError "timeout"', async () => {
    const expired = AbortSignal.abort(new DOMException('prazo', 'TimeoutError'))
    const { stream, onFinish } = run([sse('RunStarted', { run_id: 'r' })], {
      failWith: new DOMException('prazo', 'TimeoutError'),
      deadline: expired
    })
    const out = events(await collect(stream))
    expect(out.at(-1)).toMatchObject({ event: 'RunError', error: { kind: 'timeout' } })
    expect(onFinish).toHaveBeenCalledWith({ runId: 'r', outcome: 'timeout' })
  })

  it('stream que acaba sem RunCompleted fica registrado como "truncated"', async () => {
    const { stream, onFinish } = run([sse('RunContent', { run_id: 'r', content: 'a' })])
    await collect(stream)
    expect(onFinish).toHaveBeenCalledWith({ runId: 'r', outcome: 'truncated' })
  })

  it('o browser sair (cancel) é "aborted" e corta o upstream', async () => {
    const { stream, onFinish } = run([sse('RunStarted', { run_id: 'r' })])
    await stream.cancel()
    expect(onFinish).toHaveBeenCalledWith({ runId: undefined, outcome: 'aborted' })
  })
})

describe('classifyRunError', () => {
  it.each([
    '503 UNAVAILABLE: The model is overloaded. Please try again later.',
    'This model is currently experiencing high demand.',
    'Error code: 429 - rate limit reached',
    '529 overloaded_error',
    'RESOURCE_EXHAUSTED'
  ])('sobrecarga: %s', (content) => {
    expect(classifyRunError(content)).toBe('overloaded')
  })

  it.each([
    'insufficient_quota: You exceeded your current quota (429)',
    'Generate content requests per day limit exceeded on Free Tier. RESOURCE_EXHAUSTED',
    'GenerateRequestsPerDayPerProjectPerModel-FreeTier: daily limit'
  ])('cota esgotada no dia: %s', (content) => {
    expect(classifyRunError(content)).toBe('quota')
  })

  it('cota por MINUTO continua sendo sobrecarga (se resolve em segundos)', () => {
    expect(classifyRunError('429 RESOURCE_EXHAUSTED: requests per minute exceeded')).toBe('overloaded')
  })

  it.each([
    'ValueError: argumento inválido',
    '',
    undefined,
    { not: 'string' }
  ])('não é sobrecarga: %s', (content) => {
    expect(classifyRunError(content)).toBe('other')
  })
})

// Fixtures REAIS: streams gravados do orquestrador de verdade (sanitizados:
// run_id/session_id/created_at trocados; sem chave, host ou id de projeto).
// Foram capturados quando o Gemini respondeu 503 e depois 429 de cota diária,
// os dois como RunError dentro de um HTTP 200.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

async function throughBff(raw: string) {
  const onFinish = vi.fn<(summary: RunSummary) => void>()
  const out = await collect(createRunStream(streamOf([raw]), { deadline: neverAborted, onFinish }))
  return { out, onFinish }
}

// O que o browser faz com o que o BFF entregou.
function throughBrowser(sse: string): AgentMessage {
  let state: Message[] = chatReducer([], { type: 'send', question: 'q', userMessageId: 'u', agentMessageId: 'a' })
  parseBuffer(sse, (chunk) => {
    state = chatReducer(state, { type: 'chunk', chunk })
  })
  return state.at(-1) as AgentMessage
}

describe.each([
  ['run-error-503-alta-demanda.sse', 'overloaded', 'high demand'],
  ['run-error-429-cota-diaria.sse', 'quota', 'exceeded your current quota']
] as const)('fixture real %s', (file, kind, providerPhrase) => {
  it(`o BFF entrega RunError ${kind} e nada do texto do provedor`, async () => {
    const raw = fixture(file)
    expect(raw).toContain(providerPhrase) // o fixture de fato traz o texto cru
    const { out, onFinish } = await throughBff(raw)

    for (const leak of [providerPhrase, 'googleapis', 'aistudio', 'gemini-helium', 'model_provider', 'agent_name'])
      expect(out).not.toContain(leak)
    expect(events(out).map((e) => e.event)).toEqual(['RunStarted', 'RunError']) // ModelRequestStarted some
    expect(events(out)[1].error).toEqual({ kind })
    expect(onFinish).toHaveBeenCalledWith({ runId: expect.stringContaining('run1'), outcome: kind })
  })

  it(`o browser termina com status error e kind ${kind}`, async () => {
    const message = throughBrowser((await throughBff(fixture(file))).out)
    expect(message).toMatchObject({ status: 'error', error: { kind } })
  })
})
