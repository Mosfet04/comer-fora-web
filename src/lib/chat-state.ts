// Estado da conversa como reducer puro (testável, sem React). O tratamento de
// eventos vem de src/hooks/useAIStreamHandler.tsx do playgroundOrquestrador
// (MIT, Copyright (c) 2025 Agno): o merge de tool calls (`processToolCall`) e
// os ramos RunStarted / ToolCall* / RunContent / RunCompleted / RunError. Saíram
// o zustand, o nuqs, as sessões, o raciocínio e o modo team.

/** O que o /api/chat entrega no stream (já filtrado pelo BFF). */
export interface RunChunk {
  event: string
  run_id?: string
  session_id?: string
  content?: string
  tool?: {
    tool_call_id?: string
    tool_name?: string
    tool_args?: unknown
    tool_call_error?: boolean
    result?: unknown
    created_at?: number
  }
  error?: { kind: 'overloaded' | 'quota' | 'timeout' | 'other' }
}

export type ChatErrorKind =
  | 'overloaded' // 429/502/503/529 do provedor ou do orquestrador: "sobrecarregado" + Reenviar
  | 'timeout'
  | 'quota' // cota diária do provedor de LLM esgotada: não adianta tentar de novo
  | 'rate_limited' // 10/min por IP
  | 'daily_limit' // 40/dia por IP
  | 'global_limit' // teto global do dia
  | 'invalid'
  | 'network'
  | 'interrupted' // o stream acabou sem RunCompleted
  | 'other' // o resto (HTTP 500 do orquestrador, rede, chave...): "indisponível". Mesmo código do contador

export interface ChatError {
  kind: ChatErrorKind
  retryAfter?: number
}

export interface ToolCall {
  id: string
  name: string
  args?: unknown
  result?: unknown
  done: boolean
  failed: boolean
}

export type Vote = 'up' | 'down'

export interface UserMessage {
  id: string
  role: 'user'
  content: string
}

export interface AgentMessage {
  id: string
  role: 'agent'
  /** A pergunta que originou esta resposta (para o Reenviar). */
  question: string
  content: string
  runId?: string
  tools: ToolCall[]
  status: 'streaming' | 'done' | 'error'
  /** Passou de SLOW_START_MS sem texto, com o servidor parado antes: a UI avisa da partida a frio. */
  slow?: boolean
  error?: ChatError
  vote?: Vote
}

export type Message = UserMessage | AgentMessage

/** Espera sem texto a partir da qual a UI avisa que o servidor está iniciando. */
export const SLOW_START_MS = 8_000

/** Tempo sem chamadas até os containers voltarem a zero réplicas (`cooldownPeriod` do Container Apps). */
export const SERVER_IDLE_MS = 5 * 60_000

/** O servidor respondeu há pouco e segue ligado: uma demora agora não é partida a frio. */
export const isServerWarm = (lastResponseAt: number | null, now: number): boolean =>
  lastResponseAt !== null && now - lastResponseAt < SERVER_IDLE_MS

export type ChatAction =
  | { type: 'send'; question: string; userMessageId: string; agentMessageId: string }
  | { type: 'chunk'; chunk: RunChunk }
  | { type: 'fail'; error: ChatError }
  | { type: 'slow'; messageId: string }
  | { type: 'end' }
  | { type: 'discard-failed' }
  | { type: 'vote'; messageId: string; vote: Vote | undefined }
  | { type: 'reset' }

// Une os eventos Started/Completed da mesma tool call (mesmo id) num só item.
function upsertTool(tools: ToolCall[], chunk: RunChunk): ToolCall[] {
  const tool = chunk.tool
  if (!tool?.tool_name && !tool?.tool_call_id) return tools
  const name = tool.tool_name ?? ''
  const id = tool.tool_call_id || `${name}-${tool.created_at ?? tools.length}`
  const completed = chunk.event === 'ToolCallCompleted'
  const next: ToolCall = {
    id,
    name,
    args: tool.tool_args,
    result: tool.result,
    done: completed,
    failed: tool.tool_call_error === true
  }
  const index = tools.findIndex((t) => t.id === id)
  if (index === -1) return [...tools, next]
  const merged = {
    ...tools[index],
    ...next,
    // O Completed pode vir sem nome/args: não apaga o que o Started trouxe.
    name: next.name || tools[index].name,
    args: next.args ?? tools[index].args
  }
  return tools.map((t, i) => (i === index ? merged : t))
}

const updateLastAgent = (
  messages: Message[],
  update: (message: AgentMessage) => AgentMessage
): Message[] => {
  const last = messages.at(-1)
  if (!last || last.role !== 'agent') return messages
  return [...messages.slice(0, -1), update(last)]
}

export function chatReducer(state: Message[], action: ChatAction): Message[] {
  switch (action.type) {
    case 'send':
      return [
        ...state,
        { id: action.userMessageId, role: 'user', content: action.question },
        {
          id: action.agentMessageId,
          role: 'agent',
          question: action.question,
          content: '',
          tools: [],
          status: 'streaming'
        }
      ]

    case 'chunk': {
      const { chunk } = action
      return updateLastAgent(state, (message) => {
        // Evento atrasado de um run que já acabou ou falhou: ignora.
        if (message.status !== 'streaming') return message
        const withRun = chunk.run_id && !message.runId ? { ...message, runId: chunk.run_id } : message
        switch (chunk.event) {
          case 'RunContent':
            return { ...withRun, content: withRun.content + (chunk.content ?? '') }
          case 'ToolCallStarted':
          case 'ToolCallCompleted':
            return { ...withRun, tools: upsertTool(withRun.tools, chunk) }
          case 'RunCompleted':
            return {
              ...withRun,
              // Sem deltas, o texto final vem no RunCompleted.
              content: withRun.content || chunk.content || '',
              status: 'done'
            }
          case 'RunError':
            return { ...withRun, status: 'error', error: { kind: chunk.error?.kind ?? 'other' } }
          case 'RunCancelled':
            return { ...withRun, status: 'error', error: { kind: 'interrupted' } }
          default:
            return withRun // RunStarted: só o run_id acima
        }
      })
    }

    case 'fail':
      return updateLastAgent(state, (message) =>
        message.status === 'streaming' ? { ...message, status: 'error', error: action.error } : message
      )

    case 'slow':
      return updateLastAgent(state, (message) =>
        message.id === action.messageId && message.status === 'streaming' && !message.content
          ? { ...message, slow: true }
          : message
      )

    case 'end':
      // O stream fechou sem RunCompleted nem RunError: foi interrompido.
      return updateLastAgent(state, (message) =>
        message.status === 'streaming'
          ? { ...message, status: 'error', error: { kind: 'interrupted' } }
          : message
      )

    case 'discard-failed': {
      const last = state.at(-1)
      if (last?.role !== 'agent' || last.status !== 'error') return state
      return state.slice(0, -2) // a resposta com erro e a pergunta dela
    }

    case 'vote':
      return state.map((m) =>
        m.id === action.messageId && m.role === 'agent' ? { ...m, vote: action.vote } : m
      )

    case 'reset':
      return []
  }
}

/**
 * Tool em andamento, para o indicador "consultando regras…". Só vale enquanto o
 * run está em streaming: um RunError/RunCancelled pode chegar antes do
 * ToolCallCompleted, e o indicador não pode ficar preso ao lado do erro.
 */
export const runningTool = (message: AgentMessage): ToolCall | undefined =>
  message.status === 'streaming' ? message.tools.find((tool) => !tool.done) : undefined

export const isStreaming = (messages: Message[]) => {
  const last = messages.at(-1)
  return last?.role === 'agent' && last.status === 'streaming'
}
