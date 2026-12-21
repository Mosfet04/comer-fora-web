// Adaptado de Mosfet04/playgroundOrquestrador (MIT, Copyright (c) 2025 Agno).
// Mantido: sanitize + rehypeRawToText + SafeLink/ImageLink (a parte de
// segurança). Removido: modo inline e o mapa de estilos do design system do
// playground; o visual vem do `prose` do @tailwindcss/typography.
import { type FC } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeSanitize, { defaultSchema, type Options } from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'

import { cn } from '@/lib/utils'

import { ImageLink, SafeLink } from './SafeLink'
import { rehypeRawToText } from './rehypeRawToText'
import type { MarkdownRendererProps } from './types'

// HTML cru do agente vira texto (rehypeRawToText) antes do sanitize, que só vê
// o que o markdown gera. `href` fica só em http(s)/mailto; quem decide o que
// vira link é o SafeLink (src/lib/safeUrl.ts).
const schema: Options = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: ['http', 'https', 'mailto']
  }
}

const components: Components = {
  a: SafeLink,
  img: ImageLink,
  // Tabela larga rola na horizontal em vez de estourar a tela no celular.
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  )
}

const MarkdownRenderer: FC<MarkdownRendererProps> = ({ children, classname }) => (
  <ReactMarkdown
    className={cn(
      'prose prose-sm max-w-none break-words prose-p:my-2 prose-li:my-0.5 prose-a:text-brand',
      // O typography desenha crases em volta do `code` inline; o doc_id já está em destaque.
      'prose-code:before:content-none prose-code:after:content-none',
      classname
    )}
    components={components}
    remarkPlugins={[remarkGfm]}
    rehypePlugins={[rehypeRawToText, [rehypeSanitize, schema]]}
  >
    {children}
  </ReactMarkdown>
)

export default MarkdownRenderer
