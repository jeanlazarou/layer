// Assembling editor state into a Layer program, mapping interpreter errors
// back to the layer they came from, and turning a split .layer file back
// into editor layers.
import type { BlendMode, BlendSettings, Issue, Layer, LayerId, LocatedIssue, SplitResult } from './types'
import { BLEND_MODES, isBuiltinLayer } from './types'

export const LAYER_COLORS: Record<string, string> = {
  core: '#4caf50',
  ui: '#2196f3',
  debug: '#ff9800',
  data: '#9c27b0',
}

const CUSTOM_COLORS = ['#f44336', '#009688', '#e91e63', '#3f51b5', '#795548', '#00bcd4', '#afb42b', '#607d8b']

export function colorFor(name: string, index = 0): string {
  return LAYER_COLORS[name] ?? CUSTOM_COLORS[index % CUSTOM_COLORS.length]
}

/** Where one layer's (or the main expression's) code sits in a program. */
interface Segment {
  target: LayerId
  /** 1-based line of the first line of the target's code. */
  firstLine: number
  lineCount: number
  /** Columns of indentation added in front of every line. */
  indent: number
}

export interface Program {
  source: string
  segments: Segment[]
  /** It draws with scene({...}), so it gets the time as the variable t. */
  usesScene: boolean
}

interface BuildOptions {
  /**
   * Also emit disabled layers as @layer blocks. They are not listed in
   * @layers, so they stay inactive — this only preserves their code (Save).
   */
  includeDisabled?: boolean
  /** Indent layer bodies (for readable saved files). */
  indent?: number
  header?: string[]
}

/**
 * Keep core at the bottom of the stack: the interpreter always places core
 * first, whatever its position in @layers, so the editor must not suggest
 * otherwise.
 */
export function normalizeOrder(layers: Layer[]): Layer[] {
  const core = layers.filter(l => l.name === 'core')
  return [...layers.filter(l => l.name !== 'core'), ...core]
}

/** Names of the functions a piece of layer code defines. */
export function definedFunctions(code: string): Set<string> {
  const names = new Set<string>()
  for (const m of code.matchAll(/\bfn\s+(\w+)\s*\(/g)) names.add(m[1])
  return names
}

/** The layers worth switching while a picture plays, on the keys 1 to 9. */
export function switchableLayers(layers: Layer[]): Layer[] {
  return layers.filter(l => l.name !== 'core' && definedFunctions(l.code).size > 0)
}

const isBlendMode = (m: unknown): m is BlendMode => BLEND_MODES.some(b => b.value === m)

/**
 * The `blend: ...` clause of @layers. Per-function entries are emitted only
 * for functions the included layers define, so hiding the only layer that
 * defines a function never produces an "unknown function" check error.
 */
function blendClause(blend: BlendSettings, included: Layer[]): string {
  const defined = new Set(included.flatMap(l => [...definedFunctions(l.code)]))
  const entries = Object.entries(blend.perFunction).filter(([name]) => defined.has(name))
  if (entries.length === 0) return blend.mode === 'override' ? '' : ` blend: ${blend.mode}`
  const parts = [...(blend.mode !== 'override' ? [`_: ${blend.mode}`] : []), ...entries.map(([name, mode]) => `${name}: ${mode}`)]
  return ` blend: {${parts.join(', ')}}`
}

/**
 * The names the enabled layers' conditions mention (strings left out): the
 * condition variables worth passing to a run. A variable set for a condition
 * since removed is not passed, so code can't read it (as without -D).
 */
export function conditionNames(layers: Layer[]): Set<string> {
  const names = new Set<string>()
  for (const l of layers) {
    if (!l.enabled || !l.condition || l.name === 'core') continue
    const code = l.condition.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '')
    for (const m of code.matchAll(/[A-Za-z_]\w*/g)) names.add(m[0])
  }
  return names
}

/** A layer's entry in @layers: its name, and its condition (on one line). */
function layerEntry(layer: Layer): string {
  const condition = layer.name !== 'core' ? layer.condition?.replace(/\s*\n\s*/g, ' ').trim() : ''
  return condition ? `${layer.name} if ${condition}` : layer.name
}

/** Assemble editor layers (top of the stack first) into a program. */
export function buildProgram(layers: Layer[], mainCode: string, blend: BlendSettings, opts: BuildOptions = {}): Program {
  const indent = opts.indent ?? 0
  const pad = ' '.repeat(indent)
  const lines: string[] = [...(opts.header ?? [])]
  const segments: Segment[] = []

  const bottomUp = [...layers].reverse()
  const enabled = bottomUp.filter(l => l.enabled)
  const included = opts.includeDisabled ? bottomUp : enabled
  lines.push(`@layers [${enabled.map(layerEntry).join(', ')}]${blendClause(blend, included)}`, '')

  for (const layer of included) {
    const annotation = !isBuiltinLayer(layer.name) && layer.impure ? '<impure>' : ''
    lines.push(`@layer${annotation} ${layer.name} {`)
    const code = layer.code.split('\n')
    segments.push({ target: layer.id, firstLine: lines.length + 1, lineCount: code.length, indent })
    lines.push(...code.map(line => (line ? pad + line : line)))
    lines.push('}', '')
  }

  const main = mainCode.split('\n')
  segments.push({ target: 'main', firstLine: lines.length + 1, lineCount: main.length, indent: 0 })
  lines.push(...main)

  const code = [...included.map(l => l.code), mainCode].join('\n').replace(/#.*$/gm, '')
  return { source: lines.join('\n'), segments, usesScene: /\bscene\s*\(/.test(code) }
}

/** Map an issue's program position back to the layer it belongs to. */
export function locateIssue(issue: Issue, program: Program): LocatedIssue {
  for (const seg of program.segments) {
    if (issue.line >= seg.firstLine && issue.line < seg.firstLine + seg.lineCount) {
      return {
        ...issue,
        target: seg.target,
        targetLine: issue.line - seg.firstLine + 1,
        targetColumn: Math.max(1, issue.column - seg.indent),
      }
    }
  }
  return { ...issue, target: null, targetLine: issue.line, targetColumn: issue.column }
}

export function describeLocation(issue: LocatedIssue, layers: Layer[]): string {
  if (issue.target === null) return issue.line > 0 ? `line ${issue.line}` : ''
  const name = issue.target === 'main' ? 'main' : layers.find(l => l.id === issue.target)?.name ?? '?'
  return `${name}:${issue.targetLine}:${issue.targetColumn}`
}

/** The header of a file saved without one of its own. */
const SAVED_BY = '# Layer program — saved by the Layer Visual Editor'

/**
 * Serialize the whole editor state as a .layer file. The header is free text
 * in the editor: lines that aren't comments become comments.
 */
export function serializeProject(layers: Layer[], mainCode: string, blend: BlendSettings, header: string): string {
  const comments = header.trim() ? header.trimEnd().split('\n').map(l => (!l.trim() || l.trimStart().startsWith('#') ? l : `# ${l}`)) : [SAVED_BY]
  const trimmed = layers.map(l => ({ ...l, code: l.code.trimEnd() }))
  return buildProgram(trimmed, mainCode, blend, {
    includeDisabled: true,
    indent: 4,
    header: [...comments, ''],
  }).source + '\n'
}

export interface Project {
  layers: Layer[]
  mainCode: string
  blend: BlendSettings
  /** The comments at the top of the file. */
  header: string
}

/**
 * Turn a split .layer file into editor layers. Order (top first): active
 * layers as listed in @layers, then declared-but-inactive layers, then the
 * built-in layers the file doesn't mention (disabled), with core last.
 */
export function projectFromSplit(split: SplitResult): Project {
  const enabled = split.enabledLayers ?? []
  const declared = split.declaredLayers ?? []
  const code = split.layers ?? {}
  const purity = split.purity ?? {}
  const conditions = split.conditions ?? {}

  const ordered: string[] = []
  const add = (name: string) => {
    if (!ordered.includes(name)) ordered.push(name)
  }
  ;[...enabled].reverse().forEach(add)
  ;[...declared].reverse().forEach(add)
  ;['debug', 'ui', 'data', 'core'].forEach(add)

  let customIndex = 0
  const layers: Layer[] = ordered.map(name => ({
    id: isBuiltinLayer(name) ? name : `custom_${name}`,
    name,
    enabled: name === 'core' || enabled.includes(name),
    color: colorFor(name, isBuiltinLayer(name) ? 0 : customIndex++),
    locked: name === 'core',
    code: code[name] ?? `# ${name} layer\n`,
    impure: purity[name] === 'impure' ? true : undefined,
    condition: name !== 'core' ? conditions[name] : undefined,
  }))

  const perFunction: Record<string, BlendMode> = {}
  for (const [name, mode] of Object.entries(split.blendModes ?? {})) if (isBlendMode(mode)) perFunction[name] = mode
  const blend: BlendSettings = { mode: isBlendMode(split.blendMode) ? split.blendMode : 'override', perFunction }
  return { layers: normalizeOrder(layers), mainCode: split.mainExpression ?? '', blend, header: !split.header || split.header === SAVED_BY ? '' : split.header }
}
