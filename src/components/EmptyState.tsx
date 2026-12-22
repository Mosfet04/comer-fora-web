export const SUGGESTIONS = [
  'Qual o percentual máximo de Giftback?',
  'O que mudou na política de Giftback?',
  'Com ticket de R$ 80, 300 reservas/mês, Giftback de 10% e 20% de retorno, quanto sobra?',
  'Como faço para ativar o Comer Fora no meu restaurante?'
] as const

export function EmptyState({ onPick }: { onPick: (question: string) => void }) {
  return (
    <section className="flex flex-col gap-5 py-6">
      <p className="text-base text-neutral-700">
        Para restaurantes com salão que hoje usam o iFood só para delivery e querem entender o Comer Fora.
      </p>
      <div>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">
          Pergunte, por exemplo
        </h2>
        <ul className="flex flex-col gap-2">
          {SUGGESTIONS.map((question) => (
            <li key={question}>
              <button
                type="button"
                onClick={() => onPick(question)}
                className="w-full rounded-xl border border-neutral-200 bg-white px-4 py-3 text-left text-sm text-neutral-800 shadow-sm transition hover:border-brand hover:bg-red-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              >
                {question}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
