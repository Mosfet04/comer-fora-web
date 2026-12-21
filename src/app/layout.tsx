import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'

import './globals.css'

export const metadata: Metadata = {
  title: 'Copiloto do Parceiro · iFood Comer Fora',
  description:
    'Protótipo de case técnico: tira dúvidas de restaurantes sobre o Comer Fora. Dados e regras fictícios.',
  // Protótipo com regras fictícias: não faz sentido aparecer em buscadores.
  robots: { index: false, follow: false }
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  )
}
