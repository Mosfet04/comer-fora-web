import { cn } from '@/lib/utils'
import { normalizeVersion, type SourcesResult } from '@/lib/sources'

// Fontes da resposta (do resultado da tool, não do texto). Revogada fica em
// cinza com o rótulo; cobertura baixa mostra "Fora da base".
export function SourceChips({ sources, outOfBase }: SourcesResult) {
  if (sources.length === 0 && !outOfBase) return null
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5" aria-label="Fontes da resposta">
      {outOfBase && (
        <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
          Fora da base
        </span>
      )}
      {sources.map((source) => (
        <span
          key={`${source.docId}@${source.version}`}
          title={source.revoked ? 'Esta versão foi revogada' : undefined}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs',
            source.revoked
              ? 'border-neutral-200 bg-neutral-100 text-neutral-500'
              : 'border-neutral-300 bg-white text-neutral-700'
          )}
        >
          <span className={cn('font-mono', source.revoked && 'line-through')}>
            {source.docId} · v{normalizeVersion(source.version)}
          </span>
          {source.revoked && <span className="font-medium not-italic">revogada</span>}
        </span>
      ))}
    </div>
  )
}
