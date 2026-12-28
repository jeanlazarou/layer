import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'vite'

const ID = 'virtual:player'
const entry = fileURLToPath(new URL('./src/player/page.ts', import.meta.url))

/**
 * `import player from 'virtual:player'`: the script of exported pages
 * (src/player/page.ts and what it imports) bundled into one string. The
 * editor puts it in the pages it exports.
 */
export function playerPlugin(): Plugin {
  return {
    name: 'layer-player',
    resolveId: id => (id === ID ? `\0${ID}` : undefined),
    async load(id) {
      if (id !== `\0${ID}`) return
      const result = await build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        build: { write: false, target: 'es2020', lib: { entry, formats: ['iife'], name: 'LayerPlayer' } },
      })
      const [output] = Array.isArray(result) ? result : [result]
      if (!('output' in output)) throw new Error('the player was not built')
      const [chunk] = output.output
      // `pnpm dev`: editing the player rebuilds it.
      for (const file of chunk.moduleIds) this.addWatchFile(file)
      return `export default ${JSON.stringify(chunk.code)}`
    },
  }
}
