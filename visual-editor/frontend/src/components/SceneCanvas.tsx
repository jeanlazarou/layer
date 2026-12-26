import React, { useEffect, useMemo, useRef } from 'react'
import { drawScene, fitCanvas, type Scene } from '../scene'

/** A still picture inside a view: scene({...}) among the children of a ui component. */
const SceneCanvas: React.FC<{ data: string }> = ({ data }) => {
  const ref = useRef<HTMLCanvasElement>(null)
  const scene = useMemo(() => JSON.parse(data) as Scene, [data])
  useEffect(() => {
    if (!ref.current) return
    fitCanvas(ref.current, scene, 480, 480)
    drawScene(ref.current, scene)
  }, [scene])
  return <canvas ref={ref} role="img" aria-label={`Picture of ${scene.shapes.length} shapes`} style={{ display: 'block', marginBottom: 8, maxWidth: '100%' }} />
}

export default SceneCanvas
