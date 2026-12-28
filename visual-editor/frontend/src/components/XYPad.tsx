import React, { useRef, useState } from 'react'
import { Box, Typography } from '@mui/material'
import { ACCENT, CYAN, H, parseSpec, stepped, toX, toY, valuesIn, W } from '../padSpec'

// xy_pad({x, y, on_change: "tag", ...}): a point dragged over two ranges, like
// the pads of synthesizers. Dragging sends {tag: {x, y}} as it moves (one
// history entry per drag); arrow keys move it one step, Shift ten. The point
// shows the props, i.e. the model; while dragging, a ring shows the pointer,
// so a model that doesn't follow it (update clamps, a layer constrains) can be
// seen.

export interface PadDrag {
  phase: 'start' | 'move' | 'end'
  /** The message to send ({tag: {x, y}}), for a move. */
  msg?: unknown
  /** One per drag: the drag's messages share a history entry. */
  group: string
}

const mono = '"JetBrains Mono", ui-monospace, Menlo, monospace'

interface XYPadProps {
  props: Record<string, string>
  onMessage?: (msg: unknown, group?: string) => void
  onDrag?: (drag: PadDrag) => void
}

const XYPad: React.FC<XYPadProps> = ({ props, onMessage, onDrag }) => {
  const spec = parseSpec(props)
  const [pointer, setPointer] = useState<[number, number] | null>(null)
  const gesture = useRef<{ group: string; last: string } | null>(null)
  const padRef = useRef<HTMLDivElement>(null)

  if (!spec) {
    return (
      <Typography variant="caption" color="error" sx={{ display: 'block', mb: 1 }}>
        xy_pad: could not read its props
      </Typography>
    )
  }
  const { x, y, xRange, yRange, xLabel, yLabel, label, tag } = spec
  const live = !!tag && !!onMessage && !!onDrag
  const message = ([a, b]: [number, number]) => (tag ? { [tag]: { x: a, y: b } } : undefined)

  const valuesAt = (e: React.PointerEvent): [number, number] => {
    return valuesIn(spec, padRef.current!.getBoundingClientRect(), e)
  }
  const move = (e: React.PointerEvent) => {
    const g = gesture.current
    if (!g) return
    const values = valuesAt(e)
    setPointer(values)
    const key = values.join(',')
    if (key === g.last) return
    g.last = key
    onDrag?.({ phase: 'move', msg: message(values), group: g.group })
  }
  const press = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!live || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    // Pressing on the point itself sends nothing.
    gesture.current = { group: `xy_pad:${tag}:${Date.now()}`, last: [x, y].join(',') }
    onDrag?.({ phase: 'start', group: gesture.current.group })
    move(e)
  }
  const release = () => {
    const g = gesture.current
    if (!g) return
    gesture.current = null
    setPointer(null)
    onDrag?.({ phase: 'end', group: g.group })
  }
  const keyDown = (e: React.KeyboardEvent) => {
    const values = stepped(spec, e)
    if (!values || !live) return
    e.preventDefault()
    if (values[0] !== x || values[1] !== y) onMessage?.(message(values), `xy_pad:${tag}:keys`)
  }

  const px = toX(x, xRange)
  const py = toY(y, yRange)
  const ring = pointer && (pointer[0] !== x || pointer[1] !== y) ? { x: toX(pointer[0], xRange), y: toY(pointer[1], yRange) } : null
  const name = label ?? `${xLabel} and ${yLabel}`

  return (
    <Box sx={{ mb: 1.5, fontFamily: mono, width: W }}>
      {label && (
        <Typography variant="caption" sx={{ display: 'block', color: '#555', mb: 0.25, fontFamily: 'inherit' }}>
          {label}
        </Typography>
      )}
      <Box
        ref={padRef}
        role="slider"
        tabIndex={live ? 0 : -1}
        aria-label={name}
        aria-disabled={!live}
        aria-valuemin={xRange[0]}
        aria-valuemax={xRange[1]}
        aria-valuenow={x}
        aria-valuetext={`${xLabel} ${x}, ${yLabel} ${y}`}
        title={live ? undefined : tag ? 'An xy_pad sends messages to an app — see app({init, update, view})' : 'This xy_pad has no on_change tag'}
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onKeyDown={keyDown}
        sx={{
          position: 'relative',
          width: W,
          height: H,
          borderRadius: 1.5,
          border: '1px solid #27272a',
          bgcolor: '#0d0d10',
          backgroundImage: 'linear-gradient(to right, rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.035) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
          overflow: 'hidden',
          cursor: live ? 'crosshair' : 'default',
          opacity: live ? 1 : 0.7,
          touchAction: 'none',
          userSelect: 'none',
          outline: 'none',
          '&:focus-visible': { borderColor: CYAN },
        }}
      >
        <Box
          aria-hidden
          sx={{
            position: 'absolute',
            left: px,
            top: py,
            width: 110,
            height: 110,
            transform: 'translate(-50%, -50%)',
            borderRadius: '50%',
            background: `radial-gradient(circle, ${ACCENT}55 0%, transparent 65%)`,
            opacity: pointer ? 1 : 0.6,
            pointerEvents: 'none',
          }}
        />
        <svg width={W} height={H} aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          <line x1={px} y1={0} x2={px} y2={H} stroke="rgba(255,255,255,0.12)" />
          <line x1={0} y1={py} x2={W} y2={py} stroke="rgba(255,255,255,0.12)" />
          {ring && (
            <>
              <line x1={px} y1={py} x2={ring.x} y2={ring.y} stroke="rgba(0, 216, 255, 0.35)" strokeDasharray="2 3" />
              <circle data-pointer cx={ring.x} cy={ring.y} r={6} fill="none" stroke={CYAN} strokeWidth={1.5} />
            </>
          )}
          <circle cx={px} cy={py} r={8} fill="rgba(0,0,0,0.6)" stroke={ACCENT} strokeWidth={2} style={{ filter: `drop-shadow(0 0 5px ${ACCENT})` }} />
          <circle cx={px} cy={py} r={2.5} fill="#fff" />
        </svg>
        <Box aria-hidden sx={{ position: 'absolute', right: 6, bottom: 3, fontSize: '0.6rem', color: '#71717a', pointerEvents: 'none' }}>
          {xLabel} →
        </Box>
        <Box aria-hidden sx={{ position: 'absolute', left: 6, top: 3, fontSize: '0.6rem', color: '#71717a', pointerEvents: 'none' }}>
          ↑ {yLabel}
        </Box>
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 0.25, fontSize: '0.7rem', color: '#666' }}>
        <span>
          {xLabel} <strong style={{ color: '#222' }}>{x}</strong>
        </span>
        <span>
          {yLabel} <strong style={{ color: '#222' }}>{y}</strong>
        </span>
      </Box>
    </Box>
  )
}

export default XYPad
