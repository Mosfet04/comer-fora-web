import { describe, expect, it } from 'vitest'

import { MAX_MESSAGE_LENGTH, chatBodySchema, feedbackBodySchema } from '@/lib/schemas'

const uuid = '3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b'
const valid = { message: 'Qual o percentual máximo de Giftback?', session_id: uuid, user_id: uuid }

describe('chatBodySchema (corpo do POST /api/chat)', () => {
  it('aceita um corpo válido', () => {
    expect(chatBodySchema.safeParse(valid).success).toBe(true)
  })

  it('aceita exatamente 1000 caracteres e recusa 1001', () => {
    const at = chatBodySchema.safeParse({ ...valid, message: 'a'.repeat(MAX_MESSAGE_LENGTH) })
    const over = chatBodySchema.safeParse({ ...valid, message: 'a'.repeat(MAX_MESSAGE_LENGTH + 1) })
    expect(at.success).toBe(true)
    expect(over.success).toBe(false)
  })

  it('recusa mensagem vazia ou só de espaços', () => {
    expect(chatBodySchema.safeParse({ ...valid, message: '' }).success).toBe(false)
    expect(chatBodySchema.safeParse({ ...valid, message: '   \n\t ' }).success).toBe(false)
  })

  it('apara a mensagem antes de medir o tamanho', () => {
    const parsed = chatBodySchema.safeParse({ ...valid, message: `  ${'a'.repeat(1000)}  ` })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.message).toHaveLength(1000)
  })

  it.each(['', 'abc', '3f2b8c1e-5d4a-4e6b-9a7c', '../../etc/passwd', 123])(
    'recusa session_id que não é UUID (%s)',
    (session_id) => {
      expect(chatBodySchema.safeParse({ ...valid, session_id }).success).toBe(false)
    }
  )

  it('exige user_id UUID', () => {
    expect(chatBodySchema.safeParse({ message: valid.message, session_id: uuid }).success).toBe(false)
    expect(chatBodySchema.safeParse({ ...valid, user_id: 'anonimo' }).success).toBe(false)
  })

  it('recusa message que não é string', () => {
    expect(chatBodySchema.safeParse({ ...valid, message: { $ne: null } }).success).toBe(false)
    expect(chatBodySchema.safeParse({ ...valid, message: 42 }).success).toBe(false)
  })

  it('recusa corpo que nem é objeto', () => {
    expect(chatBodySchema.safeParse(null).success).toBe(false)
    expect(chatBodySchema.safeParse('texto').success).toBe(false)
  })
})

describe('feedbackBodySchema (POST /api/feedback)', () => {
  it('aceita run_id e util', () => {
    expect(feedbackBodySchema.safeParse({ run_id: 'a1b2c3d4-e5f6', util: true }).success).toBe(true)
  })

  it('recusa qualquer campo extra: o texto da pergunta nunca entra', () => {
    const withText = feedbackBodySchema.safeParse({
      run_id: 'a1b2c3d4-e5f6',
      util: false,
      question: 'qual o limite?'
    })
    expect(withText.success).toBe(false)
  })

  it('exige util booleano de verdade', () => {
    expect(feedbackBodySchema.safeParse({ run_id: 'a1b2c3d4-e5f6', util: 'true' }).success).toBe(false)
    expect(feedbackBodySchema.safeParse({ run_id: 'a1b2c3d4-e5f6' }).success).toBe(false)
  })

  it.each(['', 'curto', 'tem espaço no meio', 'x'.repeat(65), 'a/../b____']) (
    'recusa run_id fora do padrão (%s)',
    (run_id) => {
      expect(feedbackBodySchema.safeParse({ run_id, util: true }).success).toBe(false)
    }
  )
})
