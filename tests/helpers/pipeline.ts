import { readFileSync } from 'node:fs'

import { vi } from 'vitest'

import { chatReducer, type AgentMessage, type Message } from '@/lib/chat-state'
import { createRunStream, type RunSummary } from '@/lib/run-stream'
import { parseBuffer } from '@/lib/useAIResponseStream'

export const neverAborted = new AbortController().signal

export function streamOf(chunks: string[], failWith?: Error) {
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

export async function collect(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out
    out += decoder.decode(value, { stream: true })
  }
}

export const events = (raw: string) =>
  raw
    .split('\n\n')
    .filter(Boolean)
    .map((block) => JSON.parse(block.split('\n').find((l) => l.startsWith('data:'))!.slice(5)))

/** Fixtures REAIS: streams gravados do orquestrador, sanitizados (ids, horários, chaves e host). */
export const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')

export async function throughBff(raw: string) {
  const onFinish = vi.fn<(summary: RunSummary) => void>()
  const out = await collect(createRunStream(streamOf([raw]), { deadline: neverAborted, onFinish }))
  return { out, onFinish }
}

/** O que o browser faz com o que o BFF entregou. */
export function throughBrowser(sse: string): AgentMessage {
  let state: Message[] = chatReducer([], { type: 'send', question: 'q', userMessageId: 'u', agentMessageId: 'a' })
  parseBuffer(sse, (chunk) => {
    state = chatReducer(state, { type: 'chunk', chunk })
  })
  return state.at(-1) as AgentMessage
}
