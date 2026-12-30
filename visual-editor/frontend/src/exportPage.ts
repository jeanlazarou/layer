// Export as a web page: one .html file with the interpreter, the player
// (src/player/) and the program. It works from the disk, without a network.
// `layer export` makes the same page (layer-go/pkg/webpage).
import type { Vars } from './wasm/layerWasm'

/** What the page is made from (JSON in the page, read by player/page.ts). */
export interface ExportedProgram {
  name: string
  /** The .layer file, hidden layers included: a picture can switch them on. */
  source: string
  /** The values of condition variables. */
  vars: Vars
}

const inHTML = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

/** `dark` is the background until the program has run: black for a picture. */
export async function exportPage(program: ExportedProgram, dark: boolean): Promise<string> {
  const response = await fetch(`${import.meta.env.BASE_URL}page.html`) // pagePlugin.ts
  if (!response.ok) throw new Error(`could not fetch the page (${response.status})`)
  const marks: Record<string, string> = {
    '%LAYER_CLASS%': dark ? 'scene' : '',
    '%LAYER_TITLE%': inHTML(program.name || 'Layer'),
    '%LAYER_PROGRAM%': JSON.stringify(program).replace(/</g, '\\u003c'),
  }
  // In one pass: the program may contain the marks.
  return (await response.text()).replace(/%LAYER_[A-Z]+%/g, mark => marks[mark] ?? mark)
}
