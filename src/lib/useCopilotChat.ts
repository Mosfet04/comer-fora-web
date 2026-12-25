'use client'

import { useCallback, useEffect, useReducer, useRef } from 'react'

import { SLOW_START_MS, chatReducer, isServerWarm, isStreaming, type Message, type Vote } from './chat-state'
import { getAnonymousUserId, uuid } from './ids'
import useAIResponseStream from './useAIResponseStream'

export function useCopilotChat() {
  const [messages, dispatch] = useReducer(chatReducer, [] as Message[])
  const { streamResponse } = useAIResponseStream()
  const abortRef = useRef<AbortController | null>(null)
  // Uma sessão por conversa (o orquestrador guarda o histórico por session_id).
  const sessionRef = useRef<string | null>(null)
  // Evita dois envios no mesmo tick (o state do reducer só atualiza no render).
  const busyRef = useRef(false)
  // Última resposta do servidor. O reset não apaga: conversa nova, mesmos containers.
  const lastResponseAtRef = useRef<number | null>(null)
  const streaming = isStreaming(messages)

  // Saiu da página: corta o fetch (e o BFF corta o do orquestrador).
  useEffect(() => () => abortRef.current?.abort(), [])

  const run = useCallback(
    async (question: string) => {
      busyRef.current = true
      const controller = new AbortController()
      abortRef.current = controller
      const agentMessageId = uuid()
      dispatch({ type: 'send', question, userMessageId: uuid(), agentMessageId })
      const slowTimer = isServerWarm(lastResponseAtRef.current, Date.now())
        ? undefined
        : setTimeout(() => dispatch({ type: 'slow', messageId: agentMessageId }), SLOW_START_MS)
      sessionRef.current ??= uuid()
      try {
        await streamResponse({
          apiUrl: '/api/chat',
          requestBody: {
            message: question,
            session_id: sessionRef.current,
            user_id: getAnonymousUserId()
          },
          signal: controller.signal,
          onChunk: (chunk) => {
            // RunError não prova que o servidor está ligado: pode ser o prazo do BFF.
            if (chunk.event !== 'RunError') lastResponseAtRef.current = Date.now()
            dispatch({ type: 'chunk', chunk })
          },
          onError: (error) => dispatch({ type: 'fail', error }),
          onComplete: () => dispatch({ type: 'end' })
        })
      } finally {
        clearTimeout(slowTimer)
        busyRef.current = false
      }
    },
    [streamResponse]
  )

  const send = useCallback(
    (text: string) => {
      const question = text.trim()
      if (!question || busyRef.current) return
      void run(question)
    },
    [run]
  )

  /** Reenviar: descarta o par pergunta/resposta com erro e manda a pergunta de novo. */
  const retry = useCallback(
    (question: string) => {
      if (busyRef.current) return
      dispatch({ type: 'discard-failed' })
      void run(question)
    },
    [run]
  )

  /** Feedback por resposta. Só o run_id e o voto saem; nunca o texto. */
  const vote = useCallback(async (messageId: string, runId: string, value: Vote) => {
    dispatch({ type: 'vote', messageId, vote: value })
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_id: runId, util: value === 'up' })
      })
      if (!response.ok) throw new Error('feedback_failed')
    } catch {
      // Não registrou: devolve o botão para a pessoa tentar de novo.
      dispatch({ type: 'vote', messageId, vote: undefined })
    }
  }, [])

  const reset = useCallback(() => {
    abortRef.current?.abort()
    busyRef.current = false
    sessionRef.current = null
    dispatch({ type: 'reset' })
  }, [])

  return { messages, streaming, send, retry, vote, reset }
}
