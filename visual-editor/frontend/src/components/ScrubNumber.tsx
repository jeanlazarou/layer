import React, { useRef, useState } from 'react'
import { Box } from '@mui/material'

interface ScrubNumberProps {
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
  /** How the value reads, e.g. "all" for the maximum. */
  format?: (value: number) => string
  /** Pixels of horizontal drag per step. */
  pixelsPerStep?: number
  /** Restored on double-click. */
  defaultValue?: number
}

/**
 * A number you change by dragging it sideways (or with the arrow keys), like
 * the value fields of creative tools: no stepper buttons, no typing.
 */
const ScrubNumber: React.FC<ScrubNumberProps> = ({ label, value, min, max, onChange, format = String, pixelsPerStep = 14, defaultValue }) => {
  const start = useRef<{ x: number; value: number } | null>(null)
  const [scrubbing, setScrubbing] = useState(false)
  const clamp = (v: number) => Math.min(max, Math.max(min, v))

  return (
    <Box
      component="span"
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={format(value)}
      title="Drag sideways, or use the arrow keys"
      onPointerDown={(e: React.PointerEvent<HTMLSpanElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: e.clientX, value }
        setScrubbing(true)
      }}
      onPointerMove={(e: React.PointerEvent<HTMLSpanElement>) => {
        if (!start.current) return
        const next = clamp(start.current.value + Math.round((e.clientX - start.current.x) / pixelsPerStep))
        if (next !== value) onChange(next)
      }}
      onPointerUp={() => {
        start.current = null
        setScrubbing(false)
      }}
      onPointerCancel={() => {
        start.current = null
        setScrubbing(false)
      }}
      onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
      onKeyDown={(e: React.KeyboardEvent) => {
        const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
        if (step) onChange(clamp(value + step))
        else if (e.key === 'Home') onChange(min)
        else if (e.key === 'End') onChange(max)
        else return
        e.preventDefault()
      }}
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        px: 0.75,
        py: 0.1,
        borderRadius: 1,
        border: '1px solid',
        borderColor: scrubbing ? 'rgba(255, 92, 0, 0.6)' : '#3f3f46',
        bgcolor: scrubbing ? 'rgba(255, 92, 0, 0.14)' : 'transparent',
        fontFamily: 'monospace',
        fontSize: '0.72rem',
        cursor: 'ew-resize',
        touchAction: 'none',
        userSelect: 'none',
        outline: 'none',
        '&:focus-visible': { borderColor: '#00d8ff' },
      }}
    >
      <Box component="span" sx={{ color: '#71717a' }}>
        {label}
      </Box>
      <Box component="span" sx={{ color: '#fafafa', fontWeight: 600, minWidth: '2.2ch', textAlign: 'center' }}>
        {format(value)}
      </Box>
      <Box component="span" aria-hidden sx={{ color: '#52525b', fontSize: '0.6rem' }}>
        ⇔
      </Box>
    </Box>
  )
}

export default ScrubNumber
