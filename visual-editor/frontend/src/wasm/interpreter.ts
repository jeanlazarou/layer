// The interpreter once its files are there: starting the Go module and calling
// what it exports (layer-go/cmd/wasm). Shared by the editor (layerWasm.ts,
// which fetches the files) and the player (exported pages contain them).
import './browserFileSystem'
import type { RunResult } from '../types'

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

export type InterpreterFunction = 'executeLayer' | 'describeLayer' | 'conditionGrid' | 'parseLayerFile'

/** Start the Go module. wasm_exec.js must have run. */
export async function startInterpreter(wasm: ArrayBuffer): Promise<void> {
  const go = new window.Go()
  // instantiate (not instantiateStreaming): works even when a static host
  // serves .wasm with the wrong MIME type.
  const { instance } = await WebAssembly.instantiate(wasm, go.importObject)
  // go.run resolves only when the Go program exits, which it never does.
  void go.run(instance)
}

export function internalError(message: string) {
  return { success: false, errors: [{ kind: 'internal' as const, line: 0, column: 0, message }] }
}

/** Call an exported function: they take text and return JSON. */
export function callInterpreter<T>(fn: InterpreterFunction, ...args: string[]): T {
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

/** A run's result with every field. */
export function completeRun(result: Partial<RunResult>): RunResult {
  return { success: false, errors: [], result: '', kind: 'none', logs: [], ...result }
}
