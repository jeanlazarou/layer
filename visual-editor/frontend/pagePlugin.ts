// The page that exported programs are put in: one .html with the interpreter
// and the player (src/player/page.ts), complete but for the program. The
// editor fetches it as page.html (src/exportPage.ts); `pnpm build:page` writes
// the copy inside the layer command (layer-go/pkg/webpage). Both only replace
// its %LAYER_…% marks, so an exported page is the same wherever it is made.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build, type Plugin } from 'vite'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
const COPY = path('../../layer-go/pkg/webpage/page.html')
const MARKS = ['%LAYER_CLASS%', '%LAYER_TITLE%', '%LAYER_PROGRAM%']

/** The player, bundled into one script. */
async function playerScript(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    build: { write: false, target: 'es2020', lib: { entry: path('./src/player/page.ts'), formats: ['iife'], name: 'LayerPlayer' } },
  })
  const [output] = Array.isArray(result) ? result : [result]
  if (!('output' in output)) throw new Error('the player was not built')
  return output.output[0].code
}

/** Script text must not contain what ends (or hides the end of) its element. */
const inScript = (code: string) => code.replace(/<(?=\/script|!--)/gi, '\\x3C')

export async function buildPage(): Promise<string> {
  const interpreter = gzipSync(readFileSync(path('./public/layer.wasm')), { level: 9 }).toString('base64')
  const page = `<!DOCTYPE html>
<html lang="en" class="%LAYER_CLASS%">
<!-- Made with Layer. This page contains the interpreter: it works without a network. -->
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>%LAYER_TITLE%</title>
<style>
${readFileSync(path('./src/player/page.css'), 'utf8')}</style>
</head>
<body>
<noscript>This page needs JavaScript.</noscript>
<div id="player"></div>
<script type="application/json" id="program">%LAYER_PROGRAM%</script>
<script type="text/plain" id="interpreter">${interpreter}</script>
<script id="runtime">
${inScript(readFileSync(path('./public/wasm_exec.js'), 'utf8'))}</script>
<script>
${inScript(await playerScript())}</script>
</body>
</html>
`
  for (const mark of MARKS) if (page.split(mark).length !== 2) throw new Error(`the page must contain ${mark} once`)
  return page
}

/** Serves the page as page.html: built at each request in dev, once in the build. */
export function pagePlugin(): Plugin {
  return {
    name: 'layer-page',
    configureServer(server) {
      server.middlewares.use('/page.html', (_req, res, next) => {
        buildPage().then(page => {
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(page)
        }, next)
      })
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'page.html', source: await buildPage() })
    },
  }
}

// pnpm build:page writes the command's copy; with --check, it only compares it.
// The interpreter is left out then: a rebuilt one differs (a Go test compares it
// with public/layer.wasm instead).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const page = await buildPage()
  if (process.argv.includes('--check')) {
    const own = (html: string) => html.replace(/(<script type="text\/plain" id="interpreter">).*?<\/script>\s*<script id="runtime">.*?<\/script>/s, '$1')
    if (own(readFileSync(COPY, 'utf8')) !== own(page)) {
      console.error('layer-go/pkg/webpage/page.html is older than the player. Run: pnpm build:page')
      process.exit(1)
    }
  } else {
    writeFileSync(COPY, page)
    console.log(`${(page.length / 1e6).toFixed(1)} MB → layer-go/pkg/webpage/page.html`)
  }
}
