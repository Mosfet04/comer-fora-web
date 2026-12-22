import 'server-only'

import { describeException } from '@/lib/run-error'
import { classifyBackendFailure, withTimeout } from '@/lib/with-timeout'

import { EnvError, getServerEnv } from './env'
import { log } from './log'
import { REDIS_TIMEOUT_MS, getServices } from './services'

/** Prazo de cada chamada de aquecimento. */
export const WARMUP_TIMEOUT_MS = 60_000

// Endpoints de saúde públicos dos dois serviços: não passam pelo LLM e não pedem chave.
const ORCHESTRATOR_HEALTH = '/livez'
const MCP_HEALTH = '/healthz'

async function ping(target: 'orchestrator' | 'mcp', baseUrl: string, path: string): Promise<void> {
  const started = Date.now()
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(WARMUP_TIMEOUT_MS)
    })
    void response.body?.cancel()
    log(response.ok ? 'info' : 'warn', 'warmup', {
      target,
      status: response.status,
      latency_ms: Date.now() - started
    })
  } catch (error) {
    // Só a classe e o código de sistema: a mensagem de rede cita o host interno.
    const { errorClass, errorCode } = describeException(error)
    log('warn', 'warmup', {
      target,
      error: errorClass ?? 'unknown',
      error_code: errorCode,
      latency_ms: Date.now() - started
    })
  }
}

/**
 * Liga o orquestrador e o MCP, que ficam em zero réplicas quando parados. Melhor esforço: nunca lança.
 * No máximo um aquecimento por minuto, somando todos os visitantes; sem o Redis para garantir isso,
 * não aquece.
 */
export async function warmUp(): Promise<void> {
  try {
    const { ORQ_BASE_URL, MCP_BASE_URL } = getServerEnv()
    if (!(await withTimeout(getServices().warmup.acquire(), REDIS_TIMEOUT_MS))) return

    const pings = [ping('orchestrator', ORQ_BASE_URL, ORCHESTRATOR_HEALTH)]
    if (MCP_BASE_URL) pings.push(ping('mcp', MCP_BASE_URL, MCP_HEALTH))
    else log('warn', 'warmup_skipped', { target: 'mcp', reason: 'env' })
    await Promise.all(pings)
  } catch (error) {
    log('warn', 'warmup_skipped', { reason: error instanceof EnvError ? 'env' : classifyBackendFailure(error) })
  }
}
