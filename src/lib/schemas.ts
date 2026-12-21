import { z } from 'zod'

// Schemas de borda (puros, sem server-only): a rota e os testes usam os mesmos.

export const MAX_MESSAGE_LENGTH = 1000
// Corpo bruto aceito antes de qualquer parse (a mensagem tem no máximo 1000
// chars; o resto são UUIDs e chaves JSON).
export const MAX_BODY_BYTES = 8 * 1024

// `.trim()` roda antes do min/max: "   " é vazio e o limite vale sobre o texto
// já aparado. UUID estrito: `crypto.randomUUID()` (v4) passa.
export const chatBodySchema = z.object({
  message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  session_id: z.uuid(),
  user_id: z.uuid()
})
export type ChatBody = z.infer<typeof chatBodySchema>

// strictObject: qualquer campo a mais (por exemplo o texto da pergunta) é
// recusado, para o feedback nunca carregar conteúdo da conversa.
export const feedbackBodySchema = z.strictObject({
  run_id: z
    .string()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  util: z.boolean()
})
export type FeedbackBody = z.infer<typeof feedbackBodySchema>
