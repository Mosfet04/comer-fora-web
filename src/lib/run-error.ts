// Detalhe de um run que falhou, para o log e para o contador de erros. Puro (sem server-only).
//
// REGRA DE OURO: nada aqui devolve texto que veio do provedor ou do orquestrador. Cada campo é um
// número dentro de um intervalo, um item de uma lista fechada ou um identificador que passa por uma
// regex curta (só letras e "_", sem dígito): uma mensagem, uma URL, o IP de um host interno ou uma
// chave ecoada pelo provedor não cabem nesses formatos e são descartados em silêncio.

export type RunErrorKind = 'overloaded' | 'quota' | 'timeout' | 'other'

/** Lista fechada: é a única fonte do `<codigo>` na chave do contador (nunca texto do payload). */
export const RUN_ERROR_KINDS: readonly RunErrorKind[] = ['overloaded', 'quota', 'timeout', 'other']

/** Que sinal revelou a falha. */
export type RunErrorEvent =
  | 'RunError' // o orquestrador mandou o evento RunError (HTTP 200 já devolvido)
  | 'stream_exception' // conexão cortada ou prazo estourado no meio do stream
  | 'stream_closed' // o stream acabou sem RunCompleted, RunError nem RunCancelled
  | 'http_status' // resposta não-2xx antes de qualquer evento
  | 'fetch_failed' // sem resposta alguma (rede, DNS, prazo antes dos cabeçalhos)

/** Em que ponto do run a falha apareceu. */
export type RunErrorPhase = 'before_stream' | 'before_tool' | 'in_tool' | 'after_tool'

export interface RunErrorDetail {
  event: RunErrorEvent
  code: RunErrorKind
  phase: RunErrorPhase
  /** Milissegundos entre o pedido chegar ao BFF e o erro ser visto. */
  elapsedMs: number
  runId?: string
  /** Status HTTP da resposta do orquestrador (200 num RunError no meio do stream). */
  upstreamStatus?: number
  /** Código HTTP que o provedor do modelo informou dentro do erro (503, 429...). */
  providerCode?: number
  /** Status simbólico do provedor, só de uma lista fechada (UNAVAILABLE, RESOURCE_EXHAUSTED...). */
  providerStatus?: string
  /** Campo `error_type` do evento (ex.: model_provider_error). */
  errorType?: string
  /** Nome da classe do erro (ex.: TypeError, RateLimitError). */
  errorClass?: string
  /** Código de sistema do erro de conexão (ex.: UND_ERR_SOCKET, ECONNRESET). */
  errorCode?: string
  /** Tamanho do texto de erro do provedor: só o número, para distinguir vazio de longo. */
  contentLen?: number
  /** Último evento do stream visto antes do erro (inclui os que o BFF não repassa). */
  lastEvent?: string
  toolsStarted: number
  toolsCompleted: number
  /** RunContent com texto já entregues: > 0 quer dizer "no meio da resposta". */
  contentEvents: number
}

// --- sanitização -------------------------------------------------------------------------------

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const ERROR_TYPE = /^(?:[a-z]+(?:_[a-z]+){0,5}|[A-Z][A-Za-z]{2,47})$/
const EVENT_NAME = /^[A-Z][A-Za-z]{2,39}$/
const CLASS_NAME = /^[A-Za-z][A-Za-z_.]{2,63}$/
const SYSTEM_CODE = /^[A-Z][A-Z_]{2,39}$/
const RUN_ID = /^[\w-]{1,64}$/

const accept = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === 'string' && pattern.test(value) ? value : undefined

export const safeEventName = (value: unknown) => accept(value, EVENT_NAME)
export const safeRunId = (value: unknown) => accept(value, RUN_ID)

// Status simbólicos conhecidos: gRPC/Google (os 16 códigos de erro canônicos) e os tipos de erro mais
// comuns de outros provedores (insufficient_quota, overloaded_error...). Qualquer outra string é
// descartada, então um segredo ecoado no campo `status` nunca chega ao log.
const PROVIDER_STATUS = new Set([
  'CANCELLED',
  'UNKNOWN',
  'INVALID_ARGUMENT',
  'DEADLINE_EXCEEDED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'FAILED_PRECONDITION',
  'ABORTED',
  'OUT_OF_RANGE',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
  'UNAUTHENTICATED',
  'insufficient_quota',
  'rate_limit_exceeded',
  'rate_limit_error',
  'overloaded_error',
  'api_error',
  'invalid_request_error',
  'authentication_error',
  'permission_error',
  'not_found_error',
  'server_error',
  'context_length_exceeded'
])
const PROVIDER_STATUS_IN_TEXT = new RegExp(`\\b(?:${[...PROVIDER_STATUS].join('|')})\\b`)
const HTTP_CODE_IN_TEXT = /\b(?:error code|status(?: code)?|code)\W{0,3}([1-5]\d{2})\b/i
const LEADING_CLASS = /^\s*((?:[A-Za-z_]+\.)*[A-Za-z_]+(?:Error|Exception))\b/

const httpCode = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && /^[1-5]\d{2}$/.test(value) ? Number(value) : value
  return typeof n === 'number' && Number.isInteger(n) && n >= 100 && n <= 599 ? n : undefined
}
const providerStatus = (value: unknown) =>
  typeof value === 'string' && PROVIDER_STATUS.has(value) ? value : undefined

// Teto do texto examinado: o provedor pode mandar um corpo enorme.
const MAX_PARSED = 20_000
const MAX_SCANNED = 8_000

// --- o que o payload de um RunError revela ------------------------------------------------------

export type ErrorPayloadInfo = Pick<
  RunErrorDetail,
  'errorType' | 'errorClass' | 'providerCode' | 'providerStatus' | 'contentLen'
>

/**
 * Campos seguros de um evento RunError do agno. Aceita o erro do Google (`{"error":{"code":503,
 * "status":"UNAVAILABLE"}}`), o formato `{"error":{"type":...}}` de outros provedores e texto livre (`RateLimitError: ...`,
 * `Error code: 503 - ...`). Nunca devolve `message`, `details` nem trecho do texto.
 */
export function inspectRunError(data: Json): ErrorPayloadInfo {
  const content = typeof data.content === 'string' ? data.content : ''
  const info: ErrorPayloadInfo = { errorType: accept(data.error_type, ERROR_TYPE) }
  if (typeof data.content === 'string') info.contentLen = content.length

  let parsed: unknown
  if (content.length > 0 && content.length <= MAX_PARSED && content.trimStart().startsWith('{')) {
    try {
      parsed = JSON.parse(content)
    } catch {
      // texto que só começa com "{": trata como texto
    }
  }
  const root = isRecord(parsed) ? (isRecord(parsed.error) ? parsed.error : parsed) : undefined
  const head = content.slice(0, MAX_SCANNED)

  if (root) {
    info.providerCode = httpCode(root.code) ?? httpCode(root.status)
    info.providerStatus = [root.status, root.type, root.code].map(providerStatus).find(Boolean)
  } else {
    const code = HTTP_CODE_IN_TEXT.exec(head)?.[1]
    info.providerCode = httpCode(code)
    info.providerStatus = PROVIDER_STATUS_IN_TEXT.exec(head)?.[0]
    info.errorClass = accept(LEADING_CLASS.exec(head)?.[1], CLASS_NAME)
  }
  return info
}

/** Nome da classe e código de sistema de uma exceção. A mensagem fica de fora: cita host e porta. */
export function describeException(error: unknown): Pick<RunErrorDetail, 'errorClass' | 'errorCode'> {
  if (!isRecord(error) && !(error instanceof Error)) return {}
  const record = error as unknown as Json
  const cause = isRecord(record.cause) || record.cause instanceof Error ? (record.cause as unknown as Json) : undefined
  const code = [record.code, cause?.code].map((value) => accept(value, SYSTEM_CODE)).find(Boolean)
  return { errorClass: accept(record.name, CLASS_NAME), errorCode: code }
}

// --- classificação e montagem --------------------------------------------------------------------

export const phaseOf = (toolsStarted: number, toolsCompleted: number): RunErrorPhase =>
  toolsStarted === 0 ? 'before_tool' : toolsStarted > toolsCompleted ? 'in_tool' : 'after_tool'

/**
 * Código da falha quando o orquestrador nem chegou a abrir o stream. 429/502/503/529 = o modelo ou o
 * orquestrador não deu conta agora (a UI mostra "sobrecarregado"); 500, 401/403 e o resto contam
 * como `other` (a UI mostra "indisponível"): a mensagem sai deste mesmo código, via `kind` no corpo.
 */
export function classifyUpstreamStatus(status: number | undefined, timedOut: boolean): RunErrorKind {
  if (timedOut || status === 408 || status === 504) return 'timeout'
  if (status === 429 || status === 502 || status === 503 || status === 529) return 'overloaded'
  return 'other'
}

export interface HttpFailureInput {
  status?: number
  timedOut: boolean
  elapsedMs: number
  errorClass?: string
  errorCode?: string
}

/** Detalhe de uma falha antes do stream: resposta não-2xx (`status`) ou nenhuma resposta. */
export function httpRunError(input: HttpFailureInput): RunErrorDetail {
  return {
    event: input.status === undefined ? 'fetch_failed' : 'http_status',
    code: classifyUpstreamStatus(input.status, input.timedOut),
    phase: 'before_stream',
    elapsedMs: Math.max(0, input.elapsedMs),
    upstreamStatus: input.status,
    errorClass: input.errorClass,
    errorCode: input.errorCode,
    toolsStarted: 0,
    toolsCompleted: 0,
    contentEvents: 0
  }
}

/** Campos do log `run_error`. Só escalares, e é este mapa que o teste de vazamento confere. */
export function runErrorLogFields(detail: RunErrorDetail) {
  return {
    run_id: detail.runId,
    event: detail.event,
    code: detail.code,
    phase: detail.phase,
    latency_ms: detail.elapsedMs,
    upstream_status: detail.upstreamStatus,
    provider_code: detail.providerCode,
    provider_status: detail.providerStatus,
    error_type: detail.errorType,
    error_class: detail.errorClass,
    error_code: detail.errorCode,
    content_len: detail.contentLen,
    last_event: detail.lastEvent,
    tools_started: detail.toolsStarted,
    tools_completed: detail.toolsCompleted,
    content_events: detail.contentEvents
  }
}
