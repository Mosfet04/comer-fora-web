import { describe, expect, it } from 'vitest'

import { checkChatLimits, utcDayKey, type ChatLimits, type WindowLimiter } from '@/lib/limits'
import { MemoryDailyCounter, MemoryFeedbackStore, MemoryWindowLimiter } from '@/lib/limits-memory'

const NOW = Date.UTC(2026, 11, 21, 15, 0, 0) // 21/12/2026 15:00 UTC

// Limitador falso: devolve o que o teste mandar e registra as chamadas.
function fakeLimiter(success: boolean, resetInMs = 30_000) {
  const calls: string[] = []
  const limiter: WindowLimiter = {
    async limit(key) {
      calls.push(key)
      return { success, reset: NOW + resetInMs }
    }
  }
  return { limiter, calls }
}

function fakeCounter(startAt = 0) {
  let total = startAt
  const days: string[] = []
  return {
    counter: {
      async increment(day: string) {
        days.push(day)
        return ++total
      }
    },
    days,
    get total() {
      return total
    }
  }
}

const build = (opts: {
  minute?: boolean
  day?: boolean
  counterStart?: number
  cap?: number
}) => {
  const minute = fakeLimiter(opts.minute ?? true, 20_000)
  const day = fakeLimiter(opts.day ?? true, 3 * 3_600_000)
  const global = fakeCounter(opts.counterStart)
  const limits: ChatLimits = {
    perMinute: minute.limiter,
    perDay: day.limiter,
    globalDaily: global.counter,
    cap: opts.cap ?? 500
  }
  return { limits, minute, day, global }
}

describe('checkChatLimits', () => {
  it('libera quando nenhum limite estourou e conta no teto global', async () => {
    const { limits, global } = build({})
    expect(await checkChatLimits('ip1', limits, NOW)).toEqual({ ok: true })
    expect(global.total).toBe(1)
    expect(global.days).toEqual(['2026-12-21'])
  })

  it('bloqueia pelo limite por minuto e informa quando tentar de novo', async () => {
    const { limits } = build({ minute: false })
    expect(await checkChatLimits('ip1', limits, NOW)).toEqual({
      ok: false,
      reason: 'minute',
      retryAfterSec: 20
    })
  })

  it('bloqueia pelo limite diário por IP', async () => {
    const { limits } = build({ day: false })
    expect(await checkChatLimits('ip1', limits, NOW)).toEqual({
      ok: false,
      reason: 'day',
      retryAfterSec: 3 * 3600
    })
  })

  it('bloqueia no teto global e manda esperar até meia-noite UTC', async () => {
    const { limits } = build({ counterStart: 499, cap: 500 })
    expect(await checkChatLimits('ip1', limits, NOW)).toEqual({ ok: true }) // 500º pedido ainda passa
    expect(await checkChatLimits('ip1', limits, NOW)).toEqual({
      ok: false,
      reason: 'global',
      retryAfterSec: 9 * 3600 // 15:00 -> 24:00 UTC
    })
  })

  it('IP já bloqueado NÃO gasta o teto global', async () => {
    const minuteBlocked = build({ minute: false })
    const dayBlocked = build({ day: false })
    await checkChatLimits('ip1', minuteBlocked.limits, NOW)
    await checkChatLimits('ip1', dayBlocked.limits, NOW)
    expect(minuteBlocked.global.total).toBe(0)
    expect(dayBlocked.global.total).toBe(0)
  })

  it('o limite por minuto vem antes do diário', async () => {
    const { limits, day } = build({ minute: false, day: false })
    const result = await checkChatLimits('ip1', limits, NOW)
    expect(result).toMatchObject({ reason: 'minute' })
    expect(day.calls).toHaveLength(0)
  })

  it('retryAfter nunca é menor que 1 segundo', async () => {
    const limits: ChatLimits = {
      ...build({}).limits,
      perMinute: { limit: async () => ({ success: false, reset: NOW - 5_000 }) }
    }
    expect(await checkChatLimits('ip1', limits, NOW)).toMatchObject({ retryAfterSec: 1 })
  })
})

describe('utcDayKey', () => {
  it('usa o dia UTC, não o local', () => {
    expect(utcDayKey(Date.UTC(2026, 11, 21, 23, 59, 59))).toBe('2026-12-21')
    expect(utcDayKey(Date.UTC(2026, 11, 22, 0, 0, 0))).toBe('2026-12-22')
  })
})

describe('fallback em memória', () => {
  it('janela deslizante: 10 passam, o 11º não, e libera depois da janela', async () => {
    let now = NOW
    const limiter = new MemoryWindowLimiter(10, 60_000, () => now)
    for (let i = 0; i < 10; i++) expect((await limiter.limit('a')).success).toBe(true)
    const blocked = await limiter.limit('a')
    expect(blocked.success).toBe(false)
    expect(blocked.reset).toBe(NOW + 60_000)

    now += 60_001
    expect((await limiter.limit('a')).success).toBe(true)
  })

  it('chaves diferentes não se afetam', async () => {
    const limiter = new MemoryWindowLimiter(1, 60_000, () => NOW)
    expect((await limiter.limit('a')).success).toBe(true)
    expect((await limiter.limit('b')).success).toBe(true)
    expect((await limiter.limit('a')).success).toBe(false)
  })

  it('contador diário reinicia no dia seguinte', async () => {
    const counter = new MemoryDailyCounter()
    expect(await counter.increment('2026-12-21')).toBe(1)
    expect(await counter.increment('2026-12-21')).toBe(2)
    expect(await counter.increment('2026-12-22')).toBe(1)
  })

  it('feedback conta um voto por run e separa útil de não útil', async () => {
    const store = new MemoryFeedbackStore()
    expect(await store.record('run-aaaaaaaa', true)).toEqual({ counted: true })
    expect(await store.record('run-aaaaaaaa', false)).toEqual({ counted: false }) // repetido
    expect(await store.record('run-bbbbbbbb', false)).toEqual({ counted: true })
    expect(store.totals).toEqual({ util: 1, nao_util: 1 })
  })
})
