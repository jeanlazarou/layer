import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Divider, GlobalStyles, ListItemText, ListSubheader, Menu, MenuItem, Tooltip, Typography } from '@mui/material'
import { keyframes } from '@mui/material/styles'
import type { BlendMode, BlendSettings, Description, Layer, PreviewOutcome, Reference } from '../types'
import { BLEND_MODES } from '../types'
import { colorFor } from '../program'
import {
  buildGraph,
  cordPath,
  describePatch,
  GUTTER,
  HEADER,
  layoutGraph,
  MAIN,
  MISSING,
  neighborhood,
  nodeLabel,
  nowhereToPlug,
  nodeSubtitle,
  patchTargets,
  type Box as Rect,
  type Direction,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type Layout,
  type PatchTargets,
} from '../graph'
import ScrubNumber from './ScrubNumber'
import BlendDial, { shortResult, type ModeResult } from './BlendDial'
import RadialMenu, { type RadialItem } from './RadialMenu'

// The whole program as a patch bay: definitions are modules, references are
// patch cords from a caller's output port to the input port of the
// definition that answers it. Focusing a node limits the view to its part of
// the program; hovering previews before committing. Cords can be re-plugged
// (the code is rewritten), empty sockets add a definition to a layer, and a
// node's radial menu (right-click) gathers what can be done with it.

/** Depth value meaning "follow every step". */
const ALL_STEPS = 6
const MIN_SCALE = 0.55
/** Width of the label that follows a dragged cord. */
const LABEL_W = 320
/** Comparing modes stops after a run slower than this: programs run on the main thread. */
const SLOW_PREVIEW_MS = 150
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
  /** The description shows a preview (a blend mode, a layer toggled), not the current program. */
  previewing: boolean
  /** What is previewed when it is a layer toggled from the layer stack: "without debug". */
  previewLabel: string | null
  layers: Layer[]
  blend: BlendSettings
  /** Open the code at a position of the assembled program. */
  onOpen: (line: number, column: number) => void
  onFunctionModeChange: (name: string, mode: BlendMode | null) => void
  /** Show the program as it would be with these blend settings; null stops previewing. */
  onBlendPreview: (blend: BlendSettings | null) => void
  /** What the program returns with these blend settings (a run without lasting effects). */
  previewRun: (blend: BlendSettings) => Promise<PreviewOutcome>
  /** Point every use of a reference at a layer's definition (null: through the stack). Returns an error or null. */
  onRepatch: (ref: Reference, to: string | null, label: string) => string | null
  /** Add `fn name(params) = lower.name(params)` to a layer. Returns an error or null. */
  onAddPassThrough: (layer: string, name: string, params: string[], lower: string) => string | null
  /** Wrap a layer's definition of `name` in a new layer just above it. Returns an error or null. */
  onWrapInLayer: (layer: string, name: string, params: string[]) => string | null
  /** Turn a layer off, as its eye in the layer stack does. Returns an error or null. */
  onHideLayer: (layer: string) => string | null
  /** The last edit made from the graph, while it can be undone. */
  lastEdit: { label: string; undo: () => void } | null
}

/** Where a dragged cord would be plugged in. */
type Drop = { kind: 'node'; id: string; layer: string } | { kind: 'stack' }

/** An empty socket: a layer that could define a name the layers below it define. */
interface Slot {
  row: string
  name: string
  params: string[]
  /** The nearest layer below that defines the name: the pass-through calls it. */
  lower: string
  x: number
  y: number
}

/** The "through the stack" pad shown above a column while a cord is dragged. */
function stackPad(layout: Layout, name: string): Rect | null {
  const col = layout.cols.find(c => c.name === name)
  if (!col) return null
  const w = Math.max(col.w, 132)
  return { x: col.x + (col.w - w) / 2, y: 3, w, h: HEADER - 7 }
}

const inside = (b: Rect, p: { x: number; y: number }, margin: number) =>
  p.x >= b.x - margin && p.x <= b.x + b.w + margin && p.y >= b.y - margin && p.y <= b.y + b.h + margin

/**
 * Empty cells a definition can be added to: a layer above the nearest one
 * defining the name, for names that resolve by override (adding a
 * pass-through then changes nothing until it is edited; in chain, collect or
 * fallback it would join the combination).
 */
function emptySlots(g: Graph, d: Description, layout: Layout): Slot[] {
  const slots: Slot[] = []
  for (const col of layout.cols) {
    const res = g.modes.get(col.name)
    if (col.name === MAIN || !res || res.mode !== 'override') continue
    for (const row of layout.rows) {
      const at = d.layers.findIndex(l => l.name === row.id) // bottom first
      if (at < 0 || d.layers[at].defines.includes(col.name)) continue
      const lower = d.layers
        .slice(0, at)
        .reverse()
        .find(l => l.defines.includes(col.name))
      const def = lower && g.nodes.get(`${lower.name}.${col.name}`)
      if (!lower || !def) continue
      slots.push({ row: row.id, name: col.name, params: def.params, lower: lower.name, x: col.x + col.w / 2, y: row.y + row.h / 2 })
    }
  }
  return slots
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

/** A mode menu item's second line: what the mode does, and what the program returns with it. */
function ModeSecondary({ help, result }: { help: string; result: ModeResult }) {
  const r = shortResult(result, 80)
  return (
    <>
      {help}
      <Box component="span" sx={{ display: 'block', fontFamily: mono, fontSize: '0.7rem', color: { value: 'text.secondary', error: 'warning.dark', none: 'text.disabled' }[r.tone] }}>
        {r.text}
      </Box>
    </>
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

const ProgramGraph: React.FC<ProgramGraphProps> = ({
  active,
  description,
  previewing,
  previewLabel,
  layers,
  blend,
  onOpen,
  onFunctionModeChange,
  onBlendPreview,
  previewRun,
  onRepatch,
  onAddPassThrough,
  onWrapInLayer,
  onHideLayer,
  lastEdit,
}) => {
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
  // Re-patching: a cord being dragged (in canvas coordinates), or the menu of a clicked cord.
  // x, y in canvas coordinates; cx, cy on screen (for the label).
  const [cordDrag, setCordDrag] = useState<{ edge: GraphEdge; targets: PatchTargets; x: number; y: number; cx: number; cy: number; over: Drop | null } | null>(null)
  const [cordMenu, setCordMenu] = useState<{ edge: GraphEdge; targets: PatchTargets; left: number; top: number } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // What the program returns with each mode of one function (dial, mode menu).
  const [modeResults, setModeResults] = useState<{ name: string; results: Partial<Record<BlendMode, ModeResult>> } | null>(null)
  const resultsRun = useRef(0)
  const [dialTurning, setDialTurning] = useState(false)
  // A node's radial menu: where it opened, and how (a held right button, the keyboard).
  const [radial, setRadial] = useState<{ id: string; x: number; y: number; pressed: boolean; keyboard: boolean; opener: HTMLElement } | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const endDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => endDrag.current?.(), [])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(t)
  }, [notice])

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

  const withMode = (name: string, mode: BlendMode | null): BlendSettings => {
    const perFunction = { ...blend.perFunction }
    if (mode) perFunction[name] = mode
    else delete perFunction[name]
    return { ...blend, perFunction }
  }
  const previewMode = (name: string, mode: BlendMode | null) => onBlendPreview(withMode(name, mode))

  // Run the program once per mode of `name`, one after the other; after a
  // slow run the remaining modes are not run.
  const compareModes = async (name: string) => {
    const run = ++resultsRun.current
    const results: Partial<Record<BlendMode, ModeResult>> = {}
    setModeResults({ name, results: { ...results } })
    for (const { value } of BLEND_MODES) {
      const started = performance.now()
      results[value] = await previewRun(withMode(name, value))
      if (run !== resultsRun.current) return
      const slow = performance.now() - started > SLOW_PREVIEW_MS
      if (slow) for (const m of BLEND_MODES) results[m.value] ??= 'slow'
      setModeResults({ name, results: { ...results } })
      if (slow) return
    }
  }
  const resultsOf = (name: string) => (modeResults?.name === name ? modeResults.results : {})
  const closeModeMenu = () => {
    onBlendPreview(null)
    setModeMenu(null)
  }

  // ── Re-patching ──
  const patch = (edge: GraphEdge, to: string | null) => setNotice(onRepatch(edge.ref, to, describePatch(graph, edge, to).label))
  const addSlot = (slot: Slot) => setNotice(onAddPassThrough(slot.row, slot.name, slot.params, slot.lower))

  // ── Radial menu ──
  // Always the same actions in the same places; the ones that don't apply say why.
  const radialItems = (n: GraphNode): RadialItem[] => {
    const res = graph.modes.get(n.name)
    const layerRow = n.kind === 'def' || n.kind === 'builtin'
    const definers = res?.layers ?? []
    const wrapWhy =
      n.kind === 'main'
        ? 'the main expression is not a function'
        : n.kind === 'builtin'
          ? `built-ins are not wrapped from here: define ${n.name} in a layer to change it`
          : n.kind === 'missing'
            ? `${n.name} is not defined anywhere`
            : res && res.mode !== 'override'
              ? `${n.name} combines its definitions (${res.mode}): another one would join the combination and change the result`
              : n.shadowedBy
                ? `${n.shadowedBy}.${n.name} answers calls to ${n.name}: wrap that one`
                : null
    const hideWhy = !layerRow ? 'it is not in a layer' : n.row === 'core' ? 'core is always active' : null
    return [
      {
        id: 'focus',
        label: focused === n.id ? 'unfocus' : 'focus',
        hint: focused === n.id ? 'show the whole program again' : `show only ${nodeLabel(n)}'s part of the program`,
      },
      n.line !== undefined
        ? { id: 'open', label: 'open code', hint: n.kind === 'missing' ? 'where it is first used' : 'in the code editor' }
        : { id: 'open', label: 'open code', hint: 'a built-in has no code to open', disabled: true },
      wrapWhy
        ? { id: 'wrap', label: 'wrap in a layer', hint: wrapWhy, disabled: true }
        : {
            id: 'wrap',
            label: 'wrap in a layer',
            hint: `add a layer above ${n.row} with ${n.name}(${n.params.join(', ')}) = ${n.row}.${n.name}(…): it answers in its place and does the same until you edit it`,
          },
      definers.length > 1 && n.kind === 'def'
        ? { id: 'blend', label: 'blend mode', hint: `${n.name}: ${res!.mode} — how its ${definers.length} definitions combine` }
        : { id: 'blend', label: 'blend mode', hint: n.kind === 'def' ? `only ${n.row} defines ${n.name}: there is nothing to combine` : 'only for functions defined in several layers', disabled: true },
      hideWhy
        ? { id: 'hide', label: 'hide layer', hint: hideWhy, disabled: true }
        : { id: 'hide', label: `hide ${n.row}`, hint: `turn ${n.row} off, as its eye in the layer stack does (undo here)` },
      layerRow
        ? { id: 'hide-row', label: 'hide row', hint: `hide ${n.row} in this view only: the layer stays active` }
        : { id: 'hide-row', label: 'hide row', hint: 'only layer rows can be hidden', disabled: true },
    ]
  }
  const openRadial = (n: GraphNode, at: { x: number; y: number }, how: { pressed: boolean; keyboard: boolean }, opener: HTMLElement) => {
    setHover(null)
    setRadial({ id: n.id, ...at, ...how, opener })
  }
  const closeRadial = (refocus: boolean) => {
    if (refocus) radial?.opener.focus()
    setRadial(null)
  }
  const radialAction = (n: GraphNode, action: string) => {
    closeRadial(true)
    if (action === 'focus') setFocus(focused === n.id ? null : n.id)
    else if (action === 'open') {
      setFocus(n.id)
      open(n)
    } else if (action === 'wrap') setNotice(onWrapInLayer(n.row, n.name, n.params))
    else if (action === 'blend') {
      const chip = canvasRef.current?.querySelector<HTMLElement>(`[data-blend-chip="${CSS.escape(n.name)}"]`)
      if (chip) {
        setModeMenu({ name: n.name, anchor: chip })
        void compareModes(n.name)
      }
    } else if (action === 'hide') setNotice(onHideLayer(n.row))
    else if (action === 'hide-row') toggleRow(n.row)
  }
  const radialNode = radial ? graph.nodes.get(radial.id) : undefined

  // Press on a cord: a drag re-plugs its end, a click opens its menu.
  const grabCord = (event: React.PointerEvent, edge: GraphEdge) => {
    if (event.button !== 0 || previewing) return
    event.preventDefault()
    endDrag.current?.()
    const options = patchTargets(graph, edge, layout.nodes.keys())
    // Dropping the cord back on its own end changes nothing (pinning it is in the menu).
    const targets = { ...options, nodes: options.nodes.filter(id => id !== edge.to) }
    const pad = targets.stack ? stackPad(layout, edge.ref.name) : null
    const start = { x: event.clientX, y: event.clientY }
    let moved = false
    const local = (e: PointerEvent) => {
      const r = canvasRef.current!.getBoundingClientRect()
      return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }
    }
    const hit = (p: { x: number; y: number }): Drop | null => {
      for (const id of targets.nodes) if (inside(layout.nodes.get(id)!, p, 8)) return { kind: 'node', id, layer: graph.nodes.get(id)!.row }
      return pad && inside(pad, p, 6) ? { kind: 'stack' } : null
    }
    const move = (e: PointerEvent) => {
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return
      if (!moved) setHover(null)
      moved = true
      const p = local(e)
      setCordDrag({ edge, targets, ...p, cx: e.clientX, cy: e.clientY, over: hit(p) })
    }
    const up = (e: PointerEvent) => {
      stop()
      if (!moved) {
        setCordMenu({ edge, targets: options, left: e.clientX, top: e.clientY })
        return
      }
      const over = hit(local(e))
      if (over) patch(edge, over.kind === 'node' ? over.layer : null)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation() // cancels the drag only, not the focus
      stop()
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('keydown', key, true)
      document.body.classList.remove('graph-grabbing')
      endDrag.current = null
      setCordDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('keydown', key, true)
    document.body.classList.add('graph-grabbing')
    endDrag.current = stop
  }

  const dragPatch = cordDrag?.over ? describePatch(graph, cordDrag.edge, cordDrag.over.kind === 'node' ? cordDrag.over.layer : null) : null
  const dragBlocked = cordDrag ? nowhereToPlug(graph, cordDrag.edge, cordDrag.targets) : null
  const liveCord = (() => {
    if (!cordDrag) return null
    const from = layout.nodes.get(cordDrag.edge.from)!
    const a = { x: from.x + from.w, y: from.y + from.h / 2 }
    let b = { x: cordDrag.x, y: cordDrag.y }
    const over = cordDrag.over
    if (over?.kind === 'node') {
      const t = layout.nodes.get(over.id)!
      b = { x: t.x, y: t.y + t.h / 2 }
    } else if (over?.kind === 'stack') {
      const pad = stackPad(layout, cordDrag.edge.ref.name)!
      b = { x: pad.x + pad.w / 2, y: pad.y + pad.h }
    }
    const dx = Math.max(36, Math.abs(b.x - a.x) * 0.5)
    return { d: `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`, b, color: colorOf(graph.nodes.get(cordDrag.edge.from)!.row) }
  })()
  const slots = cordDrag ? [] : emptySlots(graph, description, layout)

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
      onKeyDown={(e: React.KeyboardEvent) => e.key === 'Escape' && !modeMenu && !cordMenu && setFocus(null)}
    >
      <GlobalStyles styles={{ 'body.graph-grabbing, body.graph-grabbing *': { cursor: 'grabbing !important', userSelect: 'none' } }} />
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
          !lastEdit &&
          !notice &&
          !previewing && (
            <Typography sx={{ fontSize: '0.7rem', color: '#71717a' }}>
              Click a function to focus on its part of the program · double-click to open its code · right-click for more · drag a cord onto another definition to re-patch it · ＋ adds a definition
            </Typography>
          )
        )}
        <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', gap: 1 }}>
          {previewing && (
            <Typography sx={{ fontSize: '0.7rem', color: '#00d8ff', fontFamily: mono }}>
              ● previewing {previewLabel ? `${previewLabel} · click the eye to apply` : `blend mode: ${dialTurning ? 'release to apply · Esc cancels' : 'click to apply'}`}
            </Typography>
          )}
          {notice && (
            <Typography role="alert" sx={{ fontSize: '0.7rem', color: '#fbbf24', fontFamily: mono }}>
              {notice}
            </Typography>
          )}
          {lastEdit && !notice && (
            <>
              <Typography role="status" sx={{ fontSize: '0.7rem', color: '#a1a1aa', fontFamily: mono }}>
                ✓ {lastEdit.label}
              </Typography>
              <Toggle on={false} onClick={lastEdit.undo} title="Undo this change to the code">
                undo
              </Toggle>
            </>
          )}
        </Box>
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
          '& .graph-slot': { opacity: highlight ? 0.35 : 1 },
          '& .graph-slot:hover, & .graph-slot:focus-visible': { opacity: 1 },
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
            ref={canvasRef}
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
                if (cordDrag?.targets.stack && cordDrag.edge.ref.name === col.name) {
                  const pad = stackPad(layout, col.name)!
                  const over = cordDrag.over?.kind === 'stack'
                  return (
                    <Box
                      key={col.name}
                      sx={{
                        position: 'absolute',
                        left: pad.x,
                        top: pad.y,
                        width: pad.w,
                        height: pad.h,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: 1,
                        border: `1px ${over ? 'solid' : 'dashed'} #00d8ff`,
                        bgcolor: over ? '#00d8ff26' : '#00d8ff0d',
                        color: '#00d8ff',
                        fontFamily: mono,
                        fontSize: '0.62rem',
                        whiteSpace: 'nowrap',
                        boxShadow: over ? '0 0 12px #00d8ff66' : 'none',
                      }}
                    >
                      ↧ {col.name} through the stack
                    </Box>
                  )
                }
                return (
                  <Box key={col.name} className="graph-move" sx={{ position: 'absolute', left: col.x, top: 4, width: col.w, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 0.5 }}>
                    {res && res.layers.length > 1 && (
                      <BlendDial
                        name={col.name}
                        mode={own ?? blend.mode} // the applied mode, not a previewed one
                        explicit={!!own}
                        stackMode={blend.mode}
                        results={resultsOf(col.name)}
                        onTurnStart={() => {
                          setDialTurning(true)
                          void compareModes(col.name)
                        }}
                        onTurnEnd={() => setDialTurning(false)}
                        onPreview={mode => (mode ? previewMode(col.name, mode) : onBlendPreview(null))}
                        onChange={mode => onFunctionModeChange(col.name, mode)}
                      />
                    )}
                    {res && res.layers.length > 1 ? (
                      <Tooltip describeChild title={`${col.name}() is defined in ${res.layers.join(', ')} (top first). Change how they combine; hover a mode to preview it.`}>
                        <Box
                          component="button"
                          type="button"
                          aria-label={`blend mode of ${col.name}`}
                          data-blend-chip={col.name}
                          onClick={e => {
                            setModeMenu({ name: col.name, anchor: e.currentTarget })
                            void compareModes(col.name)
                          }}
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
                const lit = !cordDrag && !!highlight?.edges.has(e.id)
                const dim = cordDrag ? true : !!highlight && !lit
                const dragged = cordDrag?.edge.id === e.id
                const opacity = dragged ? 0.2 : dim ? 0.08 : lit ? 1 : 0.55
                const { dash, width } = cordStyle(e, missing)
                const canMove = nowhereToPlug(graph, e, patchTargets(graph, e, layout.nodes.keys())) === null
                return (
                  <g key={e.id}>
                    <path className="cord" d={d} fill="none" stroke={color} strokeWidth={width} strokeDasharray={dash} strokeLinecap="round" opacity={opacity} filter={lit ? 'url(#cord-glow)' : undefined} />
                    {arrow && <path className="cord" d={arrow} fill={color} opacity={opacity} />}
                    {lit && <path className="cord cord-pulse" d={d} fill="none" stroke="#ffffff" strokeOpacity={0.85} strokeWidth={1.6} strokeLinecap="round" />}
                    <path
                      d={d}
                      data-cord={e.id}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={10}
                      style={{ pointerEvents: dim ? 'none' : 'stroke', cursor: 'grab' }}
                      onPointerDown={event => grabCord(event, e)}
                    >
                      <title>{`${describeEdge(graph, e)}\n${canMove ? 'Drag onto another definition to re-patch · click for options' : 'Click for options'}`}</title>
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
              const candidate = !!cordDrag?.targets.nodes.includes(id)
              const plugged = cordDrag?.over?.kind === 'node' && cordDrag.over.id === id
              const faded = cordDrag ? !candidate && id !== cordDrag.edge.from : dim
              return (
                <Tooltip key={id} title={radial ? '' : <NodeTip g={graph} n={n} />} describeChild disableInteractive enterDelay={700} placement="top">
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
                    onPointerDown={e => {
                      if (e.button !== 2 || cordDrag) return
                      e.preventDefault()
                      openRadial(n, { x: e.clientX, y: e.clientY }, { pressed: true, keyboard: false }, e.currentTarget)
                    }}
                    onMouseDown={e => e.button === 2 && e.preventDefault()} // keep the focus in the menu
                    onContextMenu={e => e.preventDefault()}
                    onKeyDown={e => {
                      if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
                      e.preventDefault()
                      const r = e.currentTarget.getBoundingClientRect()
                      openRadial(n, { x: r.left + r.width / 2, y: r.top + r.height / 2 }, { pressed: false, keyboard: true }, e.currentTarget)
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
                      outline: candidate ? `2px ${plugged ? 'solid' : 'dashed'} #00d8ff` : undefined,
                      outlineOffset: 3,
                      boxShadow: plugged
                        ? '0 0 16px #00d8ff88'
                        : focused === id
                            ? `0 0 0 1px ${color}, 0 0 14px ${color}66`
                            : '0 6px 16px -8px rgba(0,0,0,0.8)',
                      opacity: faded ? 0.28 : unreachedShadow && !candidate ? 0.5 : 1,
                      pointerEvents: cordDrag ? 'none' : 'auto',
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

            {/* Empty sockets: add a pass-through definition to a layer */}
            {slots.map(slot => {
              const color = colorOf(slot.row)
              return (
                <Tooltip
                  key={`${slot.row}.${slot.name}`}
                  describeChild
                  disableInteractive
                  title={`Add ${slot.row}.${slot.name}, calling ${slot.lower}.${slot.name} for now: nothing changes until you edit it. Double-click the new node to open its code.`}
                >
                  <Box
                    component="button"
                    type="button"
                    aria-label={`add ${slot.row}.${slot.name}`}
                    className="graph-move graph-slot"
                    onClick={() => addSlot(slot)}
                    sx={{
                      position: 'absolute',
                      left: slot.x - 9,
                      top: slot.y - 9,
                      width: 18,
                      height: 18,
                      p: 0,
                      borderRadius: '50%',
                      border: '1px dashed #3f3f46',
                      bgcolor: '#0d0d10',
                      color: '#52525b',
                      fontFamily: mono,
                      fontSize: '12px',
                      lineHeight: '16px',
                      cursor: 'pointer',
                      '&:hover, &:focus-visible': { borderColor: color, borderStyle: 'solid', color, bgcolor: '#18181d', outline: 'none', boxShadow: `0 0 8px ${color}66` },
                    }}
                  >
                    +
                  </Box>
                </Tooltip>
              )
            })}

            {/* The cord being re-plugged */}
            {cordDrag && liveCord && (
              <svg width={layout.width} height={layout.height} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} aria-hidden>
                <path d={liveCord.d} fill="none" stroke={liveCord.color} strokeWidth={2.4} strokeLinecap="round" filter="url(#cord-glow)" />
                <circle cx={liveCord.b.x} cy={liveCord.b.y} r={5} fill={cordDrag.over ? '#00d8ff' : liveCord.color} stroke="#0d0d10" strokeWidth={1.5} />
              </svg>
            )}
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

      {/* What dropping the dragged cord would do: outside the scaled canvas, so it stays readable */}
      {cordDrag && (
        <Box
          sx={{
            position: 'fixed',
            // Beside the pointer, on the side with room.
            left: cordDrag.cx + 14 + LABEL_W > window.innerWidth ? cordDrag.cx - 14 - LABEL_W : cordDrag.cx + 14,
            top: cordDrag.cy + 110 > window.innerHeight ? cordDrag.cy - 110 : cordDrag.cy + 14,
            width: 'max-content',
            maxWidth: LABEL_W,
            px: 1,
            py: 0.5,
            borderRadius: 1,
            bgcolor: '#18181dee',
            border: '1px solid #3f3f46',
            fontFamily: mono,
            fontSize: '0.66rem',
            color: '#e4e4e7',
            pointerEvents: 'none',
            zIndex: 1500,
          }}
        >
          {dragBlocked ? (
            <Box sx={{ color: '#fbbf24' }}>{dragBlocked}</Box>
          ) : dragPatch ? (
            <>
              <Box sx={{ fontWeight: 600 }}>
                {dragPatch.label}
                {cordDrag.edge.ref.count > 1 ? ` · ${cordDrag.edge.ref.count} uses` : ''}
              </Box>
              <Box sx={{ color: '#a1a1aa' }}>{dragPatch.meaning}</Box>
              {dragPatch.selfCall && <Box sx={{ color: '#fbbf24' }}>⟲ it would call itself</Box>}
            </>
          ) : (
            <Box sx={{ color: '#a1a1aa' }}>
              Drop on a highlighted definition of {cordDrag.edge.ref.name}
              {cordDrag.targets.stack ? ', or on “through the stack” above its column' : ''} · Esc cancels
            </Box>
          )}
        </Box>
      )}

      {radial && radialNode && (
        <RadialMenu
          x={radial.x}
          y={radial.y}
          title={nodeLabel(radialNode)}
          color={colorOf(radialNode.row)}
          items={radialItems(radialNode)}
          pressed={radial.pressed}
          keyboard={radial.keyboard}
          onSelect={action => radialAction(radialNode, action)}
          onClose={() => closeRadial(true)}
        />
      )}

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
            <ListItemText primary={`default (${blend.mode})`} secondary={<ModeSecondary help="Follow the stack's blend mode" result={resultsOf(modeMenu.name)[blend.mode]} />} />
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
              <ListItemText primary={m.label} secondary={<ModeSecondary help={m.help} result={resultsOf(modeMenu.name)[m.value]} />} />
            </MenuItem>
          )),
        ]}
      </Menu>

      <Menu
        open={!!cordMenu}
        onClose={() => setCordMenu(null)}
        anchorReference="anchorPosition"
        anchorPosition={cordMenu ? { top: cordMenu.top, left: cordMenu.left } : undefined}
        MenuListProps={{ 'aria-label': 'Re-patch' }}
      >
        {cordMenu && cordMenuItems(cordMenu.edge, cordMenu.targets)}
      </Menu>
    </Box>
  )

  function cordMenuItems(edge: GraphEdge, targets: PatchTargets) {
    const r = edge.ref
    const close = () => setCordMenu(null)
    const item = (to: string | null) => {
      const p = describePatch(graph!, edge, to)
      return (
        <MenuItem
          key={to ?? '(stack)'}
          onClick={() => {
            close()
            patch(edge, to)
          }}
        >
          <ListItemText
            primary={to ? `${to}.${r.name}` : `${r.name} (through the stack)`}
            secondary={`${p.meaning}${p.selfCall ? ' · it would call itself' : ''}`}
            primaryTypographyProps={{ fontFamily: mono, fontSize: '0.8rem' }}
          />
        </MenuItem>
      )
    }
    const choices = [...targets.nodes.map(id => graph!.nodes.get(id)!.row), ...(targets.stack ? [null] : [])]
    const blocked = nowhereToPlug(graph!, edge, targets)
    return [
      <ListSubheader key="title" sx={{ lineHeight: '32px', fontFamily: mono, fontSize: '0.72rem' }}>
        {nodeLabel(graph!.nodes.get(edge.from)!)} → {r.qualifier ? `${r.qualifier}.` : ''}
        {r.name}
        {r.call ? '()' : ''}
        {r.count > 1 ? ` · ${r.count} uses` : ''}
        {choices.length > 0 ? ' · re-patch to' : ''}
      </ListSubheader>,
      ...choices.map(item),
      ...(blocked
        ? [
            <Box key="blocked" sx={{ px: 2, py: 1, maxWidth: 380, fontSize: '0.75rem', color: 'text.secondary' }}>
              {blocked}
            </Box>,
          ]
        : []),
      <Divider key="divider" />,
      <MenuItem
        key="open"
        onClick={() => {
          close()
          onOpen(r.line, r.column)
        }}
      >
        <ListItemText primary="Open the code" secondary={`where ${nodeLabel(graph!.nodes.get(edge.from)!)} uses it${r.count > 1 ? ' first' : ''}`} />
      </MenuItem>,
    ]
  }
}

export default ProgramGraph
