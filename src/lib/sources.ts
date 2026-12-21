import type { ToolCall } from './chat-state'

// Chips de fonte e selo "Fora da base": saem do RESULTADO das tools do run,
// nunca do texto da resposta. Formato conferido em runs reais do orquestrador
// (tests/fixtures/run-*.sse) e no contrato do backend (BuscaSaida/SimulacaoSaida):
//
//   buscar_regras_comer_fora -> { cobertura: "ok"|"baixa", aviso_conflito, trechos: [
//                                 { doc_id, versao: "2.0.0", status: "vigente"|"revogado", ... } ] }
//   simular_giftback         -> { ..., regra: { doc_id, versao } }
//
// O nome da tool chega com prefixo de namespace ("comer_fora__buscar_regras_comer_fora"),
// então a comparação é pelo nome sem prefixo.

export interface Source {
  docId: string
  /** Sem o "v": o chip escreve `v${version}`. */
  version: string
  revoked: boolean
}

export interface SourcesResult {
  sources: Source[]
  /** A base não cobre a pergunta: toda busca de regras do run veio com `cobertura: "baixa"`. */
  outOfBase: boolean
}

/** "v1.2.0" e "1.2.0" viram "1.2.0": o chip já escreve o "v" (evita "vv1.2.0"). */
export const normalizeVersion = (version: string) => version.trim().replace(/^v/i, '')

const baseName = (toolName: string) => {
  const at = toolName.lastIndexOf('__')
  return at < 0 ? toolName : toolName.slice(at + 2)
}

export const isRulesTool = (toolName: string) => baseName(toolName) === 'buscar_regras_comer_fora'
export const isSimulationTool = (toolName: string) => baseName(toolName) === 'simular_giftback'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** O resultado chega como string JSON (o agno serializa); aceita objeto também. Falha de parse vira `null`. */
function parseResult(result: unknown): Record<string, unknown> | null {
  if (isRecord(result)) return result
  if (typeof result !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(result)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function toSource(docId: unknown, version: unknown, status?: unknown): Source | null {
  if (!nonEmptyString(docId) || !nonEmptyString(version)) return null
  return {
    docId: docId.trim(),
    version: normalizeVersion(version),
    // Só "vigente" vale hoje; qualquer outro status não é apresentado como regra ativa.
    revoked: typeof status === 'string' && status.trim().toLowerCase() !== 'vigente'
  }
}

/**
 * Fontes e cobertura de um run, a partir dos resultados das tools.
 *
 * - Chips são únicos por `doc_id@versao` (a mesma regra volta em vários trechos e em várias chamadas).
 * - Busca com `cobertura: "baixa"` não gera chips: o agente responde "não sei" e os trechos
 *   que vêm junto (a busca sempre devolve os mais próximos) não sustentam a resposta.
 * - "Fora da base" só quando houve busca de regras e TODAS vieram com cobertura baixa. Se o agente
 *   reformulou e a segunda busca cobriu, a resposta está fundamentada e o selo seria alarme falso.
 * - Chamada sem resultado (em andamento), com erro ou com resultado ilegível é ignorada.
 * - Pergunta que o agente recusa sem chamar tool nenhuma não tem `cobertura`: não há selo.
 */
export function extractSources(tools: ToolCall[]): SourcesResult {
  const byKey = new Map<string, Source>()
  const add = (source: Source | null) => {
    if (!source) return
    const key = `${source.docId}@${source.version}`
    const seen = byKey.get(key)
    if (seen) seen.revoked ||= source.revoked
    else byKey.set(key, source)
  }

  let rulesSearches = 0
  let lowCoverage = 0

  for (const tool of tools) {
    if (!tool.done || tool.failed) continue
    const result = parseResult(tool.result)
    if (!result) continue

    if (isRulesTool(tool.name)) {
      rulesSearches += 1
      if (result.cobertura === 'baixa') {
        lowCoverage += 1
        continue
      }
      if (Array.isArray(result.trechos))
        for (const trecho of result.trechos)
          if (isRecord(trecho)) add(toSource(trecho.doc_id, trecho.versao, trecho.status))
    } else if (isSimulationTool(tool.name) && isRecord(result.regra)) {
      // A simulação usa a regra vigente (contrato da tool): o resultado traz só doc_id e versão.
      add(toSource(result.regra.doc_id, result.regra.versao, 'vigente'))
    }
  }

  // Regras em vigor primeiro; a ordem de chegada se mantém dentro de cada grupo.
  const sources = [...byKey.values()].sort((a, b) => Number(a.revoked) - Number(b.revoked))
  return { sources, outOfBase: rulesSearches > 0 && lowCoverage === rulesSearches }
}
