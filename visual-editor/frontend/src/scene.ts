// Pictures: what scene({shapes: [...]}) returns, and drawing it on a canvas.
// The interpreter checks the data (layer-go/pkg/interpreter/scene.go): every
// shape has every field, and all but `shape` and `text` are numbers.

interface ShapeBase {
  /** The centre (a line's start); (0, 0) is the middle of the scene, y grows downwards. */
  x: number
  y: number
  hue: number
  sat: number
  light: number
  alpha: number
  /** Radians. */
  rotate: number
  scale: number
  glow: number
}

export type Shape = ShapeBase &
  (
    | { shape: 'circle'; size: number }
    | { shape: 'rect'; width: number; height: number }
    | { shape: 'line'; dx: number; dy: number; thickness: number }
    | { shape: 'label'; text: string; size: number }
  )

export interface Scene {
  width: number
  height: number
  /** Seconds before `t` starts again from 0. */
  duration: number
  background: { hue: number; sat: number; light: number }
  /** In drawing order: the last one is on top. */
  shapes: Shape[]
}

const hsl = (c: { hue: number; sat: number; light: number }) => `hsl(${c.hue} ${c.sat}% ${c.light}%)`

/** Draw a scene on the whole canvas, which should have the scene's proportions. */
export function drawScene(canvas: HTMLCanvasElement, scene: Scene): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const unit = canvas.width / scene.width
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.shadowBlur = 0
  ctx.fillStyle = hsl(scene.background)
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineCap = 'round'

  for (const s of scene.shapes) {
    const alpha = Math.min(1, Math.max(0, s.alpha)) // out of range, the canvas would ignore it
    if (alpha === 0 || s.scale === 0) continue
    const color = hsl(s)
    const k = unit * s.scale
    const cos = Math.cos(s.rotate) * k
    const sin = Math.sin(s.rotate) * k
    ctx.setTransform(cos, sin, -sin, cos, canvas.width / 2 + s.x * unit, canvas.height / 2 + s.y * unit)
    ctx.globalAlpha = alpha
    ctx.fillStyle = color
    ctx.shadowColor = color
    ctx.shadowBlur = Math.max(0, s.glow) * Math.abs(k) // shadows ignore the transform
    switch (s.shape) {
      case 'circle':
        ctx.beginPath()
        ctx.arc(0, 0, Math.max(0, s.size), 0, Math.PI * 2)
        ctx.fill()
        break
      case 'rect':
        ctx.fillRect(-s.width / 2, -s.height / 2, s.width, s.height)
        break
      case 'line':
        ctx.strokeStyle = color
        ctx.lineWidth = Math.max(0.01, s.thickness)
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(s.dx, s.dy)
        ctx.stroke()
        break
      case 'label':
        ctx.font = `600 ${Math.max(0, s.size)}px "Fira Code", "SFMono-Regular", Menlo, monospace`
        ctx.fillText(s.text, 0, 0)
        break
    }
  }
}

/** Size the canvas to fit a box with the scene's proportions, sharp on high-density screens. */
export function fitCanvas(canvas: HTMLCanvasElement, scene: Scene, boxWidth: number, boxHeight: number): void {
  const k = Math.min(boxWidth / scene.width, boxHeight / scene.height)
  const width = Math.max(1, Math.floor(scene.width * k))
  const height = Math.max(1, Math.floor(scene.height * k))
  const density = window.devicePixelRatio || 1
  const w = Math.round(width * density)
  const h = Math.round(height * density)
  if (canvas.width === w && canvas.height === h) return
  canvas.width = w
  canvas.height = h
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
}
