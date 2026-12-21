import type { ChatError, ChatErrorKind } from '@/lib/chat-state'

// Texto amigável por tipo de erro. Nunca vem do backend: stack e mensagem crua
// do provedor ficam no servidor.
const MESSAGES: Record<ChatErrorKind, (error: ChatError) => string> = {
  overloaded: () => 'O modelo está sobrecarregado agora. Tente de novo em alguns segundos.',
  timeout: () => 'A resposta demorou mais do que o esperado. Tente de novo.',
  quota: () => 'O protótipo atingiu o limite de uso do modelo por hoje. Volte amanhã.',
  rate_limited: ({ retryAfter }) =>
    `Muitas mensagens em pouco tempo. Aguarde ${retryAfter ?? 60}s e tente de novo.`,
  daily_limit: () => 'Você atingiu o limite de mensagens de hoje. Volte amanhã.',
  global_limit: () => 'O protótipo atingiu o limite diário de mensagens. Volte amanhã.',
  invalid: () => 'Não consegui enviar essa mensagem. Use até 1000 caracteres e tente de novo.',
  network: () => 'Sem conexão com o servidor. Confira sua internet e tente de novo.',
  interrupted: () => 'A resposta foi interrompida. Tente de novo.',
  other: () => 'O copiloto está indisponível agora. Tente de novo em instantes.'
}

// Reenviar não adianta enquanto o limite do dia vale.
const NO_RETRY: ReadonlySet<ChatErrorKind> = new Set(['daily_limit', 'global_limit', 'quota'])

export function ErrorNotice({ error, onRetry }: { error: ChatError; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"
    >
      <span className="flex-1">{MESSAGES[error.kind](error)}</span>
      {!NO_RETRY.has(error.kind) && (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md bg-brand px-3 py-1 text-xs font-semibold text-white hover:bg-brand-dark focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          Reenviar
        </button>
      )}
    </div>
  )
}
