import { RULES_TOOL_NAME } from './sources'

/** Texto do indicador enquanto o agente executa uma tool. */
export function toolLabel(toolName: string): string {
  if (toolName === RULES_TOOL_NAME || /regra/i.test(toolName)) return 'consultando regras…'
  if (/simul/i.test(toolName)) return 'simulando…'
  return 'consultando…'
}
