import { describe, expect, it } from 'vitest'

import { clientIp, isCrossSite } from '@/lib/request'

describe('clientIp', () => {
  it('usa o primeiro item do x-forwarded-for', () => {
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1, 10.0.0.2' })
    expect(clientIp(headers)).toBe('203.0.113.7')
  })

  it('cai para x-real-ip e depois para "unknown"', () => {
    expect(clientIp(new Headers({ 'x-real-ip': '198.51.100.4' }))).toBe('198.51.100.4')
    expect(clientIp(new Headers())).toBe('unknown')
  })
})

describe('isCrossSite', () => {
  it('deixa passar same-origin, navegação direta e clientes sem o header', () => {
    expect(isCrossSite(new Headers({ 'sec-fetch-site': 'same-origin' }))).toBe(false)
    expect(isCrossSite(new Headers({ 'sec-fetch-site': 'none' }))).toBe(false)
    expect(isCrossSite(new Headers())).toBe(false)
  })

  it('recusa pedido vindo de outra origem', () => {
    expect(isCrossSite(new Headers({ 'sec-fetch-site': 'cross-site' }))).toBe(true)
    expect(isCrossSite(new Headers({ 'sec-fetch-site': 'same-site' }))).toBe(true)
  })
})
