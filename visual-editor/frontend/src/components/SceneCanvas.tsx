import React, { useEffect, useRef } from 'react'
import { drawScene, fitCanvas, type Scene } from '../scene'

interface SceneCanvasProps {
  scene: Scene
  /** The width it is drawn at. */
  width?: number
  /** Stretch to the width of the container. */
  fill?: boolean
}

/** A still picture. */
const SceneCanvas: React.FC<SceneCanvasProps> = ({ scene, width = 480, fill }) => {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    fitCanvas(canvas, scene, width, width)
    if (fill) Object.assign(canvas.style, { width: '100%', height: 'auto' })
    drawScene(canvas, scene)
  }, [scene, width, fill])
  return <canvas ref={ref} role="img" aria-label={`Picture of ${scene.shapes.length} shapes`} style={{ display: 'block', maxWidth: '100%' }} />
}

export default SceneCanvas
