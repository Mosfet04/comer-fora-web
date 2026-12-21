// Contador de runs que falharam, por dia (UTC) e por código: a métrica de confiabilidade.
// Chave literal `errors:<yyyy-mm-dd>:<codigo>`. Sem TTL de propósito: são no máximo 4 chaves por dia
// e um TTL apagaria o histórico que o slide vai usar.
//
// O denominador (quantos pedidos entraram no dia) já existe: `cf:cap:<yyyy-mm-dd>`, o contador do
// teto global, que conta cada pedido que passou do limite por IP.

import { RUN_ERROR_KINDS, type RunErrorKind } from './run-error'

export interface ErrorCounter {
  record(dayKey: string, code: RunErrorKind): Promise<void>
}

/** O código sempre sai da lista fechada: um valor de fora (nunca deveria) cai em `other`. */
export const errorCounterKey = (dayKey: string, code: RunErrorKind) =>
  `errors:${dayKey}:${RUN_ERROR_KINDS.includes(code) ? code : 'other'}`

/** Dev e rede de segurança: cada instância conta só o que viu. */
export class MemoryErrorCounter implements ErrorCounter {
  private readonly counts = new Map<string, number>()

  async record(dayKey: string, code: RunErrorKind) {
    const key = errorCounterKey(dayKey, code)
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1)
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counts)
  }
}

/** O pedaço do cliente Redis que o contador usa (o `Redis` do Upstash cumpre). */
export interface IncrClient {
  incr(key: string): Promise<number>
}

export class RedisErrorCounter implements ErrorCounter {
  constructor(private readonly redis: IncrClient) {}

  async record(dayKey: string, code: RunErrorKind) {
    await this.redis.incr(errorCounterKey(dayKey, code))
  }
}
