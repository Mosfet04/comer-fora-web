import 'server-only'

// Log estruturado (uma linha de JSON por evento). Só aceita valores escalares
// de propósito: dá para registrar run_id, status, latência e tamanho, e é
// difícil registrar sem querer um objeto com o texto da conversa.
// REGRA: nunca passe a mensagem do usuário, a resposta do agente nem IP.
type Scalar = string | number | boolean | null | undefined
type Level = 'info' | 'warn' | 'error'

export function log(level: Level, evt: string, fields: Record<string, Scalar> = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, evt, ...fields })
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}
