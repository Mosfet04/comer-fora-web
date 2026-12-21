import 'server-only'

import { describeException, type RunErrorDetail } from '@/lib/run-error'

import { getServerEnv } from './env'
import { log } from './log'

// Cliente mínimo do orquestrador (agno): só o run em stream. Adaptado do
// `streamOrchestrator` do playgroundOrquestrador (MIT); sem a API Admin, sem
// sessões, sem chave admin.

export const AGENT_ID = 'copiloto-comer-fora'
/** Prazo TOTAL do run (cabeçalhos + stream), não só até os cabeçalhos. */
export const UPSTREAM_TIMEOUT_MS = 60_000

export type UpstreamFailure =
  | 'unavailable' // 5xx, 429, rede: o modelo/orquestrador não atendeu agora
  | 'timeout'
  | 'misconfigured' // 401/403: a nossa chave não vale (problema nosso, não do usuário)
  | 'rejected' // 404/422/outros 4xx: pedido que o orquestrador recusou

export type StartRunResult =
  | { ok: true; body: ReadableStream<Uint8Array>; status: number }
  // `errorClass`/`errorCode`: só nome da classe e código de sistema da falha de rede (nunca a mensagem).
  | ({ ok: false; failure: UpstreamFailure; status?: number } & Pick<RunErrorDetail, 'errorClass' | 'errorCode'>)

export interface RunInput {
  message: string
  sessionId: string
  userId: string
}

const failureForStatus = (status: number): UpstreamFailure => {
  if (status === 401 || status === 403) return 'misconfigured'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 429 || status >= 500) return 'unavailable'
  return 'rejected'
}

/** `signal` já combina o abort do browser com o prazo total. */
export async function startRun(input: RunInput, signal: AbortSignal): Promise<StartRunResult> {
  const { ORQ_BASE_URL, ORQ_RUN_KEY } = getServerEnv()

  // O orquestrador espera multipart/form-data (mesmo contrato do playground).
  const form = new FormData()
  form.set('message', input.message)
  form.set('stream', 'true')
  form.set('session_id', input.sessionId)
  form.set('user_id', input.userId)

  let response: Response
  try {
    response = await fetch(`${ORQ_BASE_URL.replace(/\/+$/, '')}/agents/${AGENT_ID}/runs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ORQ_RUN_KEY}` },
      body: form,
      cache: 'no-store',
      signal
    })
  } catch (error) {
    const timeout = error instanceof Error && error.name === 'TimeoutError'
    // Só o nome da classe e o código de sistema: a mensagem de rede cita o host interno.
    const { errorClass, errorCode } = describeException(error)
    log('warn', 'upstream_fetch_failed', { error: errorClass ?? 'unknown', error_code: errorCode })
    return { ok: false, failure: timeout ? 'timeout' : 'unavailable', errorClass, errorCode }
  }

  if (!response.ok) {
    void response.body?.cancel() // libera a conexão sem ler o corpo (nunca sai daqui)
    const failure = failureForStatus(response.status)
    log('warn', 'upstream_status', { status: response.status, failure })
    return { ok: false, failure, status: response.status }
  }
  if (!response.body) return { ok: false, failure: 'unavailable', status: response.status }
  return { ok: true, body: response.body, status: response.status }
}
