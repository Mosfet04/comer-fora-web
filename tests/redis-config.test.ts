import { describe, expect, it } from 'vitest'

import { resolveRedisConfig } from '@/lib/redis-config'

// Valores FALSOS, só para exercitar o formato.
const URL_A = 'https://fit-sparrow-12345.upstash.io'
const URL_B = 'https://other-host-67890.upstash.io'

describe('resolveRedisConfig', () => {
  it('par UPSTASH_REDIS_REST_*: usado como está', () => {
    expect(resolveRedisConfig({ UPSTASH_REDIS_REST_URL: URL_A, UPSTASH_REDIS_REST_TOKEN: 'tok-a' })).toEqual({
      ok: true,
      url: URL_A,
      token: 'tok-a',
      source: 'upstash_rest'
    })
  })

  it('par KV_REST_API_* (integração do Vercel)', () => {
    expect(resolveRedisConfig({ KV_REST_API_URL: URL_A, KV_REST_API_TOKEN: 'tok-kv' })).toEqual({
      ok: true,
      url: URL_A,
      token: 'tok-kv',
      source: 'kv_rest'
    })
  })

  it('UPSTASH_REDIS_REST_* tem prioridade sobre KV_REST_API_*', () => {
    expect(
      resolveRedisConfig({
        UPSTASH_REDIS_REST_URL: URL_A,
        UPSTASH_REDIS_REST_TOKEN: 'tok-a',
        KV_REST_API_URL: URL_B,
        KV_REST_API_TOKEN: 'tok-kv'
      })
    ).toMatchObject({ ok: true, url: URL_A, token: 'tok-a', source: 'upstash_rest' })
  })

  it('par UPSTASH incompleto ou inválido não bloqueia um par KV válido', () => {
    expect(
      resolveRedisConfig({ UPSTASH_REDIS_REST_URL: URL_A, KV_REST_API_URL: URL_B, KV_REST_API_TOKEN: 'tok-kv' })
    ).toMatchObject({ ok: true, url: URL_B, source: 'kv_rest' })
    expect(
      resolveRedisConfig({
        UPSTASH_REDIS_REST_URL: 'rediss://default:x@host:6379',
        UPSTASH_REDIS_REST_TOKEN: 'tok-a',
        KV_REST_API_URL: URL_B,
        KV_REST_API_TOKEN: 'tok-kv'
      })
    ).toMatchObject({ ok: true, url: URL_B, source: 'kv_rest' })
  })

  it('apara espaços e quebras de linha coladas junto do valor', () => {
    expect(resolveRedisConfig({ KV_REST_API_URL: `  ${URL_A}\n`, KV_REST_API_TOKEN: ' tok-kv \n' })).toMatchObject({
      ok: true,
      url: URL_A,
      token: 'tok-kv'
    })
  })

  it.each([
    ['nada configurado', {}, 'not_set'],
    ['strings vazias', { UPSTASH_REDIS_REST_URL: '', KV_REST_API_URL: '  ' }, 'not_set'],
    ['só a URL KV', { KV_REST_API_URL: URL_A }, 'incomplete_pair'],
    ['só o token KV', { KV_REST_API_TOKEN: 'tok' }, 'incomplete_pair'],
    ['só a URL UPSTASH', { UPSTASH_REDIS_REST_URL: URL_A }, 'incomplete_pair'],
    ['URL que é string TCP (KV_URL colado no lugar)', { KV_REST_API_URL: 'rediss://default:tok@host:6379', KV_REST_API_TOKEN: 'tok' }, 'invalid_url'],
    ['URL sem protocolo', { KV_REST_API_URL: 'fit-sparrow-12345.upstash.io', KV_REST_API_TOKEN: 'tok' }, 'invalid_url'],
    ['lixo', { KV_REST_API_URL: 'não é uma url', KV_REST_API_TOKEN: 'tok' }, 'invalid_url']
  ])('%s -> fallback em memória (%s)', (_name, env, reason) => {
    expect(resolveRedisConfig(env)).toEqual({ ok: false, reason })
  })

  it('o token somente-leitura e as strings TCP do Vercel nunca são usados', () => {
    const result = resolveRedisConfig({
      KV_REST_API_READ_ONLY_TOKEN: 'so-le',
      KV_URL: 'rediss://default:so-le@host:6379',
      REDIS_URL: 'rediss://default:x@host:6379'
    } as never)
    expect(result).toEqual({ ok: false, reason: 'not_set' })
  })

  it('o motivo da falha nunca carrega o valor da variável', () => {
    const secret = 'segredo-que-nao-pode-vazar'
    const result = resolveRedisConfig({ KV_REST_API_URL: `rediss://default:${secret}@host:6379`, KV_REST_API_TOKEN: secret })
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(JSON.stringify(result)).not.toContain('host')
  })
})
