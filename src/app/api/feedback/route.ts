import { NextResponse, type NextRequest } from 'next/server'

import { clientIp, isCrossSite } from '@/lib/request'
import { MAX_BODY_BYTES, feedbackBodySchema } from '@/lib/schemas'
import { classifyBackendFailure, withTimeout } from '@/lib/with-timeout'
import { EnvError } from '@/server/env'
import { log } from '@/server/log'
import { REDIS_TIMEOUT_MS, getServices, ipKey } from '@/server/services'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const json = (status: number, body: Record<string, unknown>, headers: HeadersInit = {}) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

// POST /api/feedback { run_id, util }: o proxy da métrica "resolveu sem
// suporte". Sem o texto da pergunta (o schema é estrito e recusa campo extra).
export async function POST(request: NextRequest) {
  if (isCrossSite(request.headers)) return json(403, { error: 'forbidden' })

  const raw = await request.text().catch(() => '')
  if (raw.length > MAX_BODY_BYTES) return json(413, { error: 'payload_too_large' })
  let parsedJson: unknown = null
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    // cai no 400 abaixo
  }
  const body = feedbackBodySchema.safeParse(parsedJson)
  if (!body.success) return json(400, { error: 'invalid_body' })

  try {
    const { feedbackLimiter, feedback } = getServices()
    const limit = await withTimeout(feedbackLimiter.limit(ipKey(clientIp(request.headers))), REDIS_TIMEOUT_MS)
    if (!limit.success) {
      const retryAfter = Math.max(1, Math.ceil((limit.reset - Date.now()) / 1000))
      return json(429, { error: 'rate_limited', retry_after: retryAfter }, { 'Retry-After': String(retryAfter) })
    }

    const { counted } = await withTimeout(feedback.record(body.data.run_id, body.data.util), REDIS_TIMEOUT_MS)
    log('info', 'feedback', { run_id: body.data.run_id, util: body.data.util, counted })
    return json(200, { ok: true, counted })
  } catch (error) {
    if (error instanceof EnvError) log('error', 'env_invalid', { variables: error.variables.join(',') })
    else log('error', 'feedback_failed', { reason: classifyBackendFailure(error) })
    return json(503, { error: 'unavailable' })
  }
}
