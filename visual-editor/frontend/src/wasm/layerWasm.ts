// Layer WASM module loader and typed interface.
//
// The Go module (layer-go/cmd/wasm) exports four functions that take source
// text and return JSON strings; this wrapper loads the module once and
// parses the results.
import './browserFileSystem'
import type { ConditionGridResult, DescribeResult, RunResult, SplitResult, VarValue } from '../types'

declare global {
  interface Window {
    // Provided by wasm_exec.js
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Go: any
    executeLayer?: (source: string, appStateJSON?: string) => string
    describeLayer?: (source: string, optionsJSON?: string) => string
    conditionGrid?: (source: string, gridJSON: string) => string
    parseLayerFile?: (source: string) => string
  }
}

// Respect Vite's base path so the editor works when deployed under a
// sub-path (e.g. GitHub Pages at /layer/).
const asset = (name: string) => `${import.meta.env.BASE_URL}${name}`

let loading: Promise<void> | null = null

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.onload = () => resolve()
    script.onerror = () => reject(new Error(`Failed to load script: ${src}`))
    document.head.appendChild(script)
  })
}

async function loadWasm(): Promise<void> {
  await loadScript(asset('wasm_exec.js'))
  const go = new window.Go()
  const response = await fetch(asset('layer.wasm'))
  if (!response.ok) {
    throw new Error(`Could not fetch layer.wasm (${response.status}). Run layer-go/build-wasm.sh first.`)
  }
  // instantiate (not instantiateStreaming): works even when a static host
  // serves .wasm with the wrong MIME type.
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), go.importObject)
  // go.run resolves only when the Go program exits, which it never does.
  void go.run(instance)
}

/** Load the interpreter (idempotent). */
export function loadLayer(): Promise<void> {
  if (!loading) {
    loading = loadWasm().catch((error) => {
      loading = null
      throw error
    })
  }
  return loading
}

function internalError(message: string) {
  return { success: false, errors: [{ kind: 'internal' as const, line: 0, column: 0, message }] }
}

async function call<T>(fn: 'executeLayer' | 'describeLayer' | 'conditionGrid' | 'parseLayerFile', ...args: string[]): Promise<T> {
  try {
    await loadLayer()
  } catch (error) {
    return internalError(`Interpreter failed to load: ${error instanceof Error ? error.message : error}`) as T
  }
  const exported = window[fn] as ((...a: string[]) => string) | undefined
  if (!exported) {
    return internalError(`${fn} is not available — the interpreter may have crashed; reload the page`) as T
  }
  try {
    return JSON.parse(exported(...args)) as T
  } catch (error) {
    return internalError(`${fn} failed: ${error instanceof Error ? error.message : error}`) as T
  }
}

/** The variables @layers conditions read (the CLI's -D); the ones not given start at their default. */
export type Vars = Record<string, VarValue>

/**
 * Run a program. For an app (main expression `app({...})`), `appState`
 * continues from a model and applies messages; without it the app starts
 * from its init. Models and messages are plain data passed as JSON, never
 * spliced into source text. `preview` runs it without lasting effects (the
 * data layer's store is put back, file writes fail): for showing what a
 * change would do.
 */
export async function runProgram(source: string, appState?: { model?: unknown; messages?: unknown[]; preview?: boolean; vars?: Vars }): Promise<RunResult> {
  const result = await call<Partial<RunResult>>('executeLayer', source, ...(appState ? [JSON.stringify(appState)] : []))
  return { success: false, errors: [], result: '', kind: 'none', logs: [], ...result }
}

/** Load a program without running it and describe its layer stack. */
export function describeProgram(source: string, vars?: Vars): Promise<DescribeResult> {
  return call<DescribeResult>('describeLayer', source, JSON.stringify({ vars: vars ?? {} }))
}

/** Which conditional layers are on at each point of a grid over two variables (runs no layer code). */
export async function conditionGrid(
  source: string,
  grid: { vars: Vars; x: { name: string; values: VarValue[] }; y: { name: string; values: VarValue[] } },
): Promise<ConditionGridResult> {
  const result = await call<Partial<ConditionGridResult>>('conditionGrid', source, JSON.stringify(grid))
  return { success: false, layers: [], cells: [], errors: [], ...result }
}

/** Split a .layer file into its layers, blend mode, and main expression. */
export function splitLayerFile(source: string): Promise<SplitResult> {
  return call<SplitResult>('parseLayerFile', source)
}
