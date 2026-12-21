// Qual Redis o BFF usa, a partir das variáveis de ambiente. Puro (sem `process.env`) para ser testável.
//
// O cliente é o REST do Upstash (`@upstash/redis`), que funciona em serverless sem conexão TCP e
// precisa de URL https + token. Duas formas de configurar, nesta ordem:
//
//   1. UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN  (o par do console do Upstash, usado como está)
//   2. UPSTASH_REDIS_URL, a string de conexão `rediss://default:<token>@<host>:6379`. No Upstash o
//      endpoint REST é `https://<host>` e o token REST é a própria senha da string.
//
// O resultado nunca carrega o valor de uma variável inválida: só um código de motivo, que o log pode
// imprimir sem vazar segredo.

export interface RedisEnv {
  UPSTASH_REDIS_REST_URL?: string
  UPSTASH_REDIS_REST_TOKEN?: string
  UPSTASH_REDIS_URL?: string
}

export type RedisConfig =
  | { ok: true; url: string; token: string; source: 'rest' | 'connection_string' }
  | { ok: false; reason: 'not_set' | 'incomplete_rest_pair' | 'unsupported_connection_string' }

const present = (value: string | undefined): value is string => typeof value === 'string' && value.trim() !== ''

export function resolveRedisConfig(env: RedisEnv): RedisConfig {
  const restUrl = env.UPSTASH_REDIS_REST_URL
  const restToken = env.UPSTASH_REDIS_REST_TOKEN
  if (present(restUrl) && present(restToken)) {
    return { ok: true, url: restUrl.trim(), token: restToken.trim(), source: 'rest' }
  }

  const connection = env.UPSTASH_REDIS_URL
  if (present(connection)) {
    const derived = fromConnectionString(connection.trim())
    return derived ? { ok: true, ...derived, source: 'connection_string' } : { ok: false, reason: 'unsupported_connection_string' }
  }

  // Só uma metade do par REST: é erro de configuração, não "não configurado".
  return { ok: false, reason: present(restUrl) || present(restToken) ? 'incomplete_rest_pair' : 'not_set' }
}

function fromConnectionString(value: string): { url: string; token: string } | null {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  // Só TCP (`redis://`, `rediss://`) com senha: uma URL https não traz o token.
  if (parsed.protocol !== 'rediss:' && parsed.protocol !== 'redis:') return null
  if (!parsed.hostname || !parsed.password) return null
  try {
    // A senha vem percent-encoded (`=` e outros viram %XX ao parsear).
    return { url: `https://${parsed.hostname}`, token: decodeURIComponent(parsed.password) }
  } catch {
    return null
  }
}
