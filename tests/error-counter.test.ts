import { describe, expect, it, vi } from 'vitest'

import { MemoryErrorCounter, RedisErrorCounter, errorCounterKey } from '@/lib/error-counter'
import { RUN_ERROR_KINDS, type RunErrorKind } from '@/lib/run-error'

describe('errorCounterKey', () => {
  it.each(RUN_ERROR_KINDS)('formato errors:<yyyy-mm-dd>:<codigo> (%s)', (code) => {
    expect(errorCounterKey('2026-12-21', code)).toBe(`errors:2026-12-21:${code}`)
  })

  it('o código só pode vir da lista fechada: um valor de fora vira "other"', () => {
    expect(errorCounterKey('2026-12-21', 'sk-live-SEGREDO' as RunErrorKind)).toBe('errors:2026-12-21:other')
    expect(errorCounterKey('2026-12-21', '*' as RunErrorKind)).toBe('errors:2026-12-21:other')
  })

  it('a lista fechada é exatamente a pedida', () => {
    expect([...RUN_ERROR_KINDS].sort()).toEqual(['other', 'overloaded', 'quota', 'timeout'])
  })
})

describe('RedisErrorCounter', () => {
  it('um INCR na chave do dia e do código, sem TTL (o histórico alimenta o slide)', async () => {
    const redis = { incr: vi.fn(async () => 1) }
    await new RedisErrorCounter(redis).record('2026-12-21', 'overloaded')
    expect(redis.incr).toHaveBeenCalledOnce()
    expect(redis.incr).toHaveBeenCalledWith('errors:2026-12-21:overloaded')
    expect(Object.keys(redis)).toEqual(['incr']) // nada de expire
  })

  it('propaga a falha do Redis para quem chama decidir (recordRunError captura)', async () => {
    const redis = { incr: vi.fn(async () => Promise.reject(new Error('boom'))) }
    await expect(new RedisErrorCounter(redis).record('2026-12-21', 'quota')).rejects.toThrow('boom')
  })
})

describe('MemoryErrorCounter', () => {
  it('conta por dia e por código', async () => {
    const counter = new MemoryErrorCounter()
    await counter.record('2026-12-21', 'quota')
    await counter.record('2026-12-21', 'quota')
    await counter.record('2026-12-21', 'timeout')
    await counter.record('2026-12-22', 'quota')
    expect(counter.snapshot()).toEqual({
      'errors:2026-12-21:quota': 2,
      'errors:2026-12-21:timeout': 1,
      'errors:2026-12-22:quota': 1
    })
  })
})
