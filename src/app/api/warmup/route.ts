import { NextResponse, after, type NextRequest } from 'next/server'

import { isCrossSite } from '@/lib/request'
import { warmUp } from '@/server/warmup'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// O trabalho em `after` conta neste prazo: Redis (3 s) + aquecimento (60 s), com folga.
export const maxDuration = 90

// POST /api/warmup: a página chama uma vez ao abrir, para os containers ligarem enquanto a pessoa
// escreve. Responde na hora; o resultado só vai para o log.
export async function POST(request: NextRequest) {
  const headers = { 'Cache-Control': 'no-store' }
  if (isCrossSite(request.headers)) return NextResponse.json({ error: 'forbidden' }, { status: 403, headers })
  after(() => warmUp())
  return new NextResponse(null, { status: 202, headers })
}
