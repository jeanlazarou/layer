import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Box, IconButton, MenuItem, Select, Switch, TextField, Tooltip, Typography } from '@mui/material'
import RestartAltIcon from '@mui/icons-material/RestartAlt'
import type { ConditionGridResult, ConditionState, ConditionVariable, Layer, VarValue } from '../types'
import { conditionGrid, type Vars } from '../wasm/layerWasm'

// The variables @layers conditions read (`bulk if weight >= 10`), under the
// layer stack: the editor's -D. Each starts at its default (the first value a
// condition compares it with) until set. With two numeric variables, a pad
// over them paints which conditional layers each point turns on; dragging the
// point sets both and re-runs the program live.

/** A change of variables: a value, or undefined to go back to the default. While the pad is dragged, its phase. */
export type VarsChange = { values: Record<string, VarValue | undefined>; drag?: 'start' | 'move' | 'end' }

type Range = [number, number]

const PAD_W = 216
const PAD_H = 150
/** The point reaches the ends of a range this far from the pad's edges. */
const INSET = 8
const mono = '"JetBrains Mono", ui-monospace, Menlo, monospace'

const numbers = (values: VarValue[]) => values.filter((v): v is number => typeof v === 'number')

/** A range around the values the conditions compare a variable with (and its value), so the thresholds sit inside. */
export function rangeOf(v: ConditionVariable): Range {
  const value = typeof v.value === 'number' ? v.value : 0
  const lits = numbers(v.values)
  let lo: number
  let hi: number
  if (lits.length === 0) {
    lo = Math.min(0, value)
    hi = Math.max(10, value * 2)
  } else {
    const min = Math.min(...lits)
    const max = Math.max(...lits)
    const margin = Math.max(max - min, Math.abs(max), Math.abs(min), 1)
    lo = min >= 0 ? Math.max(0, min - margin) : min - margin
    hi = max + margin
  }
  lo = Math.min(lo, value)
  hi = Math.max(hi, value)
  return hi > lo ? [lo, hi] : [lo, lo + 1]
}

/** About a hundred steps over the range; whole numbers for an integer variable. */
export function stepOf(v: ConditionVariable, [lo, hi]: Range): number {
  const step = 10 ** Math.floor(Math.log10((hi - lo) / 100))
  return v.integer ? Math.max(1, step) : step
}

/** v rounded to a multiple of step from the range's start, without floating-point noise. */
function snap(v: number, [lo, hi]: Range, step: number): number {
  const decimals = Math.min(10, Math.max(0, -Math.floor(Math.log10(step)) + 1))
  const n = lo + Math.round((v - lo) / step) * step
  return Number(Math.min(hi, Math.max(lo, n)).toFixed(decimals))
}

/** The values a grid axis samples: every whole number of a small integer range, otherwise 41 snapped points. */
function samplesOf(range: Range, step: number): number[] {
  const [lo, hi] = range
  const count = Math.round((hi - lo) / step) <= 60 ? Math.round((hi - lo) / step) + 1 : 41
  const out: number[] = []
  for (let k = 0; k < count; k++) {
    const s = snap(lo + ((hi - lo) * k) / (count - 1), range, step)
    if (out[out.length - 1] !== s) out.push(s)
  }
  return out
}

const clamp01 = (t: number) => Math.min(1, Math.max(0, t))
const toX = (v: number, [lo, hi]: Range) => INSET + clamp01((v - lo) / (hi - lo)) * (PAD_W - 2 * INSET)
const toY = (v: number, [lo, hi]: Range) => PAD_H - INSET - clamp01((v - lo) / (hi - lo)) * (PAD_H - 2 * INSET)

/**
 * Where each sample's cell starts and ends (in increasing order): halfway to
 * its neighbours, the first and last reaching the edges. Positions go up
 * along x, down along y (the pad's values grow upwards).
 */
function cellEdges(positions: number[], size: number): [number, number][] {
  const up = positions.length < 2 || positions[1] >= positions[0]
  return positions.map((p, k) => {
    const before = k === 0 ? (up ? 0 : size) : (positions[k - 1] + p) / 2
    const after = k === positions.length - 1 ? (up ? size : 0) : (p + positions[k + 1]) / 2
    return before < after ? [before, after] : [after, before]
  })
}

/** A layer's region on the pad: rectangles (runs of cells in a row) and the path around them. */
interface Region {
  layer: string
  rects: { x: number; y: number; w: number; h: number }[]
  outline: string
}

/** The region of each conditional layer, and of the cells where a condition fails. */
function regionsOf(cells: number[][], layers: string[], cols: [number, number][], rows: [number, number][]): Region[] {
  const on = (r: number, c: number, k: number) => k < 0 ? cells[r][c] < 0 : cells[r][c] >= 0 && (cells[r][c] & (1 << k)) !== 0
  return [...layers.map((layer, k) => ({ layer, k })), { layer: 'error', k: -1 }].map(({ layer, k }) => {
    const rects: Region['rects'] = []
    const edges: string[] = []
    cells.forEach((row, r) => {
      const [top, bottom] = rows[r]
      let start = -1
      for (let c = 0; c <= row.length; c++) {
        const inside = c < row.length && on(r, c, k)
        if (inside && start < 0) start = c
        if (!inside && start >= 0) {
          rects.push({ x: cols[start][0], y: top, w: cols[c - 1][1] - cols[start][0], h: bottom - top })
          start = -1
        }
        if (c === row.length) break
        // The outline: where a cell of the region meets one outside it.
        const [left, right] = cols[c]
        if (inside !== (c + 1 < row.length && on(r, c + 1, k)) && c + 1 < row.length) edges.push(`M${right} ${top}V${bottom}`)
        if (r + 1 < cells.length && inside !== on(r + 1, c, k)) {
          const y = rows[r + 1][1] === top ? top : bottom // the side row r+1 touches
          edges.push(`M${left} ${y}H${right}`)
        }
      }
    })
    return { layer, rects, outline: edges.join('') }
  }).filter(region => region.rects.length > 0)
}

const layersIn = (mask: number, layers: string[]) => (mask < 0 ? [] : layers.filter((_, k) => mask & (1 << k)))
const ERROR_COLOR = '#d32f2f'

// ── ConditionPad ───────────────────────────────────────────────────────────────

interface PadProps {
  x: ConditionVariable
  y: ConditionVariable
  source: string
  vars: Vars
  colors: Record<string, string>
  conditions: ConditionState[]
  onChange: (change: VarsChange) => void
}

function ConditionPad({ x, y, source, vars, colors, conditions, onChange }: PadProps) {
  const xv = typeof x.value === 'number' ? x.value : 0
  const yv = typeof y.value === 'number' ? y.value : 0
  // The ranges stay put while dragging (the value is part of them).
  const frozen = useRef<{ x: Range; y: Range } | null>(null)
  const xRange = frozen.current?.x ?? rangeOf(x)
  const yRange = frozen.current?.y ?? rangeOf(y)
  const xStep = stepOf(x, xRange)
  const yStep = stepOf(y, yRange)
  const [xlo, xhi] = xRange
  const [ylo, yhi] = yRange
  const xSamples = useMemo(() => samplesOf([xlo, xhi], xStep), [xlo, xhi, xStep])
  const ySamples = useMemo(() => samplesOf([ylo, yhi], yStep), [ylo, yhi, yStep])

  // The other variables, as set: the pad's own two vary over the grid. (A
  // key, so that moving the point doesn't evaluate the grid again.)
  const othersKey = JSON.stringify(Object.fromEntries(Object.entries(vars).filter(([name]) => name !== x.name && name !== y.name)))

  const [grid, setGrid] = useState<{ result: ConditionGridResult; xs: number[]; ys: number[] } | null>(null)
  useEffect(() => {
    let cancelled = false
    const t = setTimeout(async () => {
      const grid = { vars: JSON.parse(othersKey) as Vars, x: { name: x.name, values: xSamples }, y: { name: y.name, values: ySamples } }
      const result = await conditionGrid(source, grid)
      if (!cancelled) setGrid(result.success ? { result, xs: xSamples, ys: ySamples } : null)
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [source, othersKey, x.name, y.name, xSamples, ySamples])

  const padRef = useRef<HTMLDivElement>(null)
  const dragging = useRef<string | null>(null) // the last values sent
  const [hover, setHover] = useState<[number, number] | null>(null)

  const valuesAt = (e: React.PointerEvent): [number, number] => {
    const box = padRef.current!.getBoundingClientRect()
    const tx = clamp01((e.clientX - box.left - INSET) / (box.width - 2 * INSET))
    const ty = clamp01((box.bottom - INSET - e.clientY) / (box.height - 2 * INSET))
    return [snap(xRange[0] + tx * (xRange[1] - xRange[0]), xRange, xStep), snap(yRange[0] + ty * (yRange[1] - yRange[0]), yRange, yStep)]
  }
  const send = ([a, b]: [number, number], drag: VarsChange['drag']) => onChange({ values: { [x.name]: a, [y.name]: b }, drag })
  const press = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    frozen.current = { x: xRange, y: yRange }
    const values = valuesAt(e)
    dragging.current = values.join(',')
    send(values, 'start')
  }
  const move = (e: React.PointerEvent) => {
    const values = valuesAt(e)
    setHover(values)
    if (dragging.current === null || values.join(',') === dragging.current) return
    dragging.current = values.join(',')
    send(values, 'move')
  }
  const release = () => {
    if (dragging.current === null) return
    dragging.current = null
    frozen.current = null
    onChange({ values: {}, drag: 'end' })
  }
  const keyDown = (e: React.KeyboardEvent) => {
    const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, [number, number]>)[e.key]
    if (!dir) return
    e.preventDefault()
    const times = e.shiftKey ? 10 : 1
    const values: [number, number] = [snap(xv + dir[0] * times * xStep, xRange, xStep), snap(yv + dir[1] * times * yStep, yRange, yStep)]
    if (values[0] !== xv || values[1] !== yv) send(values, undefined)
  }

  // Each conditional layer's region: a tint where it is on, and its outline.
  const regions = useMemo(() => {
    if (!grid) return []
    const cols = cellEdges(grid.xs.map(v => toX(v, [xlo, xhi])), PAD_W)
    const rows = cellEdges(grid.ys.map(v => toY(v, [ylo, yhi])), PAD_H)
    return regionsOf(grid.result.cells, grid.result.layers, cols, rows)
  }, [grid, xlo, xhi, ylo, yhi])

  // What the hovered point turns on (from the grid), or the current point (from the last description).
  const nearest = (values: number[], v: number) => values.reduce((best, s, k) => (Math.abs(s - v) < Math.abs(values[best] - v) ? k : best), 0)
  const hovered = hover && grid ? grid.result.cells[nearest(grid.ys, hover[1])]?.[nearest(grid.xs, hover[0])] : undefined
  const on = hover && hovered !== undefined ? (hovered < 0 ? null : layersIn(hovered, grid!.result.layers)) : conditions.filter(c => c.active).map(c => c.layer)
  const at = hover ? hover : [xv, yv]
  const where = `${x.name} ${at[0]}, ${y.name} ${at[1]}`
  const what = on === null ? 'a condition fails' : on.length ? `turns on ${on.join(', ')}` : 'no conditional layer'

  const px = toX(xv, xRange)
  const py = toY(yv, yRange)
  return (
    <Box sx={{ mt: 1 }}>
      <Box
        ref={padRef}
        role="slider"
        tabIndex={0}
        aria-label={`Condition pad: ${x.name} and ${y.name}`}
        aria-valuemin={xRange[0]}
        aria-valuemax={xRange[1]}
        aria-valuenow={xv}
        aria-valuetext={`${x.name} ${xv}, ${y.name} ${yv}`}
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onPointerLeave={() => setHover(null)}
        onKeyDown={keyDown}
        sx={{
          position: 'relative',
          width: PAD_W,
          height: PAD_H,
          borderRadius: 1,
          border: '1px solid',
          borderColor: 'divider',
          bgcolor: '#fafafa',
          overflow: 'hidden',
          cursor: 'crosshair',
          touchAction: 'none',
          userSelect: 'none',
          outline: 'none',
          '&:focus-visible': { borderColor: 'primary.main', boxShadow: '0 0 0 1px', color: 'primary.main' },
        }}
      >
        <svg width={PAD_W} height={PAD_H} aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          {regions.map(region => {
            const color = region.layer === 'error' ? ERROR_COLOR : colors[region.layer] ?? '#9e9e9e'
            return (
              <g key={region.layer} data-region={region.layer}>
                {region.rects.map((r, k) => (
                  <rect key={k} x={r.x} y={r.y} width={r.w} height={r.h} fill={color} fillOpacity={0.2} shapeRendering="crispEdges" />
                ))}
                <path d={region.outline} stroke={color} strokeWidth={1.5} fill="none" shapeRendering="crispEdges" />
              </g>
            )
          })}
          <line x1={px} y1={0} x2={px} y2={PAD_H} stroke="rgba(0,0,0,0.18)" />
          <line x1={0} y1={py} x2={PAD_W} y2={py} stroke="rgba(0,0,0,0.18)" />
          <circle cx={px} cy={py} r={6.5} fill="#fff" stroke="#212121" strokeWidth={2} />
          <circle cx={px} cy={py} r={2} fill="#212121" />
        </svg>
        <Box aria-hidden sx={{ position: 'absolute', right: 4, bottom: 1, fontSize: '0.6rem', color: 'text.secondary', fontFamily: mono, pointerEvents: 'none' }}>
          {x.name} → {xRange[1]}
        </Box>
        <Box aria-hidden sx={{ position: 'absolute', left: 4, top: 1, fontSize: '0.6rem', color: 'text.secondary', fontFamily: mono, pointerEvents: 'none' }}>
          ↑ {y.name} {yRange[1]}
        </Box>
        <Box aria-hidden sx={{ position: 'absolute', left: 4, bottom: 1, fontSize: '0.6rem', color: 'text.disabled', fontFamily: mono, pointerEvents: 'none' }}>
          {xRange[0]}, {yRange[0]}
        </Box>
      </Box>
      {/* Always two lines, cut rather than wrapped: the panel must not jump while the pointer moves. */}
      <Typography
        data-testid="condition-pad-readout"
        variant="caption"
        title={`${where}: ${what}`}
        sx={{
          display: 'block',
          mt: 0.4,
          fontSize: '0.68rem',
          lineHeight: 1.35,
          fontVariantNumeric: 'tabular-nums',
          color: hover ? 'info.main' : 'text.secondary',
          '& > span': { display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
        }}
      >
        <span>{where}</span>
        <span>→ {what}</span>
      </Typography>
      {grid && grid.result.layers.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 0.4 }}>
          {grid.result.layers.map(name => (
            <Box key={name} sx={{ display: 'flex', alignItems: 'center', gap: 0.4 }}>
              <Box sx={{ width: 9, height: 9, borderRadius: 0.5, bgcolor: colors[name] ?? '#9e9e9e', opacity: 0.6 }} />
              <Typography variant="caption" sx={{ fontSize: '0.62rem', color: 'text.secondary' }}>
                {name}
              </Typography>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  )
}

// ── Variable inputs ────────────────────────────────────────────────────────────

/** A number input that keeps what is typed ("1.", "-") until it is a number. */
function NumberInput({ name, value, step, onSet }: { name: string; value: number; step: number; onSet: (v: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(t => (Number(t) === value ? t : String(value))), [value])
  return (
    <TextField
      size="small"
      type="number"
      value={text}
      onChange={e => {
        setText(e.target.value)
        const n = Number(e.target.value)
        if (e.target.value.trim() !== '' && Number.isFinite(n)) onSet(n)
      }}
      inputProps={{ step, 'aria-label': name, style: { fontFamily: mono, fontSize: '0.75rem', padding: '3px 6px' } }}
      sx={{ width: 96 }}
    />
  )
}

function VariableRow({ v, step, onSet }: { v: ConditionVariable; step: number; onSet: (value: VarValue | undefined) => void }) {
  const strings = v.values.filter((s): s is string => typeof s === 'string')
  return (
    <Box sx={{ mb: 0.75 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 28 }}>
        <Tooltip title={`Read by the condition${v.layers.length === 1 ? '' : 's'} of ${v.layers.join(', ')}`}>
          <Typography component="span" sx={{ fontFamily: mono, fontSize: '0.75rem', fontWeight: 600, flexGrow: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {v.name}
          </Typography>
        </Tooltip>
        {typeof v.value === 'number' ? (
          <NumberInput name={v.name} value={v.value} step={step} onSet={onSet} />
        ) : typeof v.value === 'boolean' ? (
          <Switch size="small" checked={v.value} onChange={e => onSet(e.target.checked)} inputProps={{ 'aria-label': v.name }} />
        ) : (
          <TextField
            size="small"
            value={String(v.value ?? '')}
            onChange={e => onSet(e.target.value)}
            inputProps={{ 'aria-label': v.name, style: { fontFamily: mono, fontSize: '0.75rem', padding: '3px 6px' } }}
            sx={{ width: 96 }}
          />
        )}
        {v.default ? (
          <Tooltip title="Not set: the first value a condition compares it with">
            <Typography component="span" sx={{ fontSize: '0.6rem', color: 'text.disabled', width: 26, textAlign: 'center' }}>
              default
            </Typography>
          </Tooltip>
        ) : (
          <IconButton size="small" aria-label={`Reset ${v.name} to its default`} title="Back to the default" onClick={() => onSet(undefined)} sx={{ p: 0.25, width: 26 }}>
            <RestartAltIcon sx={{ fontSize: 15 }} />
          </IconButton>
        )}
      </Box>
      {strings.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.4, mt: 0.25 }}>
          {strings.map(s => (
            <Box
              key={s}
              component="button"
              aria-label={`${v.name} = "${s}"`}
              aria-pressed={v.value === s}
              onClick={() => onSet(s)}
              sx={{
                font: 'inherit',
                fontFamily: mono,
                fontSize: '0.62rem',
                px: 0.6,
                py: 0.1,
                borderRadius: 1,
                border: '1px solid',
                borderColor: v.value === s ? 'primary.main' : 'divider',
                bgcolor: v.value === s ? 'primary.main' : 'transparent',
                color: v.value === s ? 'primary.contrastText' : 'text.secondary',
                cursor: 'pointer',
              }}
            >
              "{s}"
            </Box>
          ))}
        </Box>
      )}
    </Box>
  )
}

// ── ConditionVariables ─────────────────────────────────────────────────────────

interface ConditionVariablesProps {
  variables: ConditionVariable[]
  conditions: ConditionState[]
  layers: Layer[]
  /** The program, for the pad's grid. */
  source: string
  /** The variables set (the others are at their default). */
  vars: Vars
  onChange: (change: VarsChange) => void
}

const ConditionVariables: React.FC<ConditionVariablesProps> = ({ variables, conditions, layers, source, vars, onChange }) => {
  const numeric = variables.filter(v => typeof v.value === 'number')
  const [axes, setAxes] = useState<[string, string] | null>(null)
  const colors = useMemo(() => Object.fromEntries(layers.map(l => [l.name, l.color])), [layers])
  if (variables.length === 0) return null

  // The pad's variables: the chosen ones while they exist, else the first two.
  const names = numeric.map(v => v.name)
  const xName = axes && names.includes(axes[0]) ? axes[0] : names[0]
  const yName = axes && names.includes(axes[1]) && axes[1] !== xName ? axes[1] : names.find(n => n !== xName)
  const x = numeric.find(v => v.name === xName)
  const y = numeric.find(v => v.name === yName)
  const axisSelect = (label: string, value: string, other: string, set: (n: string) => void) => (
    <Select
      size="small"
      value={value}
      onChange={e => set(e.target.value)}
      SelectDisplayProps={{ 'aria-label': label } as React.HTMLAttributes<HTMLDivElement>}
      sx={{ fontFamily: mono, fontSize: '0.7rem', height: 24, flex: 1, minWidth: 0 }}
    >
      {names.filter(n => n !== other).map(n => (
        <MenuItem key={n} value={n} sx={{ fontFamily: mono, fontSize: '0.75rem' }}>
          {n}
        </MenuItem>
      ))}
    </Select>
  )

  return (
    // Pinned under the layer stack, which scrolls on its own.
    <Box sx={{ px: 1.5, pt: 1, pb: 1.5, borderTop: 1, borderColor: 'divider', flexShrink: 0, maxHeight: '60%', overflow: 'auto' }} role="group" aria-label="Condition variables">
      <Typography variant="subtitle2" sx={{ fontWeight: 600, fontSize: '0.85rem' }}>
        Condition variables
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1, fontSize: '0.66rem', lineHeight: 1.35 }}>
        What the @layers conditions read (-D on the command line). Each starts at the first value a condition compares it with.
      </Typography>
      {variables.map(v => (
        <VariableRow
          key={v.name}
          v={v}
          step={typeof v.value === 'number' ? stepOf(v, rangeOf(v)) : 1}
          onSet={value => onChange({ values: { [v.name]: value } })}
        />
      ))}
      {x && y && (
        <>
          {numeric.length > 2 && (
            <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center', mt: 1 }}>
              {axisSelect('Pad x', x.name, y.name, n => setAxes([n, y.name]))}
              <Typography variant="caption" color="text.disabled">
                ×
              </Typography>
              {axisSelect('Pad y', y.name, x.name, n => setAxes([x.name, n]))}
            </Box>
          )}
          <ConditionPad x={x} y={y} source={source} vars={vars} colors={colors} conditions={conditions} onChange={onChange} />
        </>
      )}
    </Box>
  )
}

export default ConditionVariables
