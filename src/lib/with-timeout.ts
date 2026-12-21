// Prazo para uma chamada a um serviço externo (Redis). Sem isso, um serviço inalcançável pendura o
// pedido inteiro: o prazo do orquestrador só começa depois dos limites.

export class TimeoutError extends Error {
  constructor(readonly ms: number) {
    super(`Sem resposta em ${ms} ms`)
    this.name = 'TimeoutError'
  }
}

/** Rejeita com `TimeoutError` se `work` não terminar em `ms`. O que `work` fizer depois é ignorado. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(ms)), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error('falha desconhecida'))
      }
    )
  })
}

export type BackendFailure = 'timeout' | 'auth' | 'network' | 'other'

/**
 * Classifica por tipo e texto, mas devolve só um código: a mensagem original pode trazer
 * endpoint e outros detalhes, então nunca vai para o log.
 */
export function classifyBackendFailure(error: unknown): BackendFailure {
  if (error instanceof TimeoutError) return 'timeout'
  const cause = typeof error === 'object' && error !== null ? (error as { cause?: unknown }).cause : undefined
  const text = [error, cause].map(describe).join(' ')
  if (/wrongpass|noauth|unauthori[sz]ed|forbidden|invalid.*token|missing auth/i.test(text)) return 'auth'
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|UND_ERR/i.test(text)) return 'network'
  return 'other'
}

// Nome, mensagem e código de um erro (ou de um `cause` que nem seja instância de Error).
function describe(value: unknown): string {
  if (typeof value !== 'object' || value === null) return ''
  const { name, message, code } = value as Record<string, unknown>
  return [name, message, code].filter((part): part is string => typeof part === 'string').join(' ')
}
