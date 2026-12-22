import 'server-only'

import { z } from 'zod'

// Variável vazia (`FOO=` copiado do .env.example) conta como ausente.
const blankIsUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value

const envSchema = z.object({
  ORQ_BASE_URL: z.preprocess(blankIsUndefined, z.url({ protocol: /^https?$/ })),
  // Server-only. Nunca NEXT_PUBLIC_: o prefixo mandaria a chave para o browser.
  ORQ_RUN_KEY: z.preprocess(blankIsUndefined, z.string().min(1)),
  // Só para o aquecimento. Texto livre de propósito: um valor ruim não pode derrubar o chat.
  MCP_BASE_URL: z.preprocess(blankIsUndefined, z.string().min(1).optional()),
  DAILY_GLOBAL_CAP: z.preprocess(blankIsUndefined, z.coerce.number().int().positive().default(500)),
  UPSTASH_REDIS_REST_URL: z.preprocess(blankIsUndefined, z.string().min(1).optional()),
  UPSTASH_REDIS_REST_TOKEN: z.preprocess(blankIsUndefined, z.string().min(1).optional()),
  // Par que a integração Upstash do Vercel injeta. Texto livre de propósito: um valor estranho cai no
  // fallback em memória com um aviso (ver redis-config.ts), não derruba o app.
  KV_REST_API_URL: z.preprocess(blankIsUndefined, z.string().min(1).optional()),
  KV_REST_API_TOKEN: z.preprocess(blankIsUndefined, z.string().min(1).optional())
})

export type ServerEnv = z.infer<typeof envSchema>

/** Erro de configuração: a mensagem só traz NOMES de variáveis, nunca valores. */
export class EnvError extends Error {
  constructor(readonly variables: string[]) {
    super(`Variáveis de ambiente inválidas ou ausentes: ${variables.join(', ')}`)
    this.name = 'EnvError'
  }
}

let cached: ServerEnv | undefined

export function getServerEnv(): ServerEnv {
  if (cached) return cached
  const parsed = envSchema.safeParse(process.env)
  if (!parsed.success) {
    const names = new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? '?')))
    throw new EnvError([...names])
  }
  cached = parsed.data
  return cached
}
