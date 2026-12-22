import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { AgentMessage } from '@/components/AgentMessage'
import {
  SLOW_START_MS,
  chatReducer,
  type AgentMessage as AgentMessageData,
  type ChatAction,
  type Message
} from '@/lib/chat-state'

const NOTICE = 'Iniciando o servidor. A primeira resposta pode levar até 1 minuto.'

const play = (...actions: ChatAction[]) => actions.reduce(chatReducer, [] as Message[])
const html = (messages: Message[]) =>
  renderToStaticMarkup(
    createElement(AgentMessage, {
      message: messages.at(-1) as AgentMessageData,
      onRetry: () => {},
      onVote: () => {}
    })
  )

const send: ChatAction = { type: 'send', question: 'oi', userMessageId: 'u1', agentMessageId: 'a1' }
const slow: ChatAction = { type: 'slow', messageId: 'a1' }
const text: ChatAction = { type: 'chunk', chunk: { event: 'RunContent', content: 'Olá' } }

describe('aviso de partida a frio', () => {
  it('o prazo é de 8 s', () => expect(SLOW_START_MS).toBe(8_000))

  it('não aparece antes do prazo', () => expect(html(play(send))).not.toContain(NOTICE))

  it('aparece depois do prazo sem texto', () => expect(html(play(send, slow))).toContain(NOTICE))

  it('some quando o texto chega', () => expect(html(play(send, slow, text))).not.toContain(NOTICE))

  it('não aparece se o texto chegou antes', () => expect(html(play(send, text, slow))).not.toContain(NOTICE))

  it('não aparece junto do erro', () =>
    expect(html(play(send, slow, { type: 'fail', error: { kind: 'timeout' } }))).not.toContain(NOTICE))

  it('o prazo de uma pergunta não marca a seguinte', () =>
    expect(html(play(send, { type: 'slow', messageId: 'outra' }))).not.toContain(NOTICE))
})
