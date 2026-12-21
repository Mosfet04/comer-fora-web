import type { DailyCounter, WindowLimiter } from './limits'

// Implementações em memória das mesmas interfaces do Upstash. Servem para dev
// (sem Upstash configurado) e de rede de segurança se o Redis falhar. No Vercel
// cada instância tem a sua memória: não é um limite confiável em produção.

/** Janela deslizante por chave (log de timestamps; ok para 10/min e 40/dia). */
export class MemoryWindowLimiter implements WindowLimiter {
  private readonly hits = new Map<string, number[]>()

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now
  ) {}

  async limit(key: string) {
    const now = this.now()
    const since = now - this.windowMs
    const recent = (this.hits.get(key) ?? []).filter((t) => t > since)

    if (recent.length >= this.max) {
      this.hits.set(key, recent)
      return { success: false, reset: recent[0] + this.windowMs }
    }
    recent.push(now)
    this.hits.set(key, recent)
    this.sweep(since)
    return { success: true, reset: recent[0] + this.windowMs }
  }

  // Evita crescer sem fim com IPs que nunca voltam.
  private sweep(since: number) {
    if (this.hits.size < 5_000) return
    for (const [key, times] of this.hits) {
      if (times.every((t) => t <= since)) this.hits.delete(key)
    }
  }
}

export class MemoryDailyCounter implements DailyCounter {
  private readonly counts = new Map<string, number>()

  async increment(dayKey: string) {
    // Só o dia corrente interessa: descarta os anteriores.
    for (const key of this.counts.keys()) if (key !== dayKey) this.counts.delete(key)
    const total = (this.counts.get(dayKey) ?? 0) + 1
    this.counts.set(dayKey, total)
    return total
  }
}

export interface FeedbackStore {
  /** Conta o voto uma única vez por run; `counted: false` se o run já votou. */
  record(runId: string, util: boolean): Promise<{ counted: boolean }>
}

export class MemoryFeedbackStore implements FeedbackStore {
  readonly totals = { util: 0, nao_util: 0 }
  private readonly voted = new Set<string>()

  async record(runId: string, util: boolean) {
    if (this.voted.has(runId)) return { counted: false }
    this.voted.add(runId)
    this.totals[util ? 'util' : 'nao_util'] += 1
    return { counted: true }
  }
}
