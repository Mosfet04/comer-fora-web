import type { ToolCall } from './chat-state'

// Chips de fonte e selo "Fora da base": saem do RESULTADO da tool
// `buscar_regras_comer_fora` do run, nunca do texto da resposta.

export const RULES_TOOL_NAME = 'buscar_regras_comer_fora'

export interface Source {
  docId: string
  version: string
  revoked: boolean
}

export interface SourcesResult {
  sources: Source[]
  /** `cobertura: "baixa"` no resultado da tool: a base não cobre a pergunta. */
  outOfBase: boolean
}

/** "v1.2.0" e "1.2.0" viram "1.2.0": o chip já escreve o "v" (evita "vv1.2.0"). */
export const normalizeVersion = (version: string) => version.trim().replace(/^v/i, '')

// PENDENTE: o formato do resultado da tool (onde ficam doc_id, versão,
// revogada e cobertura) ainda não foi visto num stream real. Implementar a
// partir de uma captura do orquestrador, não de suposição.
export function extractSources(tools: ToolCall[]): SourcesResult {
  void tools
  return { sources: [], outOfBase: false }
}
