/**
 * Texto do indicador enquanto o agente executa uma tool. O nome chega com prefixo de
 * namespace ("comer_fora__buscar_regras_comer_fora"); o rótulo é cosmético, então
 * casa pelo trecho do nome e cai em "consultando…" para tool desconhecida.
 */
export function toolLabel(toolName: string): string {
  if (/regra/i.test(toolName)) return 'consultando regras…'
  if (/simul/i.test(toolName)) return 'simulando…'
  return 'consultando…'
}
