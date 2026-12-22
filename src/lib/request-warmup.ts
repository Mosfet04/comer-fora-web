let requested = false

/** Pede o aquecimento uma vez por carga da página. Falha é ignorada: o chat não depende disto. */
export function requestWarmup(): void {
  if (requested) return // o modo estrito do React roda o efeito duas vezes em dev
  requested = true
  void fetch('/api/warmup', { method: 'POST' }).catch(() => {})
}
