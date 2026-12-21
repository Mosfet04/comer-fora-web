import { NextResponse, after, type NextRequest } from 'next/server'

import { clientIp, isCrossSite } from '@/lib/request'
import { httpRunError, type RunErrorDetail } from '@/lib/run-error'
import { createRunStream } from '@/lib/run-stream'
import { MAX_BODY_BYTES, chatBodySchema } from '@/lib/schemas'
import { EnvError } from '@/server/env'
import { log } from '@/server/log'
import { UPSTREAM_TIMEOUT_MS, startRun, type UpstreamFailure } from '@/server/orchestrator'
import { logRunError } from '@/server/run-errors'
import { checkChat, ipKey, recordRun, recordRunError } from '@/server/services'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// Folga sobre o prazo de 60 s do orquestrador, para o aviso de timeout sair.
// Se o plano da Vercel limitar a menos que isto, baixe para o teto do plano.
export const maxDuration = 90

const json = (status: number, body: Record<string, unknown>, headers: HeadersInit = {}) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

// Status HTTP da resposta. A mensagem que a UI mostra vem do `kind` do corpo (ver mais abaixo), não
// do status: um 500 do orquestrador chega aqui como 503 e a UI mostra "indisponível", não "sobrecarregado".
// 500 = problema nosso, sem detalhe.
const FAILURE_RESPONSE: Record<UpstreamFailure, { status: number; error: string }> = {
  unavailable: { status: 503, error: 'upstream_unavailable' },
  timeout: { status: 504, error: 'upstream_timeout' },
  misconfigured: { status: 500, error: 'internal' },
  rejected: { status: 500, error: 'internal' }
}

export async function POST(request: NextRequest) {
  const started = Date.now()
  // Nunca o texto: só o tamanho.
  let messageLength: number | undefined
  const done = (status: number, reason: string, extra: Record<string, string | number> = {}) =>
    log(status >= 500 ? 'error' : 'info', 'chat', {
      status,
      reason,
      latency_ms: Date.now() - started,
      msg_len: messageLength,
      ...extra
    })

  if (isCrossSite(request.headers)) {
    done(403, 'cross_site')
    return json(403, { error: 'forbidden' })
  }

  // 1) Corpo: tamanho bruto e schema (sem eco do que veio).
  const raw = await request.text().catch(() => '')
  if (raw.length > MAX_BODY_BYTES) {
    done(413, 'body_too_large')
    return json(413, { error: 'payload_too_large' })
  }
  let parsedJson: unknown = null
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    // corpo que não é JSON cai no 400 abaixo
  }
  const body = chatBodySchema.safeParse(parsedJson)
  if (!body.success) {
    const candidate = (parsedJson as { message?: unknown } | null)?.message
    messageLength = typeof candidate === 'string' ? candidate.length : undefined
    done(400, 'invalid_body')
    return json(400, { error: 'invalid_body' })
  }
  messageLength = body.data.message.length

  // 2) Limites: por IP primeiro, teto global depois (ver checkChatLimits).
  let limit
  try {
    limit = await checkChat(ipKey(clientIp(request.headers)))
  } catch (error) {
    if (error instanceof EnvError) {
      log('error', 'env_invalid', { variables: error.variables.join(',') })
      done(500, 'env_invalid')
      return json(500, { error: 'internal' })
    }
    throw error
  }
  if (!limit.ok) {
    done(429, `limit_${limit.reason}`)
    return json(
      429,
      { error: 'rate_limited', scope: limit.reason, retry_after: limit.retryAfterSec },
      { 'Retry-After': String(limit.retryAfterSec) }
    )
  }

  // 3) Run no orquestrador, com prazo total de 60 s e abort do browser.
  // O pedido entra no denominador da taxa de erro (`runs:<dia>`) antes da chamada, seja qual for o
  // desfecho. Roda em `after` para não somar latência e para ter o mesmo destino do contador de erros.
  after(() => recordRun())
  const deadline = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
  const signal = AbortSignal.any([request.signal, deadline])
  const result = await startRun(
    { message: body.data.message, sessionId: body.data.session_id, userId: body.data.user_id },
    signal
  )
  if (!result.ok) {
    const failed = httpRunError({
      status: result.status,
      timedOut: result.failure === 'timeout',
      elapsedMs: Date.now() - started,
      errorClass: result.errorClass,
      errorCode: result.errorCode
    })
    logRunError(failed)
    after(() => recordRunError(failed.code))
    const { status, error } = FAILURE_RESPONSE[result.failure]
    done(status, `upstream_${result.failure}`, result.status ? { upstream_status: result.status } : {})
    // `kind` é o MESMO código que vai para `errors:<dia>:<codigo>`: a UI escolhe a mensagem por ele,
    // então o que o usuário lê e o que o slide conta não divergem.
    return json(status, { error, kind: failed.code })
  }

  // Uma falha do run (RunError, conexão cortada, stream sem fim) é logada na hora e contada depois
  // da resposta, em `after`: o Vercel pode congelar a função assim que o stream fecha, e um INCR
  // solto no ar se perderia. `settle` libera o `after` no fim do stream, com ou sem erro.
  let settle: (error?: RunErrorDetail) => void = () => {}
  const outcomeOfRun = new Promise<RunErrorDetail | undefined>((resolve) => {
    settle = resolve
  })
  after(async () => {
    const error = await outcomeOfRun
    if (error) await recordRunError(error.code)
  })

  const stream = createRunStream(result.body, {
    deadline,
    clientSignal: request.signal,
    upstreamStatus: result.status,
    startedAt: started,
    onRunError: (detail) => {
      logRunError(detail)
      settle(detail)
    },
    onFinish: ({ runId, outcome }) => {
      log('info', 'chat', {
        status: 200,
        reason: 'stream_end',
        outcome,
        run_id: runId,
        latency_ms: Date.now() - started,
        msg_len: messageLength
      })
      settle(undefined)
    }
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no'
    }
  })
}
