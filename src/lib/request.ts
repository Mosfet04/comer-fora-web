// Helpers puros de requisição (testáveis sem importar a rota).

/**
 * IP do cliente. No Vercel o `x-forwarded-for` é reescrito pela plataforma (o
 * primeiro item é o cliente); fora dele esse header é forjável, então o limite
 * por IP só vale atrás de um proxy confiável.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded || headers.get('x-real-ip')?.trim() || 'unknown'
}

/**
 * Recusa pedidos de outra origem feitos por browser (`Sec-Fetch-Site`). Sem o
 * header (curl, testes) o pedido passa: isto é só para uma página alheia não
 * usar o browser de um visitante para gastar o nosso teto.
 */
export function isCrossSite(headers: Headers): boolean {
  const site = headers.get('sec-fetch-site')
  return site !== null && site !== 'same-origin' && site !== 'none'
}
