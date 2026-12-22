import 'server-only'

import { createHmac } from 'node:crypto'

import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'

import {
  LIMITS,
  checkWithFallback,
  utcDayKey,
  type ChatLimits,
  type DailyCounter,
  type LimitResult,
  type WindowLimiter
} from '@/lib/limits'
import {
  MemoryErrorCounter,
  MemoryRunsCounter,
  RedisErrorCounter,
  RedisRunsCounter,
  type ErrorCounter,
  type RunsCounter
} from '@/lib/error-counter'
import {
  MemoryDailyCounter,
  MemoryFeedbackStore,
  MemoryWindowLimiter,
  type FeedbackStore
} from '@/lib/limits-memory'
import { resolveRedisConfig } from '@/lib/redis-config'
import type { RunErrorKind } from '@/lib/run-error'
import { classifyBackendFailure, withTimeout } from '@/lib/with-timeout'

import { EnvError, getServerEnv } from './env'
import { log } from './log'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const FEEDBACK_PER_MINUTE = 30

/**
 * Prazo de cada operação no Redis (os 3 passos do limite do chat somam no máximo isto, e o
 * feedback usa para cada passo). Redis saudável responde em dezenas de ms.
 */
export const REDIS_TIMEOUT_MS = 3_000

// Um único par de contadores/limitadores por processo. Em `globalThis` para
// sobreviver ao hot reload do `next dev` (senão cada reload zera o limite).
interface Services {
  backend: 'upstash' | 'memory'
  chat: ChatLimits
  /** Rede de segurança: usada se o Redis der erro no meio de um pedido. */
  chatFallback: ChatLimits
  feedbackLimiter: WindowLimiter
  feedback: FeedbackStore
  /** Runs que falharam, por dia e código (`errors:<yyyy-mm-dd>:<codigo>`). */
  errors: ErrorCounter
  /** Pedidos que chamaram o orquestrador, por dia (`runs:<yyyy-mm-dd>`): o denominador da taxa. */
  runs: RunsCounter
  warmup: WarmupLock
}

/** `true` para quem pode aquecer agora: no máximo um por minuto, somando todos os visitantes. */
interface WarmupLock {
  acquire(): Promise<boolean>
}

const globalForServices = globalThis as unknown as { __comerForaServices?: Services }

const memoryChatLimits = (cap: number): ChatLimits => ({
  perMinute: new MemoryWindowLimiter(LIMITS.perMinute, MINUTE),
  perDay: new MemoryWindowLimiter(LIMITS.perDay, DAY),
  globalDaily: new MemoryDailyCounter(),
  cap
})

// Contador do dia no Redis: INCR, e o TTL entra no primeiro incremento do dia.
class UpstashDailyCounter implements DailyCounter {
  constructor(private readonly redis: Redis) {}

  async increment(dayKey: string) {
    const key = `cf:cap:${dayKey}`
    const total = await this.redis.incr(key)
    if (total === 1) await this.redis.expire(key, 2 * 24 * 60 * 60)
    return total
  }
}

// Um voto por run (SET NX), depois INCR no contador do tipo. O que fica no
// Redis é run_id e voto; o texto da pergunta nunca chega até aqui.
class UpstashFeedbackStore implements FeedbackStore {
  constructor(private readonly redis: Redis) {}

  async record(runId: string, util: boolean) {
    const first = await this.redis.set(`cf:feedback:run:${runId}`, util ? '1' : '0', {
      nx: true,
      ex: 30 * 24 * 60 * 60
    })
    if (first !== 'OK') return { counted: false }
    await this.redis.incr(util ? 'feedback:util' : 'feedback:nao_util')
    return { counted: true }
  }
}

// SET NX com TTL: a chave existe durante o minuto seguinte a um aquecimento.
class UpstashWarmupLock implements WarmupLock {
  constructor(private readonly redis: Redis) {}

  async acquire() {
    return (await this.redis.set('cf:warmup', '1', { nx: true, ex: MINUTE / 1000 })) === 'OK'
  }
}

class MemoryWarmupLock implements WarmupLock {
  private readonly limiter = new MemoryWindowLimiter(1, MINUTE)

  async acquire() {
    return (await this.limiter.limit('warmup')).success
  }
}

function build(): Services {
  const env = getServerEnv()
  const chatFallback = memoryChatLimits(env.DAILY_GLOBAL_CAP)

  const redisConfig = resolveRedisConfig(env)
  if (redisConfig.ok) {
    log('info', 'redis_configured', { backend: 'upstash', source: redisConfig.source })
    // Uma tentativa extra e curta: quem manda no prazo é `REDIS_TIMEOUT_MS`, não o retry do cliente.
    const redis = new Redis({
      url: redisConfig.url,
      token: redisConfig.token,
      retry: { retries: 1, backoff: () => 100 }
    })
    // O `timeout` do Ratelimit libera o pedido (success: true) em silêncio quando estoura: aqui é
    // maior que REDIS_TIMEOUT_MS de propósito, para o nosso prazo falhar primeiro e cair no fallback.
    const limiter = (prefix: string, window: ReturnType<typeof Ratelimit.slidingWindow>) =>
      new Ratelimit({ redis, limiter: window, prefix, analytics: false, timeout: 30_000 })

    return {
      backend: 'upstash',
      chat: {
        perMinute: limiter('cf:rl:min', Ratelimit.slidingWindow(LIMITS.perMinute, '1 m')),
        // fixedWindow de 1 dia alinha com o dia UTC (o contador global também).
        perDay: limiter('cf:rl:day', Ratelimit.fixedWindow(LIMITS.perDay, '1 d')),
        globalDaily: new UpstashDailyCounter(redis),
        cap: env.DAILY_GLOBAL_CAP
      },
      chatFallback,
      feedbackLimiter: limiter('cf:rl:fb', Ratelimit.slidingWindow(FEEDBACK_PER_MINUTE, '1 m')),
      feedback: new UpstashFeedbackStore(redis),
      errors: new RedisErrorCounter(redis),
      runs: new RedisRunsCounter(redis),
      warmup: new UpstashWarmupLock(redis)
    }
  }

  log('warn', 'upstash_not_configured', {
    backend: 'memory',
    reason: redisConfig.reason,
    note: 'Fallback em memoria: so para dev. No Vercel cada instancia teria o seu contador.'
  })
  return {
    backend: 'memory',
    chat: chatFallback,
    chatFallback,
    feedbackLimiter: new MemoryWindowLimiter(FEEDBACK_PER_MINUTE, MINUTE),
    feedback: new MemoryFeedbackStore(),
    errors: new MemoryErrorCounter(),
    runs: new MemoryRunsCounter(),
    warmup: new MemoryWarmupLock()
  }
}

export function getServices(): Services {
  globalForServices.__comerForaServices ??= build()
  return globalForServices.__comerForaServices
}

/** Limites do chat; se o Redis falhar ou demorar, cai para a memória em vez de derrubar ou pendurar o app. */
export async function checkChat(ipKey: string): Promise<LimitResult> {
  const { chat, chatFallback } = getServices()
  return checkWithFallback(ipKey, chat, chatFallback, {
    timeoutMs: REDIS_TIMEOUT_MS,
    onFallback: (error) =>
      log('error', 'limits_backend_error', {
        reason: classifyBackendFailure(error),
        note: 'Redis indisponivel: limites em memoria nesta instancia'
      })
  })
}

/**
 * Soma 1 ao contador de erros do dia (UTC) para o código. Melhor esforço: se o Redis falhar ou
 * demorar, o erro continua no log `run_error` e aqui só sai um aviso. Nunca lança.
 */
export async function recordRunError(code: RunErrorKind, now: number = Date.now()): Promise<void> {
  try {
    const { errors, backend } = getServices()
    const total = await withTimeout(errors.record(utcDayKey(now), code), REDIS_TIMEOUT_MS)
    log('info', 'run_error_counted', { code, backend, total })
  } catch (error) {
    log('warn', 'error_counter_failed', {
      code,
      reason: error instanceof EnvError ? 'env' : classifyBackendFailure(error)
    })
  }
}

/**
 * Soma 1 ao contador de pedidos do dia (UTC): o denominador da taxa de erro. Mesmas regras do
 * contador de erros: melhor esforço, com prazo, e nunca lança. Se falhar, o dia fica com um pedido
 * a menos e o aviso `run_counter_failed` diz por quê.
 */
export async function recordRun(now: number = Date.now()): Promise<void> {
  try {
    const { runs, backend } = getServices()
    const total = await withTimeout(runs.record(utcDayKey(now)), REDIS_TIMEOUT_MS)
    log('info', 'run_counted', { backend, total })
  } catch (error) {
    log('warn', 'run_counter_failed', { reason: error instanceof EnvError ? 'env' : classifyBackendFailure(error) })
  }
}

/**
 * Chave do limite por IP: HMAC do IP com a chave do orquestrador como segredo.
 * O IP cru não vai para o Redis nem para o log (é dado pessoal).
 */
export function ipKey(ip: string): string {
  return createHmac('sha256', getServerEnv().ORQ_RUN_KEY).update(ip).digest('hex').slice(0, 32)
}
