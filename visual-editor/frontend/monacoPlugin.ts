import { cpSync, createReadStream, existsSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const VS = fileURLToPath(new URL('./node_modules/monaco-editor/min/vs', import.meta.url))
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf' }

/** Most of the size, and never loaded: the workers of other languages, and translations. */
const unused = (file: string) => /^(assets[\\/](ts|css|html|json)\.worker|nls\.messages\.[\w-]+\.js$)/.test(relative(VS, file))

/**
 * Serves Monaco's files as monaco/vs/, in dev and in the build (loaded by
 * CodeEditor.tsx). By default @monaco-editor/react fetches them from a public
 * CDN: the editor then doesn't start when that is slow or out of reach.
 */
export function monacoPlugin(): Plugin {
  let outDir = ''
  return {
    name: 'layer-monaco',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir)
    },
    configureServer(server) {
      server.middlewares.use('/monaco/vs', (req, res, next) => {
        const file = join(VS, decodeURIComponent((req.url ?? '').split('?')[0]))
        const type = TYPES[extname(file)]
        if (!file.startsWith(VS) || !type || !existsSync(file)) return next()
        res.setHeader('Content-Type', type)
        createReadStream(file).pipe(res)
      })
    },
    writeBundle() {
      cpSync(VS, join(outDir, 'monaco/vs'), { recursive: true, dereference: true, filter: file => !unused(file) })
    },
  }
}
