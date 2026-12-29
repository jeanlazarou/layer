import type { Scene } from '../scene'

/**
 * Type definitions for the Layer Visual Editor
 */

export interface Layer {
  id: string
  name: string
  enabled: boolean
  color: string
  locked?: boolean
  code: string
  /** Custom layers only: true when declared as @layer<impure>. */
  impure?: boolean
  /**
   * The layer's condition in @layers (`weight >= 10`, without `if`): when
   * enabled, it is active only while the condition holds. Not for core.
   */
  condition?: string
}

/** A value of a condition variable (plain data; the editor sets numbers, strings and booleans). */
export type VarValue = number | string | boolean

/** A variable the @layers conditions read (the CLI's -D), as the interpreter saw it. */
export interface ConditionVariable {
  name: string
  /** The literals the conditions compare it with, in source order. */
  values: VarValue[]
  /** The layers whose conditions read it. */
  layers: string[]
  /** The value given, or its default: the first of `values` (true when there are none). */
  value: VarValue
  /** True when no value was given. */
  default: boolean
  /** It takes whole numbers. */
  integer: boolean
}

/** Whether a layer's condition held. */
export interface ConditionState {
  layer: string
  active: boolean
  error?: string
}

/** The conditions evaluated over a grid of two variables (the condition pad). */
export interface ConditionGridResult {
  success: boolean
  /** The layers with a condition, in @layers order. */
  layers: string[]
  /** cells[row][col]: bit k set when layers[k] is on at (x.values[col], y.values[row]); -1 where a condition fails. */
  cells: number[][]
  errors: Issue[]
}

export type LayerId = string | 'main' | 'header'

export type BlendMode = 'override' | 'chain' | 'collect' | 'fallback'

/** The stack's blend configuration: a default plus per-function modes. */
export interface BlendSettings {
  mode: BlendMode
  perFunction: Record<string, BlendMode>
}

export const DEFAULT_BLEND: BlendSettings = { mode: 'override', perFunction: {} }

export const BLEND_MODES: { value: BlendMode; label: string; help: string }[] = [
  { value: 'override', label: 'Override', help: 'Top layer wins; call lower layers explicitly (core.f)' },
  { value: 'chain', label: 'Chain', help: 'Bottom layer runs first; each higher layer receives the previous result' },
  { value: 'collect', label: 'Collect', help: 'Every layer runs; results are returned as a list (top first)' },
  { value: 'fallback', label: 'Fallback', help: 'Try layers top-down; first result that is not None wins' },
]

/** Built-in layers have fixed purity: core and ui are pure, debug and data impure. */
export const BUILTIN_LAYERS = ['core', 'ui', 'debug', 'data'] as const

export function isBuiltinLayer(name: string): boolean {
  return (BUILTIN_LAYERS as readonly string[]).includes(name)
}

export function isLayerPure(layer: Pick<Layer, 'name' | 'impure'>): boolean {
  if (layer.name === 'core' || layer.name === 'ui') return true
  if (isBuiltinLayer(layer.name)) return false
  return !layer.impure
}

/** An error reported by the interpreter, located in the assembled program. */
export interface Issue {
  kind: 'lexer' | 'parser' | 'check' | 'runtime' | 'internal'
  line: number
  column: number
  message: string
  trace?: string
}

/** An issue mapped back to the layer (or main expression) it came from. */
export interface LocatedIssue extends Issue {
  /** Layer id, 'main', or null when the position is outside user code. */
  target: LayerId | null
  /** Line/column within the target's code (1-based). */
  targetLine: number
  targetColumn: number
}

/** What a preview run returned, in short: the value, or the error. */
export interface PreviewOutcome {
  text: string
  error?: boolean
}

export interface RunResult {
  success: boolean
  /** The value shown to the user; for 'ui' and 'app', the view as XML. */
  result: string
  kind: 'value' | 'ui' | 'app' | 'scene' | 'none'
  /** Scene only: the picture to draw. */
  scene?: Scene
  /** App only: the current model (plain data, JSON) and its Layer text. */
  model?: unknown
  modelText?: string
  logs: string[]
  errors: Issue[]
}

/** One state of a running app: the message that led to it and the result. */
export interface AppStep {
  /** undefined for the initial state. */
  msg?: unknown
  model: unknown
  modelText: string
  view: string
  /**
   * Consecutive messages from the same source (keystrokes in one input) are
   * merged into one history entry; this identifies the source.
   */
  group?: string
}

/** A running app: every state it went through, and the one on screen. */
export interface AppSession {
  steps: AppStep[]
  index: number
}

/** A layer-level name used by a definition or by the main expression. */
export interface Reference {
  name: string
  /** The layer named in core.f; absent for an unqualified name. */
  qualifier?: string
  /** Layers whose definitions answer it, top first; empty when undefined. */
  targets: string[]
  /** false when only used as a value, e.g. map(xs, double). */
  call: boolean
  count: number
  /** First use, in the assembled program. */
  line: number
  column: number
  /**
   * Every use, in source order: where the name starts, or the qualifier in
   * core.f. Columns count characters (code points), not UTF-16 units.
   */
  uses: { line: number; column: number }[]
}

/** One function defined by an active layer, with what its body refers to. */
export interface Definition {
  layer: string
  name: string
  params: string[]
  /** Position in the assembled program. */
  line: number
  column: number
  refs: Reference[]
}

export interface Description {
  blendMode: BlendMode
  /** Bottom of the stack first. */
  layers: { name: string; pure: boolean; defines: string[] }[]
  resolutions: { name: string; layers: string[]; mode: BlendMode }[]
  /** The call graph: definitions of the active layers, in source order. */
  definitions: Definition[]
  /** Names the main expression refers to. */
  main: Reference[]
}

export interface DescribeResult {
  success: boolean
  description?: Description
  /** The variables the @layers conditions read, and whether each condition held. */
  variables?: ConditionVariable[]
  conditions?: ConditionState[]
  errors: Issue[]
}

export interface SplitResult {
  success: boolean
  errors: Issue[]
  /** The comments at the top of the file. */
  header?: string
  enabledLayers?: string[]
  /** Layer name → its condition's text (`env == "dev"`). */
  conditions?: Record<string, string>
  declaredLayers?: string[]
  layers?: Record<string, string>
  purity?: Record<string, 'pure' | 'impure'>
  blendMode?: string
  blendModes?: Record<string, string>
  mainExpression?: string
}
