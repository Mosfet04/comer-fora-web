// Adaptado de src/hooks/useAIResponseStream.tsx do playgroundOrquestrador
// (MIT, Copyright (c) 2025 Agno). O parser incremental (parseBuffer) é o
// original; saíram o login/401 e o store do playground, e o erro de HTTP passa
// a ser classificado a partir do status e do corpo do NOSSO /api/chat.
import { useCallback } from 'react'
import { z } from 'zod'

import type { RunChunk } from './chat-state'
import type { ChatError } from './chat-state'

// Fronteira do stream: evento sem `event` é descartado; campo com tipo errado
// vira ausente em vez de quebrar a conversa. O resto segue como veio.
const toolSchema = z.looseObject({
  tool_call_id: z.string().optional().catch(undefined),
  tool_name: z.string().optional().catch(undefined),
  tool_args: z.unknown().optional(),
  tool_call_error: z.boolean().optional().catch(undefined),
  result: z.unknown().optional(),
  created_at: z.number().optional().catch(undefined)
})
const runEventSchema = z.looseObject({
  event: z.string(),
  run_id: z.string().optional().catch(undefined),
  session_id: z.string().optional().catch(undefined),
  content: z.string().optional().catch(undefined),
  tool: toolSchema.optional().catch(undefined),
  error: z
    .object({ kind: z.enum(['overloaded', 'quota', 'timeout', 'other']) })
    .optional()
    .catch(undefined)
})

function processChunk(json: unknown, onChunk: (chunk: RunChunk) => void) {
  const parsed = runEventSchema.safeParse(json)
  if (parsed.success) onChunk(parsed.data as RunChunk)
}

/**
 * Extrai objetos JSON completos de um buffer, de forma incremental: o que não
 * fechou fica para o próximo chunk. Ignora o que vem antes do primeiro `{`
 * (as linhas `event:` do SSE). Devolve o resto ainda incompleto.
 */
export function parseBuffer(buffer: string, onChunk: (chunk: RunChunk) => void): string {
  let jsonStartIndex = buffer.indexOf('{')
  let jsonEndIndex = -1

  while (jsonStartIndex !== -1) {
    let braceCount = 0
    let inString = false
    let escaped = false

    for (let i = jsonStartIndex; i < buffer.length; i++) {
      const char = buffer[i]

      // Dentro de string, a barra invertida escapa o próximo caractere.
      if (escaped) {
        escaped = false
      } else if (inString && char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = !inString
      }

      if (!inString) {
        if (char === '{') braceCount++
        if (char === '}') braceCount--
      }

      if (braceCount === 0) {
        jsonEndIndex = i
        break
      }
    }

    if (jsonEndIndex !== -1) {
      const jsonString = buffer.slice(jsonStartIndex, jsonEndIndex + 1)
      // Objeto completo que o JSON.parse recusa é descartado e o stream segue.
      let json: unknown
      try {
        json = JSON.parse(jsonString)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
      if (json !== undefined) processChunk(json, onChunk)
      buffer = buffer.slice(jsonEndIndex + 1).trim()
      jsonStartIndex = buffer.indexOf('{')
      jsonEndIndex = -1
    } else {
      break // objeto ainda incompleto: espera o próximo chunk
    }
  }

  return buffer
}

const rateLimitSchema = z.object({
  error: z.literal('rate_limited'),
  scope: z.enum(['minute', 'day', 'global']).catch('minute'),
  retry_after: z.number().optional().catch(undefined)
})

// Falha do orquestrador: o BFF diz o código da falha (o mesmo que ele conta em `errors:<dia>:<codigo>`).
const upstreamFailureSchema = z.object({ kind: z.enum(['overloaded', 'quota', 'timeout', 'other']) })

/** Erro de HTTP do /api/chat -> o que a UI mostra. Nunca repassa texto do backend. */
export async function classifyHttpFailure(response: Response): Promise<ChatError> {
  const { status } = response
  if (status === 429) {
    const body = rateLimitSchema.safeParse(await response.json().catch(() => null))
    const scope = body.success ? body.data.scope : 'minute'
    const retryAfter = body.success ? body.data.retry_after : undefined
    if (scope === 'day') return { kind: 'daily_limit' }
    if (scope === 'global') return { kind: 'global_limit' }
    return { kind: 'rate_limited', retryAfter }
  }
  if (status === 400 || status === 413) return { kind: 'invalid' }
  // O código do BFF manda: um 500 do orquestrador chega como 503, mas é `other` ("indisponível"), não
  // sobrecarga. Só sem ele (erro da plataforma, que não passa pelo nosso código) vale o status.
  const upstream = upstreamFailureSchema.safeParse(await response.json().catch(() => null))
  if (upstream.success) return { kind: upstream.data.kind }
  if (status === 504) return { kind: 'timeout' }
  if (status === 502 || status === 503) return { kind: 'overloaded' }
  return { kind: 'other' }
}

export interface StreamOptions {
  apiUrl: string
  requestBody: Record<string, unknown>
  /** Abortado (saiu da página): nenhum callback depois disso. */
  signal: AbortSignal
  onChunk: (chunk: RunChunk) => void
  onError: (error: ChatError) => void
  onComplete: () => void
}

export default function useAIResponseStream() {
  const streamResponse = useCallback(async (options: StreamOptions): Promise<void> => {
    const { apiUrl, requestBody, signal, onError, onComplete } = options
    const onChunk = (chunk: RunChunk) => {
      if (!signal.aborted) options.onChunk(chunk)
    }

    let buffer = ''

    let response: Response
    try {
      response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal
      })
    } catch {
      if (!signal.aborted) onError({ kind: 'network' })
      return
    }

    if (!response.ok || !response.body) {
      const failure = await classifyHttpFailure(response)
      if (!signal.aborted) onError(failure)
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        buffer = parseBuffer(buffer, onChunk)
      }
      parseBuffer(buffer, onChunk)
    } catch {
      // Conexão caiu no meio: quem chama vê o fim sem RunCompleted/RunError.
      if (signal.aborted) return
    }
    if (!signal.aborted) onComplete()
  }, [])

  return { streamResponse }
}
