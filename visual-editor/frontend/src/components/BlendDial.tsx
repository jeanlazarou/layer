import React, { useEffect, useRef, useState } from 'react'
import { Box, Portal, Tooltip } from '@mui/material'
import type { BlendMode, PreviewOutcome } from '../types'
import { BLEND_MODES } from '../types'

// A rotary dial with one detent per blend mode, like the knobs of audio
// tools. Press it and move around it: the knob points where the pointer is,
// the graph previews the rewiring and the big dial shows what the program
// returns in each mode; release to apply, Esc to cancel. Arrow keys turn it
// one detent at a time; double-click goes back to the stack's mode.

/** Detent angles, clockwise from 12 o'clock: a 270° sweep, like a knob. */
const ANGLES = [-135, -45, 45, 135]
const MODES = BLEND_MODES.map(m => m.value)
/** Below this distance from the center the pointer doesn't turn the dial. */
const DEAD_ZONE = 10
const LABEL_R = 72
const mono = '"JetBrains Mono", ui-monospace, Menlo, monospace'
const CYAN = '#00d8ff'

/** A mode's result in the readout: undefined while it is being computed. */
export type ModeResult = PreviewOutcome | 'slow' | undefined

interface BlendDialProps {
  name: string
  /** The mode the name resolves with now. */
  mode: BlendMode
  /** The name has its own mode (not the stack's). */
  explicit: boolean
  stackMode: BlendMode
  results: Partial<Record<BlendMode, ModeResult>>
  /** The dial started turning (time to compute the results), and stopped. */
  onTurnStart: () => void
  onTurnEnd: () => void
  /** Show the program with this mode while turning; null stops previewing. */
  onPreview: (mode: BlendMode | null) => void
  /** Apply a mode; null goes back to the stack's mode. */
  onChange: (mode: BlendMode | null) => void
}

const point = (angle: number, r: number) => ({ x: r * Math.sin((angle * Math.PI) / 180), y: -r * Math.cos((angle * Math.PI) / 180) })

/** The detent nearest to where the pointer is, seen from the dial's center. */
function detentAt(dx: number, dy: number): number | null {
  if (Math.hypot(dx, dy) < DEAD_ZONE) return null
  const angle = (Math.atan2(dx, -dy) * 180) / Math.PI // 0 = up, clockwise
  if (angle < ANGLES[0]) return 0 // the gap at the bottom: the nearest end
  if (angle > ANGLES[ANGLES.length - 1]) return ANGLES.length - 1
  let best = 0
  ANGLES.forEach((a, i) => {
    if (Math.abs(angle - a) < Math.abs(angle - ANGLES[best])) best = i
  })
  return best
}

/** An arc of radius r from angle a to angle b (clockwise). */
function arc(r: number, a: number, b: number): string {
  const p = point(a, r)
  const q = point(b, r)
  return `M ${p.x} ${p.y} A ${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${q.x} ${q.y}`
}

function Knob({ index, explicit, size, turning }: { index: number; explicit: boolean; size: number; turning?: boolean }) {
  const s = size / 24 // drawn on a 24-unit grid
  const color = explicit || turning ? CYAN : '#d4d4d8'
  const notch = [point(ANGLES[index], 2.5), point(ANGLES[index], 6.5)]
  return (
    <svg width={size} height={size} viewBox="-12 -12 24 24" aria-hidden style={{ display: 'block', overflow: 'visible' }}>
      {turning && (
        <>
          <path d={arc(10.5, ANGLES[0], ANGLES[ANGLES.length - 1])} fill="none" stroke="#26262e" strokeWidth={2.4 / s} strokeLinecap="round" />
          {index > 0 && <path d={arc(10.5, ANGLES[0], ANGLES[index])} fill="none" stroke={CYAN} strokeWidth={2.4 / s} strokeLinecap="round" />}
        </>
      )}
      {!turning &&
        ANGLES.map((a, i) => {
          const p = point(a, 10.5)
          return <circle key={a} cx={p.x} cy={p.y} r={i === index ? 1.3 : 0.9} fill={i === index ? color : '#52525b'} />
        })}
      <circle r={7.5} fill="#1c1c22" stroke={explicit ? CYAN : '#52525b'} strokeWidth={1 / Math.max(1, s / 2)} />
      <line x1={notch[0].x} y1={notch[0].y} x2={notch[1].x} y2={notch[1].y} stroke={color} strokeWidth={1.6} strokeLinecap="round" />
    </svg>
  )
}

/** A mode's result in at most `max` characters; `tone` says how to color it. */
export function shortResult(r: ModeResult, max = 40): { text: string; tone: 'value' | 'error' | 'none' } {
  if (r === undefined) return { text: '…', tone: 'none' }
  if (r === 'slow') return { text: 'not run: slow program', tone: 'none' }
  const text = r.text.length > max ? `${r.text.slice(0, max - 1)}…` : r.text
  return r.error ? { text: `✕ ${text}`, tone: 'error' } : { text: `⇒ ${text}`, tone: 'value' }
}

const TONES = { value: '#a1a1aa', error: '#fbbf24', none: '#52525b' }

const BlendDial: React.FC<BlendDialProps> = ({ name, mode, explicit, stackMode, results, onTurnStart, onTurnEnd, onPreview, onChange }) => {
  const current = MODES.indexOf(mode)
  const [turn, setTurn] = useState<{ index: number; x: number; y: number } | null>(null)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  const apply = (index: number) => {
    if (index === current) return
    onChange(MODES[index] === stackMode ? null : MODES[index])
  }

  const press = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus()
    stop.current?.()
    const box = event.currentTarget.getBoundingClientRect()
    const center = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    let index = current
    setTurn({ index, ...center })
    onTurnStart()
    const move = (e: PointerEvent) => {
      const next = detentAt(e.clientX - center.x, e.clientY - center.y)
      if (next === null || next === index) return
      index = next
      setTurn({ index, ...center })
      onPreview(index === current ? null : MODES[index])
    }
    const end = (commit: boolean) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key, true)
      document.body.classList.remove('graph-grabbing')
      stop.current = null
      setTurn(null)
      onPreview(null)
      onTurnEnd()
      if (commit) apply(index)
    }
    const up = () => end(true)
    const cancel = () => end(false)
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      end(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key, true)
    document.body.classList.add('graph-grabbing')
    stop.current = () => end(false)
  }

  const keyDown = (e: React.KeyboardEvent) => {
    const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]
    const to = step !== undefined ? current + step : e.key === 'Home' ? 0 : e.key === 'End' ? MODES.length - 1 : null
    if (to === null) return
    e.preventDefault()
    e.stopPropagation()
    if (to >= 0 && to < MODES.length) apply(to)
  }

  return (
    <>
      <Tooltip
        describeChild
        disableInteractive
        title={
          turn
            ? ''
            : `How ${name}()'s definitions combine. Press and move around the dial to turn it: the graph previews each mode and the dial shows what the program returns; release to apply. Arrow keys turn it too; double-click goes back to the stack's mode (${stackMode}).`
        }
      >
        <Box
          component="span"
          role="slider"
          tabIndex={0}
          aria-label={`blend mode dial of ${name}`}
          aria-valuemin={0}
          aria-valuemax={MODES.length - 1}
          aria-valuenow={current}
          aria-valuetext={mode}
          onPointerDown={press}
          onKeyDown={keyDown}
          onDoubleClick={() => explicit && onChange(null)}
          sx={{
            display: 'inline-flex',
            borderRadius: '50%',
            cursor: 'grab',
            touchAction: 'none',
            opacity: turn ? 0 : 1, // the big dial takes its place (still focused: not visibility)
            '&:focus-visible': { outline: `1px solid ${CYAN}`, outlineOffset: 1 },
          }}
        >
          <Knob index={current} explicit={explicit} size={22} />
        </Box>
      </Tooltip>

      {turn && (
        <Portal>
          <Box aria-hidden sx={{ position: 'fixed', left: turn.x, top: turn.y, zIndex: 1500, pointerEvents: 'none', fontFamily: mono }}>
            <Box
              sx={{
                position: 'absolute',
                left: -48,
                top: -48,
                width: 96,
                height: 96,
                borderRadius: '50%',
                bgcolor: '#0d0d10ee',
                border: '1px solid #26262e',
                boxShadow: '0 10px 30px rgba(0,0,0,0.6)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Knob index={turn.index} explicit={turn.index !== current || explicit} size={72} turning />
            </Box>
            {MODES.map((m, i) => {
              const p = point(ANGLES[i], LABEL_R)
              const on = i === turn.index
              const r = shortResult(results[m])
              return (
                <Box
                  key={m}
                  data-mode={m}
                  sx={{
                    position: 'absolute',
                    left: p.x,
                    top: p.y,
                    transform: `translate(${p.x < 0 ? '-100%' : '0'}, -50%)`,
                    textAlign: p.x < 0 ? 'right' : 'left',
                    px: 0.75,
                    py: 0.25,
                    borderRadius: 1,
                    bgcolor: on ? '#0b2a33f2' : '#121216ee',
                    border: `1px solid ${on ? CYAN : '#26262e'}`,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Box sx={{ fontSize: '0.72rem', fontWeight: 600, color: on ? CYAN : '#e4e4e7' }}>
                    {m}
                    {m === stackMode && <Box component="span" sx={{ ml: 0.75, fontWeight: 400, fontSize: '0.6rem', color: '#71717a' }}>stack's mode</Box>}
                  </Box>
                  <Box sx={{ fontSize: '0.62rem', color: TONES[r.tone] }}>{r.text}</Box>
                </Box>
              )
            })}
          </Box>
        </Portal>
      )}
    </>
  )
}

export default BlendDial
