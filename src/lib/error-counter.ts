// Contadores do dia (UTC) que dão a taxa de erro:
//  - `errors:<yyyy-mm-dd>:<codigo>`: runs que falharam, por código (o numerador);
//  - `runs:<yyyy-mm-dd>`: pedidos que chegaram a chamar o orquestrador (o denominador).
// Taxa do dia = soma de `errors:<dia>:*` / `runs:<dia>`.
//
// Os dois contam a mesma população (quem passou da validação, dos limites por IP e do teto global) e
// nenhum tem TTL de propósito: são no máximo 5 chaves por dia, e um TTL apagaria o histórico que o
// slide vai usar. `cf:cap:<dia>`, o contador do teto global, expira em 48 h: não serve de denominador.
//
// `record` devolve o total já com este incremento: o log mostra o número e prova que o INCR chegou.

import { RUN_ERROR_KINDS, type RunErrorKind } from './run-error'

export interface ErrorCounter {
  record(dayKey: string, code: RunErrorKind): Promise<number>
}

export interface RunsCounter {
  record(dayKey: string): Promise<number>
}

/** O código sempre sai da lista fechada: um valor de fora (nunca deveria) cai em `other`. */
export const errorCounterKey = (dayKey: string, code: RunErrorKind) =>
  `errors:${dayKey}:${RUN_ERROR_KINDS.includes(code) ? code : 'other'}`

export const runsCounterKey = (dayKey: string) => `runs:${dayKey}`

/** Dev e rede de segurança: cada instância conta só o que viu. */
class MemoryCounts {
  private readonly counts = new Map<string, number>()

  bump(key: string) {
    const total = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, total)
    return total
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counts)
  }
}

export class MemoryErrorCounter implements ErrorCounter {
  private readonly counts = new MemoryCounts()

  async record(dayKey: string, code: RunErrorKind) {
    return this.counts.bump(errorCounterKey(dayKey, code))
  }

  snapshot() {
    return this.counts.snapshot()
  }
}

export class MemoryRunsCounter implements RunsCounter {
  private readonly counts = new MemoryCounts()

  async record(dayKey: string) {
    return this.counts.bump(runsCounterKey(dayKey))
  }

  snapshot() {
    return this.counts.snapshot()
  }
}

/** O pedaço do cliente Redis que os contadores usam (o `Redis` do Upstash cumpre). */
export interface IncrClient {
  incr(key: string): Promise<number>
}

export class RedisErrorCounter implements ErrorCounter {
  constructor(private readonly redis: IncrClient) {}

  record(dayKey: string, code: RunErrorKind) {
    return this.redis.incr(errorCounterKey(dayKey, code))
  }
}

export class RedisRunsCounter implements RunsCounter {
  constructor(private readonly redis: IncrClient) {}

  record(dayKey: string) {
    return this.redis.incr(runsCounterKey(dayKey))
  }
}
