'use client'

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'

import { requestWarmup } from '@/lib/request-warmup'
import { MAX_MESSAGE_LENGTH } from '@/lib/schemas'
import { useCopilotChat } from '@/lib/useCopilotChat'

import { AgentMessage } from './AgentMessage'
import { EmptyState } from './EmptyState'

function Header({ onReset }: { onReset?: () => void }) {
  return (
    <header className="border-b border-neutral-200 bg-white">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h1 className="text-base font-semibold leading-tight">
          Copiloto do Parceiro <span className="text-neutral-400">·</span>{' '}
          <span className="text-brand">iFood Comer Fora</span>
        </h1>
        {onReset && (
          <button
            type="button"
            onClick={onReset}
            className="shrink-0 rounded-md border border-neutral-200 px-2.5 py-1 text-xs text-neutral-600 hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            Nova conversa
          </button>
        )}
      </div>
      <p className="bg-amber-50 px-4 py-1.5 text-xs text-amber-900">
        Protótipo de case. Dados e regras fictícios.
      </p>
    </header>
  )
}

function Composer({ onSend, disabled }: { onSend: (text: string) => void; disabled: boolean }) {
  const [text, setText] = useState('')

  const submit = () => {
    if (disabled || !text.trim()) return
    onSend(text)
    setText('')
  }

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        submit()
      }}
      className="border-t border-neutral-200 bg-white px-4 py-3"
    >
      <div className="flex items-end gap-2">
        <label htmlFor="mensagem" className="sr-only">
          Sua pergunta
        </label>
        <textarea
          id="mensagem"
          value={text}
          rows={2}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder="Pergunte sobre o Comer Fora…"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
            // Enter envia; Shift+Enter quebra a linha. Ignora a composição de IME.
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
          className="max-h-40 min-h-[3rem] flex-1 resize-none rounded-xl border border-neutral-300 px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
        />
        <button
          type="submit"
          disabled={disabled || !text.trim()}
          className="h-10 shrink-0 rounded-xl bg-brand px-4 text-sm font-semibold text-white transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          Enviar
        </button>
      </div>
      <div className="mt-1.5 flex justify-between gap-3 text-[11px] text-neutral-500">
        <span>
          Respostas geradas por IA a partir de regras fictícias. Não envie dados pessoais. As
          conversas podem ser gravadas para avaliar o protótipo.
        </span>
        {text.length >= MAX_MESSAGE_LENGTH * 0.8 && (
          <span>
            {text.length}/{MAX_MESSAGE_LENGTH}
          </span>
        )}
      </div>
    </form>
  )
}

export function Chat() {
  const { messages, streaming, send, retry, vote, reset } = useCopilotChat()
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => requestWarmup(), [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages])

  return (
    <div className="mx-auto flex h-dvh max-w-2xl flex-col bg-neutral-50 shadow-sm">
      <Header onReset={messages.length > 0 ? reset : undefined} />

      <main
        className="flex-1 overflow-y-auto px-4 py-4"
        role="log"
        aria-live="polite"
        aria-busy={streaming}
      >
        {messages.length === 0 ? (
          <EmptyState onPick={send} />
        ) : (
          <ol className="flex flex-col gap-4">
            {messages.map((message) => (
              <li
                key={message.id}
                className={message.role === 'user' ? 'flex justify-end' : 'flex justify-start'}
              >
                {message.role === 'user' ? (
                  <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-brand px-4 py-2 text-sm text-white">
                    {message.content}
                  </p>
                ) : (
                  <AgentMessage message={message} onRetry={retry} onVote={vote} />
                )}
              </li>
            ))}
          </ol>
        )}
        <div ref={bottomRef} />
      </main>

      <Composer onSend={send} disabled={streaming} />
    </div>
  )
}
