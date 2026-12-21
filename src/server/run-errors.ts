import 'server-only'

import { runErrorLogFields, type RunErrorDetail } from '@/lib/run-error'

import { log } from './log'

/**
 * Uma linha JSON por run que falhou (`evt: run_error`), com os campos de `runErrorLogFields`: código,
 * onde no run, latência, status HTTP e identificadores validados. Nunca o texto do erro, a mensagem
 * do usuário nem o IP: o detalhe já chega sanitizado (ver run-error.ts) e `log` só aceita escalares.
 * Sobrecarga e cota são do provedor e esperadas de vez em quando (warn); o resto é erro.
 */
export function logRunError(detail: RunErrorDetail) {
  const transient = detail.code === 'overloaded' || detail.code === 'quota'
  log(transient ? 'warn' : 'error', 'run_error', runErrorLogFields(detail))
}
