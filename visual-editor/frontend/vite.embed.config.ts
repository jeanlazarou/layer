import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import ts from 'typescript'
import { defineConfig } from 'vite'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
const entry = path('./src/player/embed.ts')

// The player for other apps (src/player/embed.ts), in dist-player/: the module,
// its types and the interpreter. Not minified: apps keep a copy, to be read.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist-player',
    target: 'es2020',
    minify: false,
    lib: { entry, formats: ['es'], fileName: () => 'layer-player.js' },
  },
  plugins: [
    {
      name: 'layer-player-files',
      writeBundle() {
        const { outputText } = ts.transpileDeclaration(readFileSync(entry, 'utf8'), { compilerOptions: {} })
        writeFileSync(path('./dist-player/layer-player.d.ts'), outputText.replace(/^import .*\n/gm, ''))
        writeFileSync(path('./dist-player/layer.wasm.gz'), gzipSync(readFileSync(path('./public/layer.wasm')), { level: 9 }))
      },
    },
  ],
})
