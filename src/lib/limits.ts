// Regra dos limites de uso, pura e testável: quem decide é `checkChatLimits`;
// de onde vêm os contadores (Upstash ou memória) é detalhe injetado.

import { withTimeout } from './with-timeout'

export type LimitReason = 'minute' | 'day' | 'global'

export type LimitResult =
  | { ok: true }
  | { ok: false; reason: LimitReason; retryAfterSec: number }

/** Mesmo formato do `Ratelimit.limit()` do @upstash/ratelimit (reset em epoch ms). */
export interface WindowLimiter {
  limit(key: string): Promise<{ success: boolean; reset: number }>
}

export interface DailyCounter {
  /** Soma 1 ao contador do dia (UTC) e devolve o total já com este pedido. */
  increment(dayKey: string): Promise<number>
}

export interface ChatLimits {
  perMinute: WindowLimiter
  perDay: WindowLimiter
  globalDaily: DailyCounter
  cap: number
}

export const LIMITS = { perMinute: 10, perDay: 40 } as const

export const utcDayKey = (now: number) => new Date(now).toISOString().slice(0, 10)

const secondsUntil = (epochMs: number, now: number) =>
  Math.max(1, Math.ceil((epochMs - now) / 1000))

const nextUtcMidnight = (now: number) => {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
}

/**
 * Ordem importa: primeiro os limites por IP e só depois o teto global, para um
 * IP já bloqueado não gastar o teto de todo mundo.
 */
export async function checkChatLimits(
  ipKey: string,
  limits: ChatLimits,
  now: number = Date.now()
): Promise<LimitResult> {
  const minute = await limits.perMinute.limit(ipKey)
  if (!minute.success)
    return { ok: false, reason: 'minute', retryAfterSec: secondsUntil(minute.reset, now) }

  const day = await limits.perDay.limit(ipKey)
  if (!day.success)
    return { ok: false, reason: 'day', retryAfterSec: secondsUntil(day.reset, now) }

  const total = await limits.globalDaily.increment(utcDayKey(now))
  if (total > limits.cap)
    return { ok: false, reason: 'global', retryAfterSec: secondsUntil(nextUtcMidnight(now), now) }

  return { ok: true }
}

/**
 * Limites no backend principal (Redis) com rede de segurança: se ele errar OU demorar mais que
 * `timeoutMs`, vale o limite em memória daquela instância. Melhor um limite aproximado do que um
 * pedido pendurado (ou, pior, um limite que se desliga sem aviso).
 */
export async function checkWithFallback(
  ipKey: string,
  primary: ChatLimits,
  fallback: ChatLimits,
  opts: { timeoutMs: number; onFallback: (error: unknown) => void }
): Promise<LimitResult> {
  try {
    return await withTimeout(checkChatLimits(ipKey, primary), opts.timeoutMs)
  } catch (error) {
    opts.onFallback(error)
    return checkChatLimits(ipKey, fallback)
  }
}
