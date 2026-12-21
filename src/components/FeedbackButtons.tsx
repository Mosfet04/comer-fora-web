import type { Vote } from '@/lib/chat-state'
import { cn } from '@/lib/utils'

// 👍/👎 por resposta: proxy da métrica "resolveu sem suporte". Só o run_id e o
// voto vão para o servidor.
export function FeedbackButtons({
  vote,
  onVote
}: {
  vote?: Vote
  onVote: (value: Vote) => void
}) {
  const button = (value: Vote, emoji: string, label: string) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={vote === value}
      disabled={vote !== undefined}
      onClick={() => onVote(value)}
      className={cn(
        'rounded-md border px-2 py-1 text-sm transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
        vote === value
          ? 'border-brand bg-red-50'
          : 'border-neutral-200 bg-white hover:bg-neutral-100 disabled:opacity-40'
      )}
    >
      <span aria-hidden="true">{emoji}</span>
    </button>
  )

  return (
    <div className="mt-3 flex items-center gap-2 text-xs text-neutral-500">
      <span>{vote ? 'Obrigado pelo retorno!' : 'Isso resolveu sua dúvida?'}</span>
      {button('up', '👍', 'Resolveu a minha dúvida')}
      {button('down', '👎', 'Não resolveu a minha dúvida')}
    </div>
  )
}
