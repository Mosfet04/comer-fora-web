// UUID v4 com fallback: `crypto.randomUUID` só existe em contexto seguro
// (https ou localhost); abrir o dev server pelo IP da rede no celular quebraria.
export function uuid(): string {
  const c = globalThis.crypto
  if (typeof c?.randomUUID === 'function') return c.randomUUID()
  const bytes = c.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const STORAGE_KEY = 'cf:anon-user-id'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
let memoryId: string | undefined

/**
 * Identificador anônimo do visitante (UUID guardado no localStorage). Não
 * liga a ninguém: é só o `user_id` que o orquestrador exige para sessões.
 * Com o storage bloqueado (modo privado, política do browser), vale por aba.
 */
export function getAnonymousUserId(): string {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored && UUID_RE.test(stored)) return stored
    const fresh = uuid()
    window.localStorage.setItem(STORAGE_KEY, fresh)
    return fresh
  } catch {
    return (memoryId ??= uuid())
  }
}
