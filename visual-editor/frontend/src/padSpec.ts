// An xy_pad's props, and where its values are on the pad. Drawn by XYPad in
// the editor and by player/view.ts in exported pages.

export interface PadSpec {
  x: number
  y: number
  xRange: [number, number]
  yRange: [number, number]
  xStep: number
  yStep: number
  xLabel: string
  yLabel: string
  label?: string
  tag?: string
}

export const W = 260
export const H = 170
/** The point reaches the ends of a range this far from the pad's edges. */
const INSET = 10
export const ACCENT = '#ff5c00'
export const CYAN = '#00d8ff'

function parseRange(raw: string | undefined): [number, number] | null {
  try {
    const r: unknown = JSON.parse(raw ?? '')
    return Array.isArray(r) && r.length === 2 && r.every(n => typeof n === 'number') && r[0] < r[1] ? [r[0], r[1]] : null
  } catch {
    return null
  }
}

/** The pad's props as rendered by the interpreter (complete: it fills in the defaults). */
export function parseSpec(props: Record<string, string>): PadSpec | null {
  const x = Number(props.x)
  const y = Number(props.y)
  const xRange = parseRange(props.x_range)
  const yRange = parseRange(props.y_range)
  const xStep = Number(props.x_step)
  const yStep = Number(props.y_step)
  if (!Number.isFinite(x) || !Number.isFinite(y) || !xRange || !yRange || !(xStep > 0) || !(yStep > 0)) return null
  let tag: string | undefined
  try {
    const t: unknown = JSON.parse(props.on_change ?? '')
    if (typeof t === 'string') tag = t
  } catch {
    // no handler: a static pad
  }
  return { x, y, xRange, yRange, xStep, yStep, xLabel: props.x_label ?? 'x', yLabel: props.y_label ?? 'y', label: props.label, tag }
}

/** v rounded to a multiple of step (from the range's start), without floating-point noise. */
function snap(v: number, [lo, hi]: [number, number], step: number): number {
  const decimals = Math.min(10, Math.max(0, -Math.floor(Math.log10(step)) + 1))
  const n = lo + Math.round((v - lo) / step) * step
  return Number(Math.min(hi, Math.max(lo, n)).toFixed(decimals))
}

const clamp01 = (t: number) => Math.min(1, Math.max(0, t))
export const toX = (v: number, [lo, hi]: [number, number]) => INSET + clamp01((v - lo) / (hi - lo)) * (W - 2 * INSET)
export const toY = (v: number, [lo, hi]: [number, number]) => H - INSET - clamp01((v - lo) / (hi - lo)) * (H - 2 * INSET)

/** The values under the pointer, in a pad drawn in `box`. */
export function valuesIn({ xRange, yRange, xStep, yStep }: PadSpec, box: DOMRect, pointer: { clientX: number; clientY: number }): [number, number] {
  const tx = clamp01((pointer.clientX - box.left - INSET) / (box.width - 2 * INSET))
  const ty = clamp01((box.bottom - INSET - pointer.clientY) / (box.height - 2 * INSET))
  return [snap(xRange[0] + tx * (xRange[1] - xRange[0]), xRange, xStep), snap(yRange[0] + ty * (yRange[1] - yRange[0]), yRange, yStep)]
}

/** The values after an arrow key (Shift: ten steps), null for other keys. */
export function stepped({ x, y, xRange, yRange, xStep, yStep }: PadSpec, key: { key: string; shiftKey: boolean }): [number, number] | null {
  const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, [number, number]>)[key.key]
  if (!dir) return null
  const times = key.shiftKey ? 10 : 1
  return [snap(x + dir[0] * times * xStep, xRange, xStep), snap(y + dir[1] * times * yStep, yRange, yStep)]
}
