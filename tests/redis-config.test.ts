import { describe, expect, it } from 'vitest'

import { resolveRedisConfig } from '@/lib/redis-config'

// Valores FALSOS, só para exercitar o formato.
const TOKEN = 'AbCdEf123456GhIjKl'
const HOST = 'fit-sparrow-12345.upstash.io'

describe('resolveRedisConfig', () => {
  it('par REST: usado como está', () => {
    expect(
      resolveRedisConfig({ UPSTASH_REDIS_REST_URL: `https://${HOST}`, UPSTASH_REDIS_REST_TOKEN: TOKEN })
    ).toEqual({ ok: true, url: `https://${HOST}`, token: TOKEN, source: 'rest' })
  })

  it.each([
    ['rediss://', `rediss://default:${TOKEN}@${HOST}:6379`],
    ['redis://', `redis://default:${TOKEN}@${HOST}:6379`],
    ['sem porta', `rediss://default:${TOKEN}@${HOST}`],
    ['com espaços em volta', `  rediss://default:${TOKEN}@${HOST}:6379\n`]
  ])('string de conexão (%s): endpoint REST = https://host e token = senha', (_name, UPSTASH_REDIS_URL) => {
    expect(resolveRedisConfig({ UPSTASH_REDIS_URL })).toEqual({
      ok: true,
      url: `https://${HOST}`,
      token: TOKEN,
      source: 'connection_string'
    })
  })

  it('senha com "=" e outros caracteres percent-encoded volta ao valor original', () => {
    const token = 'abc+def/ghi=='
    const url = `rediss://default:${encodeURIComponent(token)}@${HOST}:6379`
    expect(resolveRedisConfig({ UPSTASH_REDIS_URL: url })).toMatchObject({ ok: true, token })
    // Crua, com "+" e "=": o parser de URL normaliza e o resultado é o mesmo.
    // (Um "/" cru não cabe: encerraria o trecho de autoridade da URL.)
    expect(resolveRedisConfig({ UPSTASH_REDIS_URL: `rediss://default:abc+def==@${HOST}:6379` })).toMatchObject({
      ok: true,
      token: 'abc+def=='
    })
  })

  it('o par REST tem prioridade sobre a string de conexão', () => {
    const result = resolveRedisConfig({
      UPSTASH_REDIS_REST_URL: 'https://rest.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: 'rest-token',
      UPSTASH_REDIS_URL: `rediss://default:${TOKEN}@${HOST}:6379`
    })
    expect(result).toMatchObject({ ok: true, url: 'https://rest.upstash.io', token: 'rest-token', source: 'rest' })
  })

  it('metade do par REST + string de conexão válida: usa a string', () => {
    expect(
      resolveRedisConfig({ UPSTASH_REDIS_REST_URL: 'https://x.upstash.io', UPSTASH_REDIS_URL: `rediss://default:${TOKEN}@${HOST}:6379` })
    ).toMatchObject({ ok: true, source: 'connection_string' })
  })

  it.each([
    ['nada configurado', {}, 'not_set'],
    ['strings vazias', { UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_URL: '  ' }, 'not_set'],
    ['só a URL REST', { UPSTASH_REDIS_REST_URL: `https://${HOST}` }, 'incomplete_rest_pair'],
    ['só o token REST', { UPSTASH_REDIS_REST_TOKEN: TOKEN }, 'incomplete_rest_pair'],
    ['URL https no lugar da string (não traz token)', { UPSTASH_REDIS_URL: `https://${HOST}` }, 'unsupported_connection_string'],
    ['string sem senha', { UPSTASH_REDIS_URL: `rediss://${HOST}:6379` }, 'unsupported_connection_string'],
    ['string sem host', { UPSTASH_REDIS_URL: 'rediss://default:abc@' }, 'unsupported_connection_string'],
    ['lixo', { UPSTASH_REDIS_URL: 'não é uma url' }, 'unsupported_connection_string'],
    ['senha com percent-encoding quebrado', { UPSTASH_REDIS_URL: `rediss://default:%E0%A4%A@${HOST}` }, 'unsupported_connection_string']
  ])('%s -> fallback em memória (%s)', (_name, env, reason) => {
    expect(resolveRedisConfig(env)).toEqual({ ok: false, reason })
  })

  it('o motivo da falha nunca carrega o valor da variável', () => {
    const secret = 'segredo-que-nao-pode-vazar'
    const result = resolveRedisConfig({ UPSTASH_REDIS_URL: `https://default:${secret}@${HOST}` })
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(JSON.stringify(result)).not.toContain(HOST)
  })
})
