import { describe, expect, it } from 'vitest'

import type { RunChunk } from '@/lib/chat-state'
import { parseBuffer } from '@/lib/useAIResponseStream'

const collectFrom = (chunks: string[]) => {
  const seen: RunChunk[] = []
  let buffer = ''
  for (const piece of chunks) buffer = parseBuffer(buffer + piece, (c) => seen.push(c))
  return { seen, rest: buffer }
}

describe('parseBuffer (parser do stream, vindo do playground)', () => {
  it('lê eventos SSE inteiros, ignorando as linhas "event:"', () => {
    const { seen } = collectFrom([
      'event: RunContent\ndata: {"event":"RunContent","content":"a"}\n\n',
      'event: RunCompleted\ndata: {"event":"RunCompleted"}\n\n'
    ])
    expect(seen.map((e) => e.event)).toEqual(['RunContent', 'RunCompleted'])
  })

  it('espera o objeto fechar quando ele chega partido', () => {
    const { seen, rest } = collectFrom(['data: {"event":"RunCon', 'tent","content":"parti', 'do"}\n\n'])
    expect(seen).toHaveLength(1)
    expect(seen[0].content).toBe('partido')
    expect(rest).toBe('')
  })

  it('chaves e aspas dentro de string não confundem a contagem', () => {
    // JSON.stringify escapa aspas e barras como o agno faz no stream.
    const content = 'JSON na resposta: {"a": "}", "b": "x"} e uma barra \\ no fim'
    const { seen } = collectFrom([`data: ${JSON.stringify({ event: 'RunContent', content })}\n\n`])
    expect(seen).toHaveLength(1)
    expect(seen[0].content).toBe(content)
  })

  it('descarta evento sem "event" e segue com o próximo', () => {
    const { seen } = collectFrom(['data: {"foo":1}\n\ndata: {"event":"RunStarted","run_id":"r"}\n\n'])
    expect(seen.map((e) => e.event)).toEqual(['RunStarted'])
  })

  it('JSON inválido (ex.: NaN) é descartado sem derrubar o stream', () => {
    const { seen } = collectFrom(['data: {"event":"RunContent","x":NaN}\n\ndata: {"event":"RunCompleted"}\n\n'])
    expect(seen.map((e) => e.event)).toEqual(['RunCompleted'])
  })

  it('campo com tipo errado vira ausente em vez de quebrar', () => {
    const { seen } = collectFrom(['data: {"event":"RunContent","run_id":123,"content":"ok"}\n\n'])
    expect(seen[0]).toMatchObject({ event: 'RunContent', content: 'ok' })
    expect(seen[0].run_id).toBeUndefined()
  })
})
