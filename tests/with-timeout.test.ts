import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { checkWithFallback, type ChatLimits } from '@/lib/limits'
import { MemoryDailyCounter, MemoryWindowLimiter } from '@/lib/limits-memory'
import { TimeoutError, classifyBackendFailure, withTimeout } from '@/lib/with-timeout'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const never = () => new Promise<never>(() => {})

describe('withTimeout', () => {
  it('devolve o valor se terminar a tempo', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000)).resolves.toBe(42)
    expect(vi.getTimerCount()).toBe(0) // não deixa timer pendurado
  })

  it('repassa o erro do trabalho (não o disfarça de timeout)', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejeita com TimeoutError quando o trabalho nunca termina', async () => {
    const result = withTimeout(never(), 3000)
    const assertion = expect(result).rejects.toBeInstanceOf(TimeoutError)
    await vi.advanceTimersByTimeAsync(2999)
    expect(vi.getTimerCount()).toBe(1) // ainda dentro do prazo
    await vi.advanceTimersByTimeAsync(1)
    await assertion
  })
})

describe('classifyBackendFailure: só um código, nunca a mensagem', () => {
  it.each([
    ['timeout nosso', new TimeoutError(3000), 'timeout'],
    ['token errado', new Error('WRONGPASS invalid or missing auth token'), 'auth'],
    ['não autorizado', new Error('Unauthorized'), 'auth'],
    ['DNS', Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) }), 'network'],
    ['conexão recusada', Object.assign(new Error('x'), { cause: { name: 'Error', message: 'm', code: 'ECONNREFUSED' } }), 'network'],
    ['fetch failed', new TypeError('fetch failed'), 'network'],
    ['outro erro', new Error('algo diferente'), 'other'],
    ['não é Error', 'string solta', 'other'],
    ['undefined', undefined, 'other']
  ])('%s -> %s', (_name, error, code) => {
    expect(classifyBackendFailure(error)).toBe(code)
  })
})

describe('checkWithFallback', () => {
  const limits = (perMinute: number): ChatLimits => ({
    perMinute: new MemoryWindowLimiter(perMinute, 60_000),
    perDay: new MemoryWindowLimiter(1000, 86_400_000),
    globalDaily: new MemoryDailyCounter(),
    cap: 1000
  })
  const hung: ChatLimits = {
    perMinute: { limit: () => never() },
    perDay: { limit: () => never() },
    globalDaily: { increment: () => never() },
    cap: 1000
  }
  const broken: ChatLimits = {
    ...hung,
    perMinute: { limit: () => Promise.reject(new Error('WRONGPASS')) }
  }

  it('Redis saudável: usa o principal e não aciona o fallback', async () => {
    const onFallback = vi.fn()
    const result = await checkWithFallback('ip', limits(10), limits(1), { timeoutMs: 3000, onFallback })
    expect(result).toEqual({ ok: true })
    expect(onFallback).not.toHaveBeenCalled()
  })

  it('Redis PENDURADO: depois do prazo vale o fallback em memória (o pedido não fica preso)', async () => {
    const onFallback = vi.fn()
    const pending = checkWithFallback('ip', hung, limits(10), { timeoutMs: 3000, onFallback })
    await vi.advanceTimersByTimeAsync(3000)
    await expect(pending).resolves.toEqual({ ok: true })
    expect(onFallback).toHaveBeenCalledTimes(1)
    expect(onFallback.mock.calls[0][0]).toBeInstanceOf(TimeoutError)
  })

  it('Redis com erro: fallback na hora', async () => {
    const onFallback = vi.fn()
    await expect(checkWithFallback('ip', broken, limits(10), { timeoutMs: 3000, onFallback })).resolves.toEqual({ ok: true })
    expect(onFallback).toHaveBeenCalledTimes(1)
  })

  it('o fallback continua aplicando o limite (não vira "sem limite" quando o Redis cai)', async () => {
    const fallback = limits(2)
    const run = async () => {
      const pending = checkWithFallback('ip', hung, fallback, { timeoutMs: 3000, onFallback: () => {} })
      await vi.advanceTimersByTimeAsync(3000)
      return pending
    }
    expect(await run()).toEqual({ ok: true })
    expect(await run()).toEqual({ ok: true })
    expect(await run()).toMatchObject({ ok: false, reason: 'minute' })
  })
})
