import { describe, expect, it } from 'vitest'

import {
  chatReducer,
  isStreaming,
  runningTool,
  type AgentMessage,
  type ChatAction,
  type Message,
  type RunChunk
} from '@/lib/chat-state'

const send = (state: Message[], question = 'oi'): Message[] =>
  chatReducer(state, { type: 'send', question, userMessageId: `u${state.length}`, agentMessageId: `a${state.length}` })

const apply = (state: Message[], ...actions: ChatAction[]) => actions.reduce(chatReducer, state)
const chunk = (c: RunChunk): ChatAction => ({ type: 'chunk', chunk: c })
const last = (state: Message[]) => state.at(-1) as AgentMessage

describe('chatReducer', () => {
  it('send cria a pergunta e a resposta em streaming', () => {
    const state = send([], 'Qual o limite?')
    expect(state).toHaveLength(2)
    expect(state[0]).toMatchObject({ role: 'user', content: 'Qual o limite?' })
    expect(last(state)).toMatchObject({ role: 'agent', status: 'streaming', question: 'Qual o limite?' })
    expect(isStreaming(state)).toBe(true)
  })

  it('acumula os deltas, guarda o run_id e fecha no RunCompleted', () => {
    const state = apply(
      send([]),
      chunk({ event: 'RunStarted', run_id: 'run-1' }),
      chunk({ event: 'RunContent', content: 'Olá' }),
      chunk({ event: 'RunContent', content: ' mundo' }),
      chunk({ event: 'RunCompleted' })
    )
    expect(last(state)).toMatchObject({ content: 'Olá mundo', runId: 'run-1', status: 'done' })
    expect(isStreaming(state)).toBe(false)
  })

  it('sem deltas, usa o texto do RunCompleted', () => {
    const state = apply(send([]), chunk({ event: 'RunCompleted', content: 'tudo de uma vez' }))
    expect(last(state).content).toBe('tudo de uma vez')
  })

  it('junta ToolCallStarted e ToolCallCompleted da mesma chamada num item só', () => {
    const state = apply(
      send([]),
      chunk({
        event: 'ToolCallStarted',
        tool: { tool_call_id: 't1', tool_name: 'buscar_regras_comer_fora', tool_args: { q: 'x' } }
      }),
      chunk({ event: 'ToolCallCompleted', tool: { tool_call_id: 't1', result: 'RESULTADO' } })
    )
    expect(last(state).tools).toEqual([
      {
        id: 't1',
        name: 'buscar_regras_comer_fora', // o Completed sem nome não apaga o do Started
        args: { q: 'x' },
        result: 'RESULTADO',
        done: true,
        failed: false
      }
    ])
  })

  it('tool ainda sem Completed fica como em andamento', () => {
    const state = apply(
      send([]),
      chunk({ event: 'ToolCallStarted', tool: { tool_call_id: 't1', tool_name: 'simular' } })
    )
    expect(last(state).tools[0]).toMatchObject({ done: false })
  })

  it('duas tools diferentes ficam separadas', () => {
    const state = apply(
      send([]),
      chunk({ event: 'ToolCallCompleted', tool: { tool_call_id: 't1', tool_name: 'a', result: '1' } }),
      chunk({ event: 'ToolCallCompleted', tool: { tool_call_id: 't2', tool_name: 'b', result: '2' } })
    )
    expect(last(state).tools.map((t) => t.name)).toEqual(['a', 'b'])
  })

  it('RunError vira erro classificado, mantendo o texto parcial', () => {
    const state = apply(
      send([]),
      chunk({ event: 'RunContent', content: 'parcial' }),
      chunk({ event: 'RunError', error: { kind: 'overloaded' } })
    )
    expect(last(state)).toMatchObject({ status: 'error', content: 'parcial', error: { kind: 'overloaded' } })
  })

  it('stream que acaba sem RunCompleted vira "interrupted"', () => {
    const state = apply(send([]), chunk({ event: 'RunContent', content: 'meio' }), { type: 'end' })
    expect(last(state)).toMatchObject({ status: 'error', error: { kind: 'interrupted' } })
  })

  it('"end" depois de um RunCompleted não vira erro', () => {
    const state = apply(send([]), chunk({ event: 'RunCompleted', content: 'x' }), { type: 'end' })
    expect(last(state).status).toBe('done')
  })

  it('erro de HTTP (429, 503...) marca a resposta com o erro e o retryAfter', () => {
    const state = apply(send([]), { type: 'fail', error: { kind: 'rate_limited', retryAfter: 42 } })
    expect(last(state)).toMatchObject({ status: 'error', error: { kind: 'rate_limited', retryAfter: 42 } })
  })

  it('evento atrasado depois do erro é ignorado', () => {
    const state = apply(
      send([]),
      { type: 'fail', error: { kind: 'network' } },
      chunk({ event: 'RunContent', content: 'tarde demais' })
    )
    expect(last(state).content).toBe('')
  })

  it('discard-failed tira a pergunta e a resposta com erro (base do Reenviar)', () => {
    const failed = apply(send(send([], 'primeira'), 'segunda'), { type: 'fail', error: { kind: 'other' } })
    const state = apply(failed, { type: 'discard-failed' })
    expect(state).toHaveLength(2)
    expect(state[0]).toMatchObject({ content: 'primeira' })
  })

  it('discard-failed não mexe numa resposta que deu certo', () => {
    const ok = apply(send([]), chunk({ event: 'RunCompleted', content: 'x' }))
    expect(apply(ok, { type: 'discard-failed' })).toEqual(ok)
  })

  it('vote marca só a mensagem pedida e pode ser desfeito', () => {
    const base = apply(send([]), chunk({ event: 'RunCompleted', content: 'x' }))
    const id = last(base).id
    expect(last(apply(base, { type: 'vote', messageId: id, vote: 'up' })).vote).toBe('up')
    const undone = apply(base, { type: 'vote', messageId: id, vote: 'up' }, { type: 'vote', messageId: id, vote: undefined })
    expect(last(undone).vote).toBeUndefined()
  })

  it('reset zera a conversa', () => {
    expect(apply(send([]), { type: 'reset' })).toEqual([])
  })
})

describe('runningTool (indicador "consultando regras…")', () => {
  const started = chunk({
    event: 'ToolCallStarted',
    tool: { tool_call_id: 't1', tool_name: 'buscar_regras_comer_fora' }
  })

  it('aparece enquanto o run está em streaming e a tool não terminou', () => {
    expect(runningTool(last(apply(send([]), started)))?.name).toBe('buscar_regras_comer_fora')
  })

  it('some quando a tool completa', () => {
    const done = apply(send([]), started, chunk({ event: 'ToolCallCompleted', tool: { tool_call_id: 't1' } }))
    expect(runningTool(last(done))).toBeUndefined()
  })

  // Regressão: RunError/cancelamento antes do ToolCallCompleted deixava o
  // indicador preso na tela, ao lado do erro.
  it.each([
    ['RunError', chunk({ event: 'RunError', error: { kind: 'overloaded' } })],
    ['RunCancelled', chunk({ event: 'RunCancelled' })],
    ['erro de HTTP', { type: 'fail', error: { kind: 'network' } } as ChatAction],
    ['stream cortado', { type: 'end' } as ChatAction]
  ])('NÃO aparece depois de %s, mesmo com a tool sem Completed', (_name, action) => {
    const state = apply(send([]), started, action)
    expect(last(state).tools[0].done).toBe(false) // a tool de fato ficou pendente
    expect(runningTool(last(state))).toBeUndefined()
  })
})
