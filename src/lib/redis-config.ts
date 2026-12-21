// Qual Redis o BFF usa, a partir das variáveis de ambiente. Puro (sem `process.env`) para ser testável.
//
// O cliente é o REST do Upstash (`@upstash/redis`): funciona em serverless sem conexão TCP e precisa
// de URL https + token de leitura E escrita. Dois pares aceitos, nesta ordem:
//
//   1. UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN  (o par do console do Upstash)
//   2. KV_REST_API_URL + KV_REST_API_TOKEN                (o que a integração Upstash do Vercel injeta)
//
// `KV_REST_API_READ_ONLY_TOKEN` não serve (só lê) e `KV_URL`/`REDIS_URL` são strings TCP: nenhum dos
// três é lido. O resultado nunca carrega o valor de uma variável inválida, só um código de motivo,
// que o log pode imprimir sem vazar segredo.

export interface RedisEnv {
  UPSTASH_REDIS_REST_URL?: string
  UPSTASH_REDIS_REST_TOKEN?: string
  KV_REST_API_URL?: string
  KV_REST_API_TOKEN?: string
}

export type RedisConfig =
  | { ok: true; url: string; token: string; source: 'upstash_rest' | 'kv_rest' }
  | { ok: false; reason: 'not_set' | 'incomplete_pair' | 'invalid_url' }

const present = (value: string | undefined): value is string => typeof value === 'string' && value.trim() !== ''

const isHttpUrl = (value: string) => {
  try {
    const { protocol } = new URL(value)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

type Source = 'upstash_rest' | 'kv_rest'

export function resolveRedisConfig(env: RedisEnv): RedisConfig {
  const pairs: { source: Source; url?: string; token?: string }[] = [
    { source: 'upstash_rest', url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN },
    { source: 'kv_rest', url: env.KV_REST_API_URL, token: env.KV_REST_API_TOKEN }
  ]

  let failure: Extract<RedisConfig, { ok: false }> = { ok: false, reason: 'not_set' }
  for (const { source, url, token } of pairs) {
    if (!present(url) && !present(token)) continue
    if (!present(url) || !present(token)) {
      failure = { ok: false, reason: 'incomplete_pair' }
      continue
    }
    if (!isHttpUrl(url.trim())) {
      failure = { ok: false, reason: 'invalid_url' }
      continue
    }
    return { ok: true, url: url.trim(), token: token.trim(), source }
  }
  return failure
}
