// Roda antes do `next build`: copia os relatórios de evals (JSON) para
// public/evals/, de onde a página /avaliacao os lê. Nunca derruba o build: sem
// fonte ou sem arquivos, a página mostra "nenhum relatório disponível".
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const source = process.env.EVALS_SOURCE_DIR
const target = resolve('public', 'evals')
mkdirSync(target, { recursive: true })

if (!source) {
  console.log('[copy-evals] EVALS_SOURCE_DIR não definido: mantendo o que já está em public/evals/')
  process.exit(0)
}

const dir = resolve(source)
if (!existsSync(dir)) {
  console.warn(`[copy-evals] pasta não encontrada: ${dir} (seguindo sem relatório)`)
  process.exit(0)
}

const files = readdirSync(dir).filter((name) => name.endsWith('.json'))
for (const name of files) copyFileSync(join(dir, name), join(target, name))
console.log(`[copy-evals] ${files.length} arquivo(s) copiado(s) de ${dir}`)
