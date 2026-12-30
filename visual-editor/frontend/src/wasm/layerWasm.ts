// Layer WASM module loader and typed interface.
//
// The Go module (layer-go/cmd/wasm) exports four functions that take source
// text and return JSON strings; this wrapper loads the module once and
// parses the results.
import { callInterpreter, completeRun, internalError, startInterpreter, type InterpreterFunction } from './interpreter'
import type { ConditionGridResult, DescribeResult, RunResult, SplitResult, VarValue } from '../types'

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
  const response = await fetch(asset('layer.wasm'))
  if (!response.ok) {
    throw new Error(`Could not fetch layer.wasm (${response.status}). Run layer-go/build-wasm.sh first.`)
  }
  await startInterpreter(await response.arrayBuffer())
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

async function call<T>(fn: InterpreterFunction, ...args: string[]): Promise<T> {
  try {
    await loadLayer()
  } catch (error) {
    return internalError(`Interpreter failed to load: ${error instanceof Error ? error.message : error}`) as T
  }
  return callInterpreter<T>(fn, ...args)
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
  return completeRun(await call<Partial<RunResult>>('executeLayer', source, ...(appState ? [JSON.stringify(appState)] : [])))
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
