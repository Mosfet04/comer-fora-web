import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Chama o `POST` de verdade; só o `fetch` é trocado. `after` guarda a tarefa em vez de rodar, para dar
// para ver que a resposta sai antes de qualquer chamada.
const afterTasks = vi.hoisted(() => [] as (() => unknown)[])
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => {
    afterTasks.push(task)
  }
}))

const KEY = 'orq-chave-SENTINELA-0123456789abcdef'
const ORQ = 'https://orq-sentinela.interno.invalid'
const MCP = 'https://mcp-sentinela.interno.invalid'

const logs: string[] = []
const fetchMock = vi.fn<typeof fetch>()

beforeAll(() => {
  for (const level of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

let POST: (request: NextRequest) => Promise<Response>

beforeEach(async () => {
  logs.length = 0
  afterTasks.length = 0
  fetchMock.mockReset().mockImplementation(async () => new Response('{"status":"ok"}'))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('ORQ_BASE_URL', ORQ)
  vi.stubEnv('ORQ_RUN_KEY', KEY)
  vi.stubEnv('MCP_BASE_URL', `${MCP}/`)
  for (const name of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN'])
    vi.stubEnv(name, '')
  // Env e limite novos a cada teste.
  vi.resetModules()
  delete (globalThis as { __comerForaServices?: unknown }).__comerForaServices
  ;({ POST } = await import('@/app/api/warmup/route'))
})

const open = (headers: Record<string, string> = {}) =>
  POST(new NextRequest('http://localhost:3000/api/warmup', { method: 'POST', headers }))
const runAfter = () => Promise.all(afterTasks.splice(0).map((task) => task()))
const urls = () => fetchMock.mock.calls.map(([url]) => String(url)).sort()

describe('POST /api/warmup', () => {
  it('responde 202 antes de chamar qualquer serviço', async () => {
    const response = await open()
    expect(response.status).toBe(202)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(afterTasks).toHaveLength(1)
  })

  it('chama só os dois endpoints de saúde, em paralelo, sem chave e com prazo de 60 s', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const release: (() => void)[] = []
    fetchMock.mockImplementation(
      () => new Promise((resolve) => release.push(() => resolve(new Response('ok'))))
    )
    await open()
    const work = runAfter()
    // As duas saem sem que a primeira tenha respondido.
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    release.forEach((go) => go())
    await work

    expect(urls()).toEqual([`${MCP}/healthz`, `${ORQ}/livez`])
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.method ?? 'GET').toBe('GET')
      expect(init?.headers).toBeUndefined()
      expect(init?.signal).toBeInstanceOf(AbortSignal)
    }
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(KEY)
    expect(timeout.mock.calls).toEqual([[60_000], [60_000]])
    timeout.mockRestore()
  })

  it('no máximo um aquecimento por minuto, somando todos os visitantes', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
      expect((await open({ 'x-forwarded-for': ip })).status).toBe(202)
    }
    await runAfter()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    now.mockReturnValue(1_000_000 + 60_001)
    await open()
    await runAfter()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    now.mockRestore()
  })

  it('se um serviço falha, o outro é aquecido, nada é lançado e o host não vai para o log', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (String(url).startsWith(ORQ)) throw new TypeError(`fetch failed ${ORQ}`)
      return new Response('ok')
    })
    await open()
    await expect(runAfter()).resolves.toBeDefined()
    expect(urls()).toHaveLength(2)
    const lines = logs.map((line) => JSON.parse(line)).filter((line) => line.evt === 'warmup')
    expect(lines).toContainEqual(expect.objectContaining({ target: 'orchestrator', error: 'TypeError' }))
    expect(lines).toContainEqual(expect.objectContaining({ target: 'mcp', status: 200 }))
    expect(logs.join('\n')).not.toContain('sentinela')
  })

  it('se o Redis falha, não aquece e não lança', async () => {
    const { getServices } = await import('@/server/services')
    getServices().warmup.acquire = async () => {
      throw new Error('redis fora')
    }
    await open()
    await expect(runAfter()).resolves.toBeDefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sem MCP_BASE_URL, aquece só o orquestrador', async () => {
    vi.stubEnv('MCP_BASE_URL', '')
    await open()
    await runAfter()
    expect(urls()).toEqual([`${ORQ}/livez`])
  })

  it('recusa pedido de outra origem', async () => {
    expect((await open({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect(afterTasks).toHaveLength(0)
  })
})

describe('requestWarmup (página)', () => {
  it('chama uma vez por carga e ignora falha de rede', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const { requestWarmup } = await import('@/lib/request-warmup')
    requestWarmup()
    requestWarmup()
    expect(fetchMock.mock.calls).toEqual([['/api/warmup', { method: 'POST' }]])
  })
})

describe('prazo do chat', () => {
  it('80 s para o orquestrador, dentro dos 90 s da função', async () => {
    const { UPSTREAM_TIMEOUT_MS } = await import('@/server/orchestrator')
    const { maxDuration } = await import('@/app/api/chat/route')
    expect(UPSTREAM_TIMEOUT_MS).toBe(80_000)
    expect(maxDuration).toBe(90)
  })
})
