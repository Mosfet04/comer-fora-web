import { describe, expect, it } from 'vitest'

import { normalizeVersion } from '@/lib/sources'

// O teste de extractSources a partir de um run GRAVADO (fixture sanitizada)
// entra depois da captura do stream real; ver README, seção Status.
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
