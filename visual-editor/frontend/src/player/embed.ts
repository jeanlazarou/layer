// The player as a library, for another app to show pictures (pnpm build:player):
// one module without dependencies, and the interpreter as a file the app loads.
// Its types must not refer to other files: they are published with it.
import '../../public/wasm_exec.js'
import { startInterpreter } from '../wasm/interpreter'
import { Picture } from './picture'
import { gunzip, prepare, readProgram, withData } from './run'

let started: Promise<void> | undefined

/** Start the interpreter with the content of layer.wasm.gz (or layer.wasm). Needed once per page. */
export function startLayer(interpreter: ArrayBuffer): Promise<void> {
  started ??= (async () => {
    const bytes = new Uint8Array(interpreter)
    // A server may have unpacked it on the way.
    const packed = bytes[0] === 0x1f && bytes[1] === 0x8b
    await startInterpreter(packed ? await gunzip(bytes) : interpreter)
  })().catch(error => {
    started = undefined
    throw error
  })
  return started
}

export interface PictureOptions {
  /**
   * Values that replace what the picture's functions of the same names return:
   * {lines: […]} for `fn lines() = …`. Those it doesn't have are ignored.
   */
  data?: Record<string, unknown>
  /** The time to show, in seconds. By default it runs by itself, and starts again after the picture's duration. */
  time?: () => number
  /** Told why frames fail (the last good one stays), and '' when they work again. */
  onProblem?: (problem: string) => void
}

export interface PlayingPicture {
  /** Go on with other data. */
  update(data: Record<string, unknown>): void
  /** Stop and leave the box. */
  stop(): void
}

/**
 * Play a .layer program that returns scene({…}), as large as fits in the box,
 * which must be positioned. startLayer must be done. Throws if the source can't
 * be read.
 */
export function playPicture(box: HTMLElement, source: string, options: PictureOptions = {}): PlayingPicture {
  const project = readProgram(source)
  const prepareWith = (data: Record<string, unknown>) => {
    const filled = withData(project, data)
    return prepare(filled.project, filled.project.layers, {}, filled.given)
  }
  let current = prepareWith(options.data ?? {})

  const frame = document.createElement('div')
  frame.style.cssText = 'position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; overflow: hidden;'
  box.append(frame)
  const picture = new Picture(frame, t => current.run({ t }), issues => options.onProblem?.(current.describe(issues)), options.time)

  return {
    update(data) {
      current = prepareWith(data)
    },
    stop() {
      picture.stop()
      frame.remove()
    },
  }
}
