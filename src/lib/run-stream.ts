// Passa o SSE do orquestrador (agno) para o browser, evento a evento, sem
// esperar o fim do run. Puro (sem server-only) para ser testado com streams
// fake. Adaptado de `classifyRunErrors` do playgroundOrquestrador (MIT).
//
// O que muda no caminho:
//  1. RunError vira um código (`overloaded` | `other`): o texto do provedor, a
//     stack e qualquer segredo que ele ecoe NUNCA chegam ao browser.
//  2. Só passam os eventos e campos que a UI usa (lista de permissão); o resto
//     do payload do agno (messages, instruções, modelo...) fica no servidor.
//  3. O stream é observado: run_id e desfecho voltam em `onFinish` para o log.
//  4. Falha de run (RunError, conexão cortada, stream sem fim) vira um `RunErrorDetail` em
//     `onRunError`: só números e identificadores validados, nunca o texto do erro (run-error.ts).

import {
  describeException,
  inspectRunError,
  phaseOf,
  safeEventName,
  safeRunId,
  type RunErrorDetail,
  type RunErrorEvent,
  type RunErrorKind
} from './run-error'

export type { RunErrorKind }

export type RunOutcome =
  | 'completed'
  | 'cancelled'
  | 'overloaded'
  | 'quota'
  | 'error'
  | 'timeout'
  | 'aborted'
  | 'truncated'

export interface RunSummary {
  runId?: string
  outcome: RunOutcome
}

// Sobrecarga ou limite do provedor: 503 "high demand" / UNAVAILABLE (Gemini),
// 429 e rate limit (OpenAI/Gemini RESOURCE_EXHAUSTED), 529 overloaded
// (outros provedores). Cota esgotada no dia é tratada à parte (QUOTA_EXHAUSTED).
const OVERLOADED_TEXT = /high demand|overloaded|rate.?limit|too many requests/i
const OVERLOADED_STATUS = /\bUNAVAILABLE\b|\bRESOURCE_EXHAUSTED\b|\b(?:429|503|529)\b/
// Cota esgotada NO DIA (Gemini free tier: "Generate content requests per day
// limit exceeded", 429 RESOURCE_EXHAUSTED; OpenAI: insufficient_quota). Não passa
// em segundos: dizer "tente em alguns segundos" enganaria e o Reenviar só
// gastaria mais chamadas. Cota por MINUTO continua sendo sobrecarga (se resolve).
const QUOTA_EXHAUSTED = /insufficient_quota|per.?day|daily/i
// Teto do texto examinado: o provedor pode mandar um corpo enorme.
const MAX_SCANNED = 8_000

export function classifyRunError(content: unknown): RunErrorKind {
  if (typeof content !== 'string' || content === '') return 'other'
  const head = content.slice(0, MAX_SCANNED)
  if (QUOTA_EXHAUSTED.test(head)) return 'quota'
  return OVERLOADED_TEXT.test(head) || OVERLOADED_STATUS.test(head) ? 'overloaded' : 'other'
}

const FORWARDED_EVENTS = new Set([
  'RunStarted',
  'RunContent',
  'RunCompleted',
  'RunCancelled',
  'RunError',
  'ToolCallStarted',
  'ToolCallCompleted'
])

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const pickTool = (tool: unknown) => {
  if (!isRecord(tool)) return undefined
  return {
    tool_call_id: tool.tool_call_id,
    tool_name: tool.tool_name,
    tool_args: tool.tool_args,
    tool_call_error: tool.tool_call_error,
    result: tool.result,
    created_at: tool.created_at
  }
}

const frame = (payload: Json) => `event: ${String(payload.event)}\ndata: ${JSON.stringify(payload)}\n\n`

export interface RunStreamOptions {
  /** Prazo total do run (AbortSignal.timeout): distingue timeout de queda de rede. */
  deadline: AbortSignal
  onFinish: (summary: RunSummary) => void
  /** Chamado no máximo uma vez por run que falhou, assim que o erro é visto (sem esperar o fim). */
  onRunError?: (detail: RunErrorDetail) => void
  /** O browser saiu: uma conexão cortada depois disso não é falha do run. */
  clientSignal?: AbortSignal
  /** Status HTTP da resposta do orquestrador (200 num stream), só para o log do erro. */
  upstreamStatus?: number
  /** Quando o pedido chegou ao BFF (ms). Padrão: a criação do stream. */
  startedAt?: number
  /** Relógio, injetável nos testes. */
  now?: () => number
}

export function createRunStream(
  upstream: ReadableStream<Uint8Array>,
  { deadline, onFinish, onRunError, clientSignal, upstreamStatus, startedAt, now = Date.now }: RunStreamOptions
): ReadableStream<Uint8Array> {
  const reader = upstream.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()

  let pending = ''
  let runId: string | undefined
  let outcome: RunOutcome = 'truncated'
  let sawDelta = false
  let finished = false

  // Contexto do run para o log do erro: só contagens e o nome do último evento.
  const began = startedAt ?? now()
  let lastEvent: string | undefined
  let toolsStarted = 0
  let toolsCompleted = 0
  let contentEvents = 0
  let reported = false

  const track = (event: string) => {
    lastEvent = safeEventName(event) ?? lastEvent
    if (event === 'ToolCallStarted') toolsStarted += 1
    else if (event === 'ToolCallCompleted') toolsCompleted += 1
  }

  // Uma falha por run: um RunError seguido de conexão cortada não conta duas vezes.
  const report = (event: RunErrorEvent, code: RunErrorKind, extra: Partial<RunErrorDetail> = {}) => {
    if (reported) return
    reported = true
    try {
      onRunError?.({
        event,
        code,
        phase: phaseOf(toolsStarted, toolsCompleted),
        elapsedMs: Math.max(0, now() - began),
        runId: safeRunId(runId),
        upstreamStatus,
        lastEvent,
        toolsStarted,
        toolsCompleted,
        contentEvents,
        ...extra
      })
    } catch {
      // observabilidade nunca derruba o stream
    }
  }

  const finish = () => {
    if (finished) return
    finished = true
    onFinish({ runId, outcome })
  }

  // Devolve o evento já filtrado, ou null para descartar o bloco.
  const handleBlock = (block: string): string | null => {
    // Comentário SSE (":keepalive"): passa para a conexão não ser derrubada.
    if (block.startsWith(':')) return `${block}\n\n`
    const dataLine = block.split('\n').find((line) => line.startsWith('data:'))
    if (!dataLine) return null
    let data: unknown
    try {
      data = JSON.parse(dataLine.slice('data:'.length))
    } catch {
      return null
    }
    if (!isRecord(data)) return null

    // O agno às vezes manda `event: message` e o tipo só no `data`.
    const eventLine = block.split('\n').find((line) => line.startsWith('event:'))
    const event =
      typeof data.event === 'string' ? data.event : eventLine?.slice('event:'.length).trim()
    if (!event) return null
    // O RunError é o evento que estamos explicando: o contexto dele é o do evento anterior.
    if (event !== 'RunError') track(event)
    if (!FORWARDED_EVENTS.has(event)) return null

    if (!runId && typeof data.run_id === 'string') runId = data.run_id
    const base = { event, run_id: data.run_id, session_id: data.session_id, created_at: data.created_at }

    switch (event) {
      case 'RunContent':
        if (typeof data.content !== 'string') return null // delta sem texto (ex.: só raciocínio)
        sawDelta = true
        contentEvents += 1
        return frame({ ...base, content: data.content })
      case 'RunCompleted':
        outcome = 'completed'
        // Com deltas já entregues o texto final seria só duplicado.
        return frame({
          ...base,
          content: !sawDelta && typeof data.content === 'string' ? data.content : undefined
        })
      case 'RunCancelled':
        outcome = 'cancelled'
        return frame(base)
      case 'RunError': {
        const kind = classifyRunError(data.content)
        outcome = kind === 'overloaded' ? 'overloaded' : kind === 'quota' ? 'quota' : 'error'
        report('RunError', kind, inspectRunError(data))
        return frame({ ...base, error: { kind } })
      }
      case 'ToolCallStarted':
      case 'ToolCallCompleted':
        return frame({ ...base, tool: pickTool(data.tool) })
      default:
        return frame(base) // RunStarted
    }
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) {
            const rest = pending.trim()
            pending = ''
            const out = rest ? handleBlock(rest) : null
            if (out) controller.enqueue(encoder.encode(out))
            // Acabou sem RunCompleted, RunError nem RunCancelled: resposta cortada sem explicação.
            if (outcome === 'truncated') report('stream_closed', 'other')
            finish()
            controller.close()
            return
          }
          pending += decoder.decode(value, { stream: true })
          const frames: string[] = []
          for (let end = pending.indexOf('\n\n'); end !== -1; end = pending.indexOf('\n\n')) {
            const out = handleBlock(pending.slice(0, end))
            pending = pending.slice(end + 2)
            if (out) frames.push(out)
          }
          if (frames.length > 0) {
            controller.enqueue(encoder.encode(frames.join('')))
            return
          }
        }
      } catch (error) {
        // O browser saiu (o abort dele corta o fetch): ninguém para avisar, e não é falha do run.
        if (clientSignal?.aborted && !deadline.aborted) {
          if (outcome === 'truncated') outcome = 'aborted'
          finish()
          controller.close()
          return
        }
        // Prazo estourado ou conexão cortada no meio: fecha com um erro
        // classificado, que a UI mostra com o botão Reenviar.
        const timedOut = deadline.aborted
        // Só conta como falha do run se nenhum evento terminal chegou antes do corte.
        if (outcome === 'truncated') {
          outcome = timedOut ? 'timeout' : 'error'
          report('stream_exception', timedOut ? 'timeout' : 'other', describeException(error))
        }
        controller.enqueue(
          encoder.encode(
            frame({ event: 'RunError', run_id: runId, error: { kind: timedOut ? 'timeout' : 'other' } })
          )
        )
        finish()
        controller.close()
      }
    },
    cancel(reason) {
      // O browser saiu: corta o fetch ao orquestrador.
      if (outcome === 'truncated') outcome = 'aborted'
      finish()
      return reader.cancel(reason)
    }
  })
}
