// Editing the program from the graph: re-patching a reference (f ↔ core.f
// ↔ debug.f), adding a pass-through definition to a layer, and wrapping a
// definition in a new layer. Re-patching edits are
// computed from the use positions of the program's description, and every
// position is checked against the source first: if the code no longer reads
// what the description says, nothing changes.
import { colorFor, locateIssue, type Program } from './program'
import { BUILTIN_LAYERS, isBuiltinLayer, isLayerPure, type Layer, type LayerId, type Reference } from './types'

/** The code the editor holds. */
export interface Code {
  layers: Layer[]
  mainCode: string
}

export type Outcome = { ok: true; code: Code } | { ok: false; error: string }

const STALE = 'The code changed since the graph was drawn: try again.'
const IDENT_CHAR = /[\p{L}\p{N}_]/u

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The UTF-16 index of a 1-based column counted in code points (as the interpreter counts). */
function utf16Index(line: string, column: number): number {
  let index = 0
  let n = 1
  for (const ch of line) {
    if (n === column) return index
    index += ch.length
    n++
  }
  return n === column ? index : -1
}

interface Edit {
  line: number // 1-based, in the target's code
  start: number // 0-based UTF-16 index
  end: number
  text: string
}

function applyEdits(code: string, edits: Edit[]): string {
  const lines = code.split('\n')
  // Later positions first, so earlier ones stay valid.
  for (const e of [...edits].sort((a, b) => b.line - a.line || b.start - a.start)) {
    const line = lines[e.line - 1]
    lines[e.line - 1] = line.slice(0, e.start) + e.text + line.slice(e.end)
  }
  return lines.join('\n')
}

function withEdits(code: Code, edits: Map<LayerId, Edit[]>): Code {
  const mainEdits = edits.get('main')
  const touched = [...edits.keys()].some(id => id !== 'main')
  return {
    layers: touched ? code.layers.map(l => (edits.has(l.id) ? { ...l, code: applyEdits(l.code, edits.get(l.id)!) } : l)) : code.layers,
    mainCode: mainEdits ? applyEdits(code.mainCode, mainEdits) : code.mainCode,
  }
}

/**
 * Point every use of `ref` at `to`: a layer (`to.f`, that layer's definition)
 * or null (`f`, resolved through the stack). `program` must be the program
 * the reference was described from.
 */
export function repatchReference(program: Program, code: Code, ref: Reference, to: string | null): Outcome {
  if ((ref.qualifier ?? null) === to) return { ok: false, error: 'Nothing to change.' }
  const lines = program.source.split('\n')
  const written = ref.qualifier ? new RegExp(`^${escape(ref.qualifier)}\\s*\\.\\s*${escape(ref.name)}`, 'u') : new RegExp(`^${escape(ref.name)}`, 'u')
  const text = to ? `${to}.${ref.name}` : ref.name
  const edits = new Map<LayerId, Edit[]>()

  for (const use of ref.uses) {
    const line = lines[use.line - 1]
    const start = line === undefined ? -1 : utf16Index(line, use.column)
    if (start < 0) return { ok: false, error: STALE }
    const found = written.exec(line.slice(start))
    const before = line[start - 1] ?? ''
    const after = found ? line.slice(start + found[0].length).match(/^./u)?.[0] ?? '' : ''
    if (!found || IDENT_CHAR.test(before) || before === '.' || IDENT_CHAR.test(after)) return { ok: false, error: STALE }

    const at = locateIssue({ kind: 'check', line: use.line, column: start + 1, message: '' }, program)
    if (!at.target) return { ok: false, error: STALE }
    const list = edits.get(at.target) ?? []
    list.push({ line: at.targetLine, start: at.targetColumn - 1, end: at.targetColumn - 1 + found[0].length, text })
    edits.set(at.target, list)
  }
  if (edits.size === 0) return { ok: false, error: STALE }
  return { ok: true, code: withEdits(code, edits) }
}

/** `fn f(x, y) = core.f(x, y)`: the same behavior, ready to be changed. */
export function passThrough(name: string, params: string[], lower: string): string {
  const args = params.join(', ')
  return `fn ${name}(${args}) = ${lower}.${name}(${args})`
}

/**
 * A new layer just above `layerId` holding `fn name(…) = layer.name(…)`. Put
 * above the definition that answers the name, it answers in its place and
 * does the same until edited: a place to change the function in. It is
 * impure when the wrapped layer is, since a pure layer can't call an impure
 * one.
 */
export function wrapInLayer(code: Code, layerId: LayerId, name: string, params: string[]): Outcome & { layerName?: string } {
  const at = code.layers.findIndex(l => l.id === layerId)
  if (at < 0) return { ok: false, error: 'That layer is gone.' }
  const wrapped = code.layers[at]
  const taken = new Set([...code.layers.map(l => l.name), ...BUILTIN_LAYERS, 'main'])
  let layerName = `wrap_${name}`
  for (let n = 2; taken.has(layerName); n++) layerName = `wrap_${name}_${n}`
  const custom = code.layers.filter(l => !isBuiltinLayer(l.name)).length
  const layer: Layer = {
    id: `custom_${layerName}_${Date.now()}`,
    name: layerName,
    enabled: true,
    color: colorFor(layerName, custom),
    code: `${passThrough(name, params, wrapped.name)}\n`,
    impure: isLayerPure(wrapped) ? undefined : true,
  }
  // The editor's order is top first: just above is just before.
  return { ok: true, code: { ...code, layers: [...code.layers.slice(0, at), layer, ...code.layers.slice(at)] }, layerName }
}

/** Append a definition to a layer's code, after a blank line. */
export function addDefinition(code: Code, layerId: LayerId, definition: string): Outcome {
  if (!code.layers.some(l => l.id === layerId)) return { ok: false, error: 'That layer is gone.' }
  const append = (text: string) => {
    const body = text.replace(/\s+$/, '')
    return `${body}${body ? '\n\n' : ''}${definition}\n`
  }
  return { ok: true, code: { ...code, layers: code.layers.map(l => (l.id === layerId ? { ...l, code: append(l.code) } : l)) } }
}
