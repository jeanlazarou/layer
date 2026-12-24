import React, { useCallback, useMemo, useRef, useState } from 'react'
import { Box, ListItemText, Menu, MenuItem, Tooltip, Typography } from '@mui/material'
import { keyframes } from '@mui/material/styles'
import type { BlendMode, BlendSettings, Description, Layer } from '../types'
import { BLEND_MODES } from '../types'
import { colorFor } from '../program'
import { buildGraph, cordPath, GUTTER, layoutGraph, MAIN, MISSING, neighborhood, nodeLabel, nodeSubtitle, type Direction, type Graph, type GraphEdge, type GraphNode } from '../graph'
import ScrubNumber from './ScrubNumber'

// The whole program as a patch bay: definitions are modules, references are
// patch cords from a caller's output port to the input port of the
// definition that answers it. Focusing a node limits the view to its part of
// the program; hovering previews before committing.

/** Depth value meaning "follow every step". */
const ALL_STEPS = 6
const MIN_SCALE = 0.55
const MAIN_COLOR = '#b0bec5'
const MISSING_COLOR = '#ef4444'
const mono = '"JetBrains Mono", ui-monospace, Menlo, monospace'

const signalFlow = keyframes`
  from { stroke-dashoffset: 18; }
  to { stroke-dashoffset: 0; }
`

interface ProgramGraphProps {
  /** false while the code editor is shown: the graph keeps its state but renders nothing. */
  active: boolean
  description: Description | null
  /** The description shows a previewed blend mode, not the current program. */
  previewing: boolean
  layers: Layer[]
  blend: BlendSettings
  /** Open the code at a position of the assembled program. */
  onOpen: (line: number, column: number) => void
  onFunctionModeChange: (name: string, mode: BlendMode | null) => void
  /** Show the program as it would be with these blend settings; null stops previewing. */
  onBlendPreview: (blend: BlendSettings | null) => void
}

type Highlight = { nodes: Set<string>; edges: Set<string> }

/** Cord styles, also drawn by the legend. */
const CORD_STYLES = {
  call: { label: 'call', dash: undefined, width: 2 },
  explicit: { label: 'explicit layer (core.f)', dash: '9 3 2 3', width: 2 },
  value: { label: 'passed as a value', dash: '2 4', width: 1.4 },
  missing: { label: 'undefined', dash: '0.1 5', width: 2.6 }, // round dots: unlike any layer's cords
} as const

function cordStyle(e: GraphEdge, missing: boolean): { dash?: string; width: number } {
  if (missing) return CORD_STYLES.missing
  if (e.ref.qualifier) return { dash: CORD_STYLES.explicit.dash, width: e.ref.call ? 2 : 1.4 }
  return e.ref.call ? CORD_STYLES.call : CORD_STYLES.value
}

function describeEdge(g: Graph, e: GraphEdge): string {
  const from = nodeLabel(g.nodes.get(e.from)!)
  const to = g.nodes.get(e.to)!
  const r = e.ref
  const uses = r.count > 1 ? ` · ${r.count} uses` : ''
  const verb = r.call ? 'calls' : 'uses'
  if (to.kind === 'missing') return `${from} ${verb} ${to.name}, which nothing defines${uses}`
  if (r.qualifier) return `${from} ${verb} ${r.qualifier}.${r.name} explicitly${r.call ? '' : ' as a value'}${uses}`
  const res = g.modes.get(r.name)
  let via = `answered by ${r.targets[0]}`
  if (r.targets.length > 1) via = `${res?.mode}: ${r.targets.join(', ')} combine`
  else if (res && res.layers.length > 1) via = res.mode === 'override' ? `override: the top layer, ${r.targets[0]}, answers` : `${res.mode}: recursion stays in ${r.targets[0]}`
  return `${from} ${verb} ${r.name}${r.call ? '()' : ' as a value'} → ${nodeLabel(to)} (${via})${uses}`
}

function NodeTip({ g, n }: { g: Graph; n: GraphNode }) {
  const calls = (g.out.get(n.id) ?? []).map(e => nodeLabel(g.nodes.get(e.to)!))
  const callers = (g.in.get(n.id) ?? []).map(e => nodeLabel(g.nodes.get(e.from)!))
  const where = n.kind === 'main' ? 'the main expression' : n.kind === 'missing' ? 'not defined by any active layer' : n.kind === 'builtin' ? `built into ${n.row}` : `${n.row} layer`
  return (
    <Box sx={{ fontSize: '0.72rem' }}>
      <Box sx={{ fontFamily: mono, fontWeight: 600 }}>
        {nodeLabel(n)}
        {n.kind === 'def' && `(${n.params.join(', ')})`}
      </Box>
      <Box sx={{ opacity: 0.8 }}>{where}</Box>
      {n.shadowedBy && (
        <Box sx={{ mt: 0.5 }}>
          Shadowed by {n.shadowedBy}: unqualified calls reach {n.shadowedBy}.{n.name}. Still reachable as {nodeLabel(n)}().
        </Box>
      )}
      {!g.reachable.has(n.id) && <Box sx={{ mt: 0.5 }}>Not reached from main.</Box>}
      {calls.length > 0 && <Box sx={{ mt: 0.5 }}>uses: {[...new Set(calls)].join(', ')}</Box>}
      {callers.length > 0 && <Box>used by: {[...new Set(callers)].join(', ')}</Box>}
      <Box sx={{ mt: 0.5, opacity: 0.7 }}>
        Click to focus{n.line ? ' · double-click to open the code' : ''}
      </Box>
    </Box>
  )
}

function Toggle({ on, onClick, color, children, title, onPreview }: { on: boolean; onClick: () => void; color?: string; children: React.ReactNode; title: string; onPreview?: (active: boolean) => void }) {
  return (
    <Tooltip title={title} describeChild>
      <Box
        component="button"
        type="button"
        aria-pressed={on}
        onClick={onClick}
        onMouseEnter={() => onPreview?.(true)}
        onMouseLeave={() => onPreview?.(false)}
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.6,
          px: 0.9,
          py: 0.2,
          borderRadius: 1,
          border: '1px solid',
          borderColor: on ? (color ?? '#a1a1aa') : '#3f3f46',
          bgcolor: on ? `${color ?? '#a1a1aa'}1f` : 'transparent',
          color: on ? '#f4f4f5' : '#71717a',
          fontFamily: mono,
          fontSize: '0.7rem',
          cursor: 'pointer',
          textDecoration: on || !color ? 'none' : 'line-through',
          '&:hover': { borderColor: color ?? '#d4d4d8' },
          '&:focus-visible': { outline: '1px solid #00d8ff' },
        }}
      >
        {color && <Box component="span" sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: on ? color : 'transparent', border: `1.5px solid ${color}` }} />}
        {children}
      </Box>
    </Tooltip>
  )
}

function Port({ side, lit, color, connected }: { side: 'in' | 'out'; lit: boolean; color: string; connected: boolean }) {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{
        position: 'absolute',
        top: '50%',
        [side === 'in' ? 'left' : 'right']: -6,
        width: 10,
        height: 10,
        mt: '-5px',
        borderRadius: '50%',
        border: '2px solid',
        borderColor: connected ? color : '#52525b',
        bgcolor: connected ? (lit ? color : '#18181d') : '#27272a',
        boxShadow: lit ? `0 0 8px ${color}` : 'none',
        transition: 'background-color .2s, box-shadow .2s',
      }}
    />
  )
}

const ProgramGraph: React.FC<ProgramGraphProps> = ({ active, description, previewing, layers, blend, onOpen, onFunctionModeChange, onBlendPreview }) => {
  const [hiddenRows, setHiddenRows] = useState<Set<string>>(new Set())
  const [showBuiltins, setShowBuiltins] = useState(false)
  const [showUnreached, setShowUnreached] = useState(true)
  const [focus, setFocus] = useState<string | null>(null)
  const [hover, setHover] = useState<{ kind: 'node' | 'row'; id: string } | null>(null)
  const [depth, setDepth] = useState(1)
  const [direction, setDirection] = useState<Direction>('both')
  const [isolate, setIsolate] = useState(false)
  const [fit, setFit] = useState(true)
  const [viewport, setViewport] = useState({ w: 0, h: 0 })
  const observer = useRef<ResizeObserver | null>(null)
  const viewportRef = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!el) return
    observer.current = new ResizeObserver(([entry]) => setViewport({ w: entry.contentRect.width, h: entry.contentRect.height }))
    observer.current.observe(el)
  }, [])
  const [modeMenu, setModeMenu] = useState<{ name: string; anchor: HTMLElement } | null>(null)

  const graph = useMemo(() => (description ? buildGraph(description) : null), [description])
  const steps = depth >= ALL_STEPS ? Infinity : depth
  const focused = graph && focus && graph.nodes.has(focus) ? focus : null

  const focusSet = useMemo(() => (graph && focused ? neighborhood(graph, focused, steps, direction) : null), [graph, focused, steps, direction])

  // Hovering previews: a node's part of the program (with the focus
  // settings), or a layer's definitions and their cords.
  const hoverSet = useMemo((): Highlight | null => {
    if (!graph || !hover) return null
    if (hover.kind === 'node') return graph.nodes.has(hover.id) ? neighborhood(graph, hover.id, steps, direction) : null
    const nodes = new Set([...graph.nodes.values()].filter(n => n.row === hover.id).map(n => n.id))
    const edges = graph.edges.filter(e => nodes.has(e.from) || nodes.has(e.to))
    for (const e of edges) {
      nodes.add(e.from)
      nodes.add(e.to)
    }
    return { nodes, edges: new Set(edges.map(e => e.id)) }
  }, [graph, hover, steps, direction])
  const highlight = hoverSet ?? focusSet

  const visible = useMemo(() => {
    const v = new Set<string>()
    if (!graph) return v
    for (const n of graph.nodes.values()) {
      if (n.kind !== 'main' && hiddenRows.has(n.row)) continue
      if (n.kind === 'builtin' && !showBuiltins) continue
      if (!showUnreached && !graph.reachable.has(n.id)) continue
      if (isolate && focusSet && !focusSet.nodes.has(n.id)) continue
      v.add(n.id)
    }
    return v
  }, [graph, hiddenRows, showBuiltins, showUnreached, isolate, focusSet])

  const layout = useMemo(() => {
    if (!graph) return null
    // The whole stack stays visible (empty layers too) unless isolating.
    const keep = new Set(isolate && focusSet ? [] : graph.rows.filter(r => r !== MISSING && !hiddenRows.has(r)))
    return layoutGraph(graph, visible, keep)
  }, [graph, visible, isolate, focusSet, hiddenRows])

  if (!active) return null
  if (!description || !graph || !layout) {
    return (
      <Box sx={{ height: '100%', bgcolor: '#0d0d10', color: '#a1a1aa', p: 2, fontSize: '0.8rem' }}>
        Fix the errors in the program to see its graph.
      </Box>
    )
  }

  const colorOf = (row: string) => (row === MAIN ? MAIN_COLOR : row === MISSING ? MISSING_COLOR : layers.find(l => l.name === row)?.color ?? colorFor(row))
  const pureOf = (row: string) => description.layers.find(l => l.name === row)?.pure
  const open = (n: GraphNode) => n.line && onOpen(n.line, n.column ?? 1)
  const toggleRow = (row: string) =>
    setHiddenRows(prev => {
      const next = new Set(prev)
      if (next.has(row)) next.delete(row)
      else next.add(row)
      return next
    })

  const shownEdges = graph.edges.filter(e => layout.nodes.has(e.from) && layout.nodes.has(e.to))
  // Fit shrinks the whole program into the pane (never enlarges it; below
  // MIN_SCALE text gets unreadable, so it scrolls instead). The pane
  // measures 0 while hidden.
  const scale = fit && viewport.w > 0 ? Math.max(MIN_SCALE, Math.min(1, (viewport.w - 8) / layout.width, (viewport.h - 8) / layout.height)) : 1
  const counts = { defs: description.definitions.length, layers: description.layers.length }
  const focusNode = focused ? graph.nodes.get(focused)! : null

  const previewMode = (name: string, mode: BlendMode | null) => {
    const perFunction = { ...blend.perFunction }
    if (mode) perFunction[name] = mode
    else delete perFunction[name]
    onBlendPreview({ ...blend, perFunction })
  }
  const closeModeMenu = () => {
    onBlendPreview(null)
    setModeMenu(null)
  }

  // Definitions of one name, stacked in a column, are joined by a thin
  // line: the same function through the layers.
  const stacks = layout.cols
    .map(col => {
      const ids = [...layout.nodes.keys()].filter(id => graph.nodes.get(id)!.name === col.name && graph.nodes.get(id)!.kind === 'def')
      if (ids.length < 2) return null
      const boxes = ids.map(id => layout.nodes.get(id)!).sort((a, b) => a.y - b.y)
      return { name: col.name, x: col.x + col.w / 2, y1: boxes[0].y + boxes[0].h, y2: boxes[boxes.length - 1].y, mode: graph.modes.get(col.name)?.mode ?? 'override' }
    })
    .filter((s): s is NonNullable<typeof s> => s !== null)

  return (
    <Box
      sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: '#0d0d10', color: '#e4e4e7', minHeight: 0 }}
      // Escape inside the mode menu (a portal, but React events still bubble here) only closes the menu.
      onKeyDown={(e: React.KeyboardEvent) => e.key === 'Escape' && !modeMenu && setFocus(null)}
    >
      {/* Filters: which part of the program to show */}
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, px: 1.5, py: 0.75, bgcolor: '#121216', borderBottom: '1px solid #26262e' }}>
        <Typography sx={{ fontSize: '0.8rem', fontWeight: 600, mr: 0.5 }}>Program graph</Typography>
        <Typography sx={{ fontSize: '0.68rem', color: '#71717a', fontFamily: mono, mr: 1 }}>
          {counts.defs} definition{counts.defs === 1 ? '' : 's'} · {counts.layers} layer{counts.layers === 1 ? '' : 's'}
        </Typography>
        {[...description.layers].reverse().map(l => (
          <Toggle
            key={l.name}
            on={!hiddenRows.has(l.name)}
            color={colorOf(l.name)}
            onClick={() => toggleRow(l.name)}
            onPreview={active => setHover(active && !hiddenRows.has(l.name) ? { kind: 'row', id: l.name } : null)}
            title={`${hiddenRows.has(l.name) ? 'Show' : 'Hide'} ${l.name} in this view (the layer stays active). Hover to see what it touches.`}
          >
            {l.name}
          </Toggle>
        ))}
        <Box sx={{ flex: 1 }} />
        <Toggle on={showBuiltins} onClick={() => setShowBuiltins(v => !v)} title="Show the built-in functions the program uses (map, view, log…)">
          built-ins
        </Toggle>
        <Toggle on={showUnreached} onClick={() => setShowUnreached(v => !v)} title="Show definitions the main expression never reaches">
          unreached
        </Toggle>
        <Toggle on={fit} onClick={() => setFit(v => !v)} title="Shrink the graph to fit the pane; off: actual size, scroll to see the rest">
          fit
        </Toggle>
      </Box>

      {/* Focus: limit the view to one function's part of the program */}
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, px: 1.5, py: 0.6, bgcolor: '#101014', borderBottom: '1px solid #26262e', minHeight: 36 }}>
        {focusNode ? (
          <>
            <Typography sx={{ fontSize: '0.7rem', color: '#71717a', fontFamily: mono }}>focus</Typography>
            <Box component="span" sx={{ fontFamily: mono, fontSize: '0.75rem', fontWeight: 600, color: colorOf(focusNode.row) }}>
              {nodeLabel(focusNode)}
            </Box>
            <Box role="group" aria-label="Direction" sx={{ display: 'inline-flex', ml: 1 }}>
              {(
                [
                  ['calls', 'uses →', 'What it uses, and what those use'],
                  ['callers', '← used by', 'What uses it, and what uses those'],
                  ['both', 'both', 'Both directions'],
                ] as const
              ).map(([value, label, title]) => (
                <Tooltip key={value} title={title} describeChild>
                  <Box
                    component="button"
                    type="button"
                    aria-pressed={direction === value}
                    onClick={() => setDirection(value)}
                    sx={{
                      px: 0.9,
                      py: 0.2,
                      fontFamily: mono,
                      fontSize: '0.68rem',
                      border: '1px solid #3f3f46',
                      ml: '-1px',
                      bgcolor: direction === value ? '#27272a' : 'transparent',
                      color: direction === value ? '#fafafa' : '#a1a1aa',
                      cursor: 'pointer',
                      '&:first-of-type': { borderRadius: '4px 0 0 4px' },
                      '&:last-of-type': { borderRadius: '0 4px 4px 0' },
                    }}
                  >
                    {label}
                  </Box>
                </Tooltip>
              ))}
            </Box>
            <ScrubNumber label="depth" value={depth} min={1} max={ALL_STEPS} defaultValue={1} format={v => (v >= ALL_STEPS ? 'all' : String(v))} onChange={setDepth} />
            <Toggle on={isolate} onClick={() => setIsolate(v => !v)} title="Hide everything outside the focus (instead of dimming it)">
              isolate
            </Toggle>
            {focusNode.line !== undefined && (
              <Toggle on={false} onClick={() => open(focusNode)} title="Show this definition in the code editor">
                open code
              </Toggle>
            )}
            <Toggle on={false} onClick={() => setFocus(null)} title="Show the whole program again (Esc)">
              ✕ clear
            </Toggle>
          </>
        ) : (
          <Typography sx={{ fontSize: '0.7rem', color: '#71717a' }}>
            Click a function to focus on its part of the program · hover to preview · double-click to open its code
          </Typography>
        )}
        {previewing && (
          <Typography sx={{ fontSize: '0.7rem', color: '#00d8ff', ml: 'auto', fontFamily: mono }}>● previewing blend mode: click to apply</Typography>
        )}
      </Box>

      {/* The patch bay */}
      <Box
        sx={{
          flex: 1,
          overflow: 'auto',
          minHeight: 0,
          backgroundImage: 'linear-gradient(to right, rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.03) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
          '& .cord-pulse': { strokeDasharray: '3 15', animation: `${signalFlow} 0.9s linear infinite` },
          '& .graph-move': { transition: 'left .25s ease, top .25s ease, opacity .2s ease, width .25s ease' },
          '& path.cord': { transition: 'opacity .2s ease, d .25s ease' },
          '@media (prefers-reduced-motion: reduce)': {
            '& .cord-pulse': { animation: 'none' },
            '& .graph-move, & path.cord': { transition: 'none' },
          },
        }}
        ref={viewportRef}
        onClick={e => e.target === e.currentTarget && setFocus(null)}
      >
        <Box sx={{ width: layout.width * scale, height: layout.height * scale }}>
          <Box
            sx={{ position: 'relative', width: layout.width, height: layout.height, transform: scale < 1 ? `scale(${scale})` : 'none', transformOrigin: '0 0' }}
            onClick={e => e.target === e.currentTarget && setFocus(null)}
          >
            {/* Layer bands */}
            {layout.rows.map(row => {
              const color = colorOf(row.id)
              const pure = pureOf(row.id)
              const sub = row.id === MAIN ? 'entry point' : row.id === MISSING ? 'unresolved' : pure === undefined ? '' : pure ? 'pure' : 'impure'
              return (
                <Box key={row.id} className="graph-move" sx={{ position: 'absolute', left: 0, top: row.y, width: layout.width, height: row.h, borderTop: '1px solid #1c1c22', bgcolor: `${color}0b`, pointerEvents: 'none' }}>
                  <Box sx={{ width: GUTTER, height: '100%', borderLeft: `3px solid ${color}`, pl: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                    <Box sx={{ fontFamily: mono, fontSize: '0.72rem', fontWeight: 600, color }}>{row.id === MISSING ? 'undefined' : row.id}</Box>
                    {sub && <Box sx={{ fontFamily: mono, fontSize: '0.58rem', color: '#71717a', textTransform: 'uppercase' }}>{sub}</Box>}
                  </Box>
                </Box>
              )
            })}

            {/* Column headers: the function names, with the blend mode of names defined in several layers */}
            {layout.cols
              .filter(c => c.name !== MAIN)
              .map(col => {
                const res = graph.modes.get(col.name)
                const own = blend.perFunction[col.name]
                return (
                  <Box key={col.name} className="graph-move" sx={{ position: 'absolute', left: col.x, top: 4, width: col.w, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 0.5 }}>
                    {res && res.layers.length > 1 ? (
                      <Tooltip describeChild title={`${col.name}() is defined in ${res.layers.join(', ')} (top first). Change how they combine; hover a mode to preview it.`}>
                        <Box
                          component="button"
                          type="button"
                          aria-label={`blend mode of ${col.name}`}
                          onClick={e => setModeMenu({ name: col.name, anchor: e.currentTarget })}
                          sx={{
                            fontFamily: mono,
                            fontSize: '0.62rem',
                            px: 0.6,
                            py: 0.1,
                            borderRadius: 1,
                            cursor: 'pointer',
                            border: '1px solid',
                            borderColor: own ? '#00d8ff' : '#3f3f46',
                            bgcolor: '#16161b',
                            color: own ? '#00d8ff' : '#a1a1aa',
                            whiteSpace: 'nowrap',
                            '&:hover': { borderColor: '#00d8ff' },
                          }}
                        >
                          {col.name}: {res.mode} ▾
                        </Box>
                      </Tooltip>
                    ) : null}
                  </Box>
                )
              })}

            {/* Cords */}
            <svg width={layout.width} height={layout.height} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} aria-hidden>
              <defs>
                <filter id="cord-glow" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="2.5" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>
              {stacks.map(s => (
                <line key={s.name} x1={s.x} x2={s.x} y1={s.y1} y2={s.y2} stroke={s.mode === 'override' ? '#3f3f46' : '#a1a1aa'} strokeWidth={s.mode === 'override' ? 1 : 1.5} strokeDasharray={s.mode === 'override' ? '2 3' : undefined} />
              ))}
              {shownEdges.map(e => {
                const from = layout.nodes.get(e.from)!
                const to = layout.nodes.get(e.to)!
                const { d, arrow } = cordPath(from, to, layout.nodes.values())
                const missing = graph.nodes.get(e.to)!.kind === 'missing'
                const color = missing ? MISSING_COLOR : colorOf(graph.nodes.get(e.from)!.row)
                const lit = !!highlight?.edges.has(e.id)
                const dim = !!highlight && !lit
                const opacity = dim ? 0.08 : lit ? 1 : 0.55
                const { dash, width } = cordStyle(e, missing)
                return (
                  <g key={e.id}>
                    <path className="cord" d={d} fill="none" stroke={color} strokeWidth={width} strokeDasharray={dash} strokeLinecap="round" opacity={opacity} filter={lit ? 'url(#cord-glow)' : undefined} />
                    {arrow && <path className="cord" d={arrow} fill={color} opacity={opacity} />}
                    {lit && <path className="cord cord-pulse" d={d} fill="none" stroke="#ffffff" strokeOpacity={0.85} strokeWidth={1.6} strokeLinecap="round" />}
                    <path d={d} fill="none" stroke="transparent" strokeWidth={10} style={{ pointerEvents: dim ? 'none' : 'stroke' }}>
                      <title>{describeEdge(graph, e)}</title>
                    </path>
                  </g>
                )
              })}
            </svg>

            {/* Nodes */}
            {[...layout.nodes.entries()].map(([id, box]) => {
              const n = graph.nodes.get(id)!
              const color = colorOf(n.row)
              const lit = !!highlight?.nodes.has(id)
              const dim = !!highlight && !lit
              const incoming = (graph.in.get(id) ?? []).filter(e => layout.nodes.has(e.from))
              const outgoing = (graph.out.get(id) ?? []).filter(e => layout.nodes.has(e.to))
              const unreachedShadow = !!n.shadowedBy && incoming.length === 0
              const quiet = n.kind === 'builtin'
              return (
                <Tooltip key={id} title={<NodeTip g={graph} n={n} />} describeChild enterDelay={700} placement="top">
                  <Box
                    component="button"
                    type="button"
                    className="graph-move"
                    aria-label={nodeLabel(n)}
                    aria-pressed={focused === id}
                    onClick={() => setFocus(focused === id ? null : id)}
                    onDoubleClick={() => {
                      setFocus(id)
                      open(n)
                    }}
                    onMouseEnter={() => setHover({ kind: 'node', id })}
                    onMouseLeave={() => setHover(null)}
                    sx={{
                      position: 'absolute',
                      left: box.x,
                      top: box.y,
                      width: box.w,
                      height: box.h,
                      px: 1.5,
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      alignItems: 'flex-start',
                      textAlign: 'left',
                      borderRadius: 1.5,
                      border: '1px solid',
                      borderStyle: quiet || n.kind === 'missing' || !graph.reachable.has(id) ? 'dashed' : 'solid',
                      borderColor: focused === id || lit ? color : `${color}88`,
                      bgcolor: quiet ? '#131317' : '#18181d',
                      boxShadow: focused === id ? `0 0 0 1px ${color}, 0 0 14px ${color}66` : '0 6px 16px -8px rgba(0,0,0,0.8)',
                      opacity: dim ? 0.28 : unreachedShadow ? 0.5 : 1,
                      cursor: 'pointer',
                      color: '#f4f4f5',
                      font: 'inherit',
                      '&:hover': { borderColor: color },
                      '&:focus-visible': { outline: '1px solid #00d8ff', outlineOffset: 2 },
                    }}
                  >
                    {n.kind !== 'main' && <Port side="in" color={color} lit={lit} connected={incoming.length > 0} />}
                    <Box
                      component="span"
                      sx={{
                        fontFamily: mono,
                        fontSize: '11px',
                        fontWeight: 600,
                        lineHeight: 1.3,
                        whiteSpace: 'nowrap',
                        color: n.kind === 'missing' ? '#fca5a5' : quiet ? '#a1a1aa' : '#fafafa',
                        textDecoration: unreachedShadow ? 'line-through' : 'none',
                      }}
                    >
                      {nodeLabel(n)}
                    </Box>
                    <Box component="span" sx={{ fontFamily: mono, fontSize: '9px', lineHeight: 1.3, whiteSpace: 'nowrap', color: n.shadowedBy ? '#a1a1aa' : '#71717a' }}>
                      {nodeSubtitle(n)}
                    </Box>
                    {n.kind !== 'builtin' && n.kind !== 'missing' && <Port side="out" color={color} lit={lit} connected={outgoing.length > 0} />}
                  </Box>
                </Tooltip>
              )
            })}
          </Box>
        </Box>
      </Box>

      {/* Legend */}
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 2, px: 1.5, py: 0.5, bgcolor: '#121216', borderTop: '1px solid #26262e', fontFamily: mono, fontSize: '0.62rem', color: '#71717a' }}>
        {Object.entries(CORD_STYLES).map(([kind, s]) => (
          <Box key={kind} component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}>
            <svg width="28" height="8" aria-hidden>
              <line x1="2" y1="4" x2="26" y2="4" stroke={kind === 'missing' ? MISSING_COLOR : '#a1a1aa'} strokeWidth={s.width} strokeDasharray={s.dash} strokeLinecap="round" />
            </svg>
            {s.label}
          </Box>
        ))}
        <Box component="span" sx={{ ml: 'auto' }}>
          a column is one function through the layers
        </Box>
      </Box>

      <Menu anchorEl={modeMenu?.anchor} open={!!modeMenu} onClose={closeModeMenu}>
        {modeMenu && [
          <MenuItem
            key="default"
            selected={!blend.perFunction[modeMenu.name]}
            onMouseEnter={() => previewMode(modeMenu.name, null)}
            onFocus={() => previewMode(modeMenu.name, null)}
            onClick={() => {
              closeModeMenu()
              onFunctionModeChange(modeMenu.name, null)
            }}
          >
            <ListItemText primary={`default (${blend.mode})`} secondary="Follow the stack's blend mode" />
          </MenuItem>,
          ...BLEND_MODES.map(m => (
            <MenuItem
              key={m.value}
              selected={blend.perFunction[modeMenu.name] === m.value}
              onMouseEnter={() => previewMode(modeMenu.name, m.value)}
              onFocus={() => previewMode(modeMenu.name, m.value)}
              onClick={() => {
                closeModeMenu()
                onFunctionModeChange(modeMenu.name, m.value)
              }}
            >
              <ListItemText primary={m.label} secondary={m.help} />
            </MenuItem>
          )),
        ]}
      </Menu>
    </Box>
  )
}

export default ProgramGraph
