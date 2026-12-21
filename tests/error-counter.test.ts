import { describe, expect, it, vi } from 'vitest'

import {
  MemoryErrorCounter,
  MemoryRunsCounter,
  RedisErrorCounter,
  RedisRunsCounter,
  errorCounterKey,
  runsCounterKey
} from '@/lib/error-counter'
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

describe('runsCounterKey', () => {
  it('formato runs:<yyyy-mm-dd>', () => {
    expect(runsCounterKey('2026-12-21')).toBe('runs:2026-12-21')
  })
})

describe('RedisErrorCounter', () => {
  it('um INCR na chave do dia e do código, sem TTL (o histórico alimenta o slide), e devolve o total', async () => {
    const redis = { incr: vi.fn(async () => 7) }
    await expect(new RedisErrorCounter(redis).record('2026-12-21', 'overloaded')).resolves.toBe(7)
    expect(redis.incr).toHaveBeenCalledOnce()
    expect(redis.incr).toHaveBeenCalledWith('errors:2026-12-21:overloaded')
    expect(Object.keys(redis)).toEqual(['incr']) // nada de expire
  })

  it('propaga a falha do Redis para quem chama decidir (recordRunError captura)', async () => {
    const redis = { incr: vi.fn(async () => Promise.reject(new Error('boom'))) }
    await expect(new RedisErrorCounter(redis).record('2026-12-21', 'quota')).rejects.toThrow('boom')
  })
})

describe('RedisRunsCounter', () => {
  it('um INCR em runs:<dia>, sem TTL (o denominador não pode sumir como o cf:cap), e devolve o total', async () => {
    const redis = { incr: vi.fn(async () => 42) }
    await expect(new RedisRunsCounter(redis).record('2026-12-21')).resolves.toBe(42)
    expect(redis.incr).toHaveBeenCalledOnce()
    expect(redis.incr).toHaveBeenCalledWith('runs:2026-12-21')
    expect(Object.keys(redis)).toEqual(['incr']) // nada de expire
  })

  it('propaga a falha do Redis (recordRun captura)', async () => {
    const redis = { incr: vi.fn(async () => Promise.reject(new Error('boom'))) }
    await expect(new RedisRunsCounter(redis).record('2026-12-21')).rejects.toThrow('boom')
  })
})

describe('contadores em memória', () => {
  it('erros: por dia e por código, devolvendo o total', async () => {
    const counter = new MemoryErrorCounter()
    expect(await counter.record('2026-12-21', 'quota')).toBe(1)
    expect(await counter.record('2026-12-21', 'quota')).toBe(2)
    await counter.record('2026-12-21', 'timeout')
    await counter.record('2026-12-22', 'quota')
    expect(counter.snapshot()).toEqual({
      'errors:2026-12-21:quota': 2,
      'errors:2026-12-21:timeout': 1,
      'errors:2026-12-22:quota': 1
    })
  })

  it('pedidos: por dia', async () => {
    const counter = new MemoryRunsCounter()
    expect(await counter.record('2026-12-21')).toBe(1)
    expect(await counter.record('2026-12-21')).toBe(2)
    expect(await counter.record('2026-12-22')).toBe(1)
    expect(counter.snapshot()).toEqual({ 'runs:2026-12-21': 2, 'runs:2026-12-22': 1 })
  })
})
