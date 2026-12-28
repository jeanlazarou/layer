import { drawScene, fitCanvas, type Scene } from '../scene'
import type { Issue, RunResult } from '../types'

/** A pause between two frames longer than this (a hidden tab) doesn't count. */
const LONGEST_GAP_S = 1

const inMilliseconds = (seconds: number) => Math.round(seconds * 1000) / 1000

/** Runs the program at a time, in seconds. */
export type Draw = (t: number) => RunResult

/**
 * Plays a program that returns scene({...}) in a box: one run per frame, as
 * the editor's Stage does. Whatever goes wrong, the last picture stays.
 */
export class Picture {
  playing = true
  private t = 0
  private last = 0
  private raf = 0
  private scene: Scene | null = null
  private problem = ''
  private readonly canvas = document.createElement('canvas')
  private readonly observer = new ResizeObserver(() => this.paint())

  /**
   * `onProblem` is told when frames start to fail, and when they work again (no
   * issues). With a `clock`, the time is what it says, in seconds.
   */
  constructor(
    private readonly box: HTMLElement,
    private draw: Draw,
    private readonly onProblem: (issues: Issue[]) => void,
    private readonly clock?: () => number,
  ) {
    if (clock) this.t = inMilliseconds(clock())
    this.canvas.setAttribute('role', 'img')
    box.append(this.canvas)
    this.observer.observe(box)
    this.report(this.show(draw))
    this.raf = requestAnimationFrame(this.frame)
  }

  /** Go on with another program, if it draws a picture now. Returns why it doesn't. */
  use(draw: Draw): Issue[] {
    const issues = this.show(draw)
    if (issues.length === 0) {
      this.draw = draw
      this.report([])
    }
    return issues
  }

  stop() {
    cancelAnimationFrame(this.raf)
    this.observer.disconnect()
    this.canvas.remove()
  }

  private readonly frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame)
    const elapsed = (now - this.last) / 1000
    this.last = now
    if (!this.playing) return
    if (this.clock) this.t = inMilliseconds(this.clock())
    else if (elapsed < LONGEST_GAP_S) this.t = inMilliseconds((this.t + elapsed) % (this.scene?.duration ?? Infinity))
    this.report(this.show(this.draw))
  }

  private show(draw: Draw): Issue[] {
    const res = draw(this.t)
    if (!res.success) return res.errors
    if (!res.scene) return [{ kind: 'runtime', line: 0, column: 0, message: 'the program does not return a picture' }]
    this.scene = res.scene
    this.paint()
    return []
  }

  private report(issues: Issue[]) {
    const problem = JSON.stringify(issues)
    if (problem === (this.problem || '[]')) return
    this.problem = problem
    this.onProblem(issues)
  }

  private paint() {
    if (!this.scene) return
    fitCanvas(this.canvas, this.scene, this.box.clientWidth, this.box.clientHeight)
    drawScene(this.canvas, this.scene)
    this.canvas.setAttribute('aria-label', `Picture of ${this.scene.shapes.length} shapes`)
  }
}
