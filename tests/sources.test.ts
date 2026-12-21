import { describe, expect, it } from 'vitest'

import type { ToolCall } from '@/lib/chat-state'
import { extractSources, isRulesTool, isSimulationTool, normalizeVersion } from '@/lib/sources'
import { toolLabel } from '@/lib/tool-labels'

import { fixture, throughBff, throughBrowser } from './helpers/pipeline'

const RULES = 'comer_fora__buscar_regras_comer_fora'
const SIMULATION = 'comer_fora__simular_giftback'

// Run GRAVADO -> BFF (filtro de eventos) -> parser e reducer do browser -> extractSources.
// É o caminho completo que o chip percorre em produção.
async function sourcesOfRun(file: string) {
  const message = throughBrowser((await throughBff(fixture(file))).out)
  return { message, ...extractSources(message.tools) }
}

describe('extractSources em runs gravados do orquestrador', () => {
  it('"o que mudou": versão vigente e revogada, a vigente primeiro e a revogada marcada', async () => {
    const { message, sources, outOfBase } = await sourcesOfRun('run-giftback-mudou.sse')
    expect(message.status).toBe('done')
    expect(sources).toEqual([
      { docId: 'giftback-politica-v2', version: '2.0.0', revoked: false },
      { docId: 'giftback-politica-v1', version: '1.0.0', revoked: true }
    ])
    expect(outOfBase).toBe(false)
  })

  it('o mesmo doc em vários trechos vira um chip só (5 trechos, 3 docs distintos)', async () => {
    const { sources } = await sourcesOfRun('run-regras-duas-chamadas.sse')
    const keys = sources.map((s) => `${s.docId}@${s.version}`)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys.sort()).toEqual([
      'repasse-comer-fora@1.0.0',
      'taxas-comer-fora@1.0.0',
      'taxas-comparativo-delivery@1.0.0'
    ])
  })

  it('duas chamadas de busca no mesmo run juntam as fontes sem repetir', async () => {
    const { message } = await sourcesOfRun('run-regras-duas-chamadas.sse')
    expect(message.tools.filter((t) => isRulesTool(t.name))).toHaveLength(2)
  })

  it('simulação: o chip é a regra usada (doc_id e versão do resultado)', async () => {
    const { sources, outOfBase } = await sourcesOfRun('run-simulacao-giftback.sse')
    expect(sources).toEqual([{ docId: 'giftback-politica-v2', version: '2.0.0', revoked: false }])
    expect(outOfBase).toBe(false)
  })

  it('cobertura "baixa": selo "Fora da base" e nenhum chip (os 5 trechos que vieram não sustentam a resposta)', async () => {
    const raw = fixture('run-fora-da-base-baixa.sse')
    expect(raw).toContain('baixa')
    expect(raw).toContain('faq-parceiro') // o resultado cru traz trechos mesmo com cobertura baixa
    const { sources, outOfBase } = await sourcesOfRun('run-fora-da-base-baixa.sse')
    expect(outOfBase).toBe(true)
    expect(sources).toEqual([])
  })

  it('pergunta recusada sem chamar tool: sem chips e sem selo (não há cobertura para ler)', async () => {
    const { message, sources, outOfBase } = await sourcesOfRun('run-sem-tool.sse')
    expect(message.tools).toEqual([])
    expect(sources).toEqual([])
    expect(outOfBase).toBe(false)
  })

  it('as fontes saem do resultado da tool, não do texto da resposta', async () => {
    const message = throughBrowser((await throughBff(fixture('run-giftback-mudou.sse'))).out)
    const withoutTools = extractSources([])
    expect(message.content).toBeTruthy()
    expect(withoutTools).toEqual({ sources: [], outOfBase: false })
    expect(extractSources(message.tools).sources.length).toBeGreaterThan(0)
  })
})

const tool = (over: Partial<ToolCall> & { result?: unknown }): ToolCall => ({
  id: 't1',
  name: RULES,
  done: true,
  failed: false,
  ...over
})
const rulesResult = (cobertura: string, trechos: unknown[]) => JSON.stringify({ cobertura, aviso_conflito: null, trechos })
const trecho = (doc_id: string, versao: string, status = 'vigente') => ({ doc_id, versao, status, trecho: 'x' })

describe('extractSources: casos de borda', () => {
  it('versão com "v" não vira "vv" e deduplica com a sem "v"', () => {
    const { sources } = extractSources([
      tool({ result: rulesResult('ok', [trecho('a', 'v1.2.0'), trecho('a', '1.2.0')]) })
    ])
    expect(sources).toEqual([{ docId: 'a', version: '1.2.0', revoked: false }])
  })

  it('o mesmo doc@versão visto como vigente e revogado fica revogado (não mostra regra velha como ativa)', () => {
    const { sources } = extractSources([
      tool({ result: rulesResult('ok', [trecho('a', '1.0.0', 'vigente'), trecho('a', '1.0.0', 'revogado')]) })
    ])
    expect(sources).toEqual([{ docId: 'a', version: '1.0.0', revoked: true }])
  })

  it('status desconhecido (não "vigente") não é apresentado como regra em vigor', () => {
    const { sources } = extractSources([tool({ result: rulesResult('ok', [trecho('a', '1.0.0', 'substituido')]) })])
    expect(sources[0].revoked).toBe(true)
  })

  it('aceita o resultado já como objeto', () => {
    const { sources } = extractSources([
      tool({ result: { cobertura: 'ok', trechos: [trecho('a', '1.0.0')] } })
    ])
    expect(sources).toHaveLength(1)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['string que não é JSON', 'erro: timeout'],
    ['JSON que não é objeto', '[1,2]'],
    ['número', 42],
    ['trechos ausentes', JSON.stringify({ cobertura: 'ok' })],
    ['trechos que não é lista', JSON.stringify({ cobertura: 'ok', trechos: 'x' })],
    ['trecho sem doc_id/versao', rulesResult('ok', [{ titulo: 'x' }, null, 'x', { doc_id: '', versao: '1.0.0' }])]
  ])('resultado ilegível (%s) não quebra e não gera chip', (_name, result) => {
    expect(extractSources([tool({ result })])).toEqual({ sources: [], outOfBase: false })
  })

  it('chamada em andamento ou com erro é ignorada', () => {
    const result = rulesResult('ok', [trecho('a', '1.0.0')])
    expect(extractSources([tool({ result, done: false })]).sources).toEqual([])
    expect(extractSources([tool({ result, failed: true })]).sources).toEqual([])
  })

  it('busca com cobertura baixa que falhou ou ainda roda não liga o selo', () => {
    const result = rulesResult('baixa', [trecho('a', '1.0.0')])
    expect(extractSources([tool({ result, done: false })]).outOfBase).toBe(false)
    expect(extractSources([tool({ result, failed: true })]).outOfBase).toBe(false)
  })

  describe('várias buscas no mesmo run', () => {
    const ok = tool({ id: '1', result: rulesResult('ok', [trecho('a', '1.0.0')]) })
    const baixa = tool({ id: '2', result: rulesResult('baixa', [trecho('b', '1.0.0')]) })

    it('baixa e depois ok (o agente reformulou): fundamentada, sem selo, só chips da busca que cobriu', () => {
      expect(extractSources([baixa, ok])).toEqual({
        sources: [{ docId: 'a', version: '1.0.0', revoked: false }],
        outOfBase: false
      })
    })

    it('ok e depois baixa: chips da busca que cobriu, sem selo', () => {
      expect(extractSources([ok, baixa]).outOfBase).toBe(false)
    })

    it('todas baixas: selo', () => {
      expect(extractSources([baixa, { ...baixa, id: '3' }])).toEqual({ sources: [], outOfBase: true })
    })
  })

  it('só a regra vale: resultado de outra tool com "trechos" não gera chip', () => {
    const result = rulesResult('ok', [trecho('a', '1.0.0')])
    expect(extractSources([tool({ name: 'comer_fora__outra_coisa', result })]).sources).toEqual([])
  })

  it('simulação sem "regra" no resultado não gera chip', () => {
    expect(extractSources([tool({ name: SIMULATION, result: JSON.stringify({ custo_mensal: 1 }) })]).sources).toEqual([])
  })
})

describe('nome da tool', () => {
  it.each([
    [RULES, true, false],
    ['buscar_regras_comer_fora', true, false], // sem prefixo também
    [SIMULATION, false, true],
    ['simular_giftback', false, true],
    ['comer_fora__buscar_regras_comer_fora_v2', false, false],
    ['nao_e_buscar_regras_comer_fora', false, false]
  ])('%s -> regras=%s simulação=%s', (name, rules, simulation) => {
    expect(isRulesTool(name)).toBe(rules)
    expect(isSimulationTool(name)).toBe(simulation)
  })

  it.each([
    [RULES, 'consultando regras…'],
    [SIMULATION, 'simulando…'],
    ['outra_tool', 'consultando…']
  ])('indicador de %s: %s', (name, label) => {
    expect(toolLabel(name)).toBe(label)
  })
})

describe('normalizeVersion', () => {
  it.each([
    ['1.2.0', '1.2.0'],
    ['v1.2.0', '1.2.0'],
    ['V1.2.0', '1.2.0'],
    ['  v2.0.1 ', '2.0.1']
  ])('%s -> %s (o chip já escreve o "v", sem "vv")', (input, expected) => {
    expect(normalizeVersion(input)).toBe(expected)
  })
})
