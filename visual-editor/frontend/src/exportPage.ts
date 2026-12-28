// Export as a web page: one .html file with the interpreter, the player
// (src/player/) and the program. It works from the disk, without a network.
import player from 'virtual:player'
import css from './player/page.css?raw'
import { interpreterFiles, type Vars } from './wasm/layerWasm'

/** What the page is made from (JSON in the page, read by player/page.ts). */
export interface ExportedProgram {
  name: string
  /** The .layer file, hidden layers included: a picture can switch them on. */
  source: string
  vars: Vars
}

const MADE_WITH = 'Made with Layer. This page contains the interpreter: it works without a network.'

/** Script text must not contain what ends (or hides the end of) its element. */
const inScript = (code: string) => code.replace(/<(?=\/script|!--)/gi, '\\x3C')
const inHTML = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

async function gzipBase64(bytes: ArrayBuffer): Promise<string> {
  const packed = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))
  const blob = await new Response(packed).blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve((reader.result as string).replace(/^[^,]*,/, '')) // a data: URL
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/** `dark` is the background until the program has run: black for a picture. */
export async function exportPage(program: ExportedProgram, dark: boolean): Promise<string> {
  const { glue, wasm } = await interpreterFiles()
  return `<!DOCTYPE html>
<html lang="en"${dark ? ' class="scene"' : ''}>
<!-- ${MADE_WITH} -->
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${inHTML(program.name || 'Layer')}</title>
<style>
${css}</style>
</head>
<body>
<noscript>This page needs JavaScript.</noscript>
<div id="player"></div>
<script type="application/json" id="program">${JSON.stringify(program).replace(/</g, '\\u003c')}</script>
<script type="text/plain" id="interpreter">${await gzipBase64(wasm)}</script>
<script>
${inScript(glue)}</script>
<script>
${inScript(player)}</script>
</body>
</html>
`
}
