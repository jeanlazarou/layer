// The program graph: every definition of the active layers as a node, every
// reference as a cord to the definition(s) that answer it. Rows are the
// layers (top of the stack first, under the main expression); columns are
// function names, so the definitions of one name sit above each other like
// the same pixel in stacked image layers.
import type { BlendMode, Description, Reference } from './types'

export const MAIN = 'main'
/** Row of names nothing defines. */
export const MISSING = '?'

export type Direction = 'calls' | 'callers' | 'both'

export interface GraphNode {
  /** 'main', 'core.power', or '?.typo' for an undefined name. */
  id: string
  kind: 'main' | 'def' | 'builtin' | 'missing'
  /** The layer, MAIN or MISSING. */
  row: string
  /** The column: the function name (MAIN for the main expression). */
  name: string
  params: string[]
  /** Program position to open: the definition, or a missing name's first use. */
  line?: number
  column?: number
  /** Override only: the layer whose definition unqualified calls reach instead. */
  shadowedBy?: string
}

export interface GraphEdge {
  id: string
  from: string
  to: string
  ref: Reference
}

export interface Graph {
  nodes: Map<string, GraphNode>
  edges: GraphEdge[]
  out: Map<string, GraphEdge[]>
  in: Map<string, GraphEdge[]>
  /** MAIN, the active layers top first, then MISSING when a name is undefined. */
  rows: string[]
  /** Column order: user functions as main reaches them, then the others, then built-ins, then undefined names. */
  names: string[]
  /** How each user-defined name resolves (from Description.resolutions). */
  modes: Map<string, { mode: BlendMode; layers: string[] }>
  /** Nodes the main expression reaches, directly or not. */
  reachable: Set<string>
}

export function nodeLabel(n: GraphNode): string {
  if (n.kind === 'main' || n.kind === 'missing') return n.name
  return `${n.row}.${n.name}`
}

export function nodeSubtitle(n: GraphNode): string {
  switch (n.kind) {
    case 'main':
      return 'expression'
    case 'builtin':
      return 'built-in'
    case 'missing':
      return 'undefined'
    default:
      return `(${n.params.join(', ')})`
  }
}

export function buildGraph(d: Description): Graph {
  const nodes = new Map<string, GraphNode>()
  const edges: GraphEdge[] = []
  const modes = new Map(d.resolutions.map(r => [r.name, { mode: r.mode, layers: r.layers }]))

  nodes.set(MAIN, { id: MAIN, kind: 'main', row: MAIN, name: MAIN, params: [] })
  for (const def of d.definitions) {
    const res = modes.get(def.name)
    const shadowedBy = res && res.mode === 'override' && res.layers[0] !== def.layer ? res.layers[0] : undefined
    const id = `${def.layer}.${def.name}`
    nodes.set(id, { id, kind: 'def', row: def.layer, name: def.name, params: def.params, line: def.line, column: def.column, shadowedBy })
  }

  const link = (from: string, ref: Reference) => {
    if (ref.targets.length === 0) {
      const name = ref.qualifier ? `${ref.qualifier}.${ref.name}` : ref.name
      const to = `${MISSING}.${name}`
      if (!nodes.has(to)) nodes.set(to, { id: to, kind: 'missing', row: MISSING, name, params: [], line: ref.line, column: ref.column })
      edges.push({ id: `${from}->${to}`, from, to, ref })
      return
    }
    for (const layer of ref.targets) {
      const to = `${layer}.${ref.name}`
      if (!nodes.has(to)) nodes.set(to, { id: to, kind: 'builtin', row: layer, name: ref.name, params: [] })
      edges.push({ id: `${from}->${to}${ref.qualifier ? ':explicit' : ''}`, from, to, ref })
    }
  }
  d.main.forEach(ref => link(MAIN, ref))
  d.definitions.forEach(def => def.refs.forEach(ref => link(`${def.layer}.${def.name}`, ref)))

  const out = new Map<string, GraphEdge[]>()
  const into = new Map<string, GraphEdge[]>()
  for (const e of edges) {
    out.set(e.from, [...(out.get(e.from) ?? []), e])
    into.set(e.to, [...(into.get(e.to) ?? []), e])
  }

  // Breadth-first from main: reachability, and the order names are met in.
  const reachable = new Set([MAIN])
  const met: string[] = []
  const queue = [MAIN]
  while (queue.length) {
    for (const e of out.get(queue.shift()!) ?? []) {
      const name = nodes.get(e.to)!.name
      if (!met.includes(name)) met.push(name)
      if (!reachable.has(e.to)) {
        reachable.add(e.to)
        queue.push(e.to)
      }
    }
  }
  const all = [...nodes.values()].filter(n => n.kind !== 'main')
  const kindOf = (name: string) => {
    const kinds = all.filter(n => n.name === name).map(n => n.kind)
    return kinds.includes('def') ? 0 : kinds.includes('builtin') ? 1 : 2
  }
  const everyName = [...new Set(all.map(n => n.name))]
  const unmet = everyName.filter(n => !met.includes(n)).sort()
  const names = [...met, ...unmet].sort((a, b) => kindOf(a) - kindOf(b)) // stable: keeps the order within a kind

  const rows = [MAIN, ...[...d.layers].reverse().map(l => l.name)]
  if (all.some(n => n.kind === 'missing')) rows.push(MISSING)

  return { nodes, edges, out, in: into, rows, names, modes, reachable }
}

/**
 * The part of the graph around `focus`: what it calls (and what those call…),
 * what calls it, or both, up to `depth` steps (Infinity for everything).
 */
export function neighborhood(g: Graph, focus: string, depth: number, dir: Direction): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([focus])
  const edges = new Set<string>()
  const walk = (next: (id: string) => GraphEdge[], end: (e: GraphEdge) => string) => {
    let frontier = [focus]
    const seen = new Set([focus])
    for (let step = 0; step < depth && frontier.length; step++) {
      const following: string[] = []
      for (const id of frontier) {
        for (const e of next(id)) {
          edges.add(e.id)
          nodes.add(end(e))
          if (!seen.has(end(e))) {
            seen.add(end(e))
            following.push(end(e))
          }
        }
      }
      frontier = following
    }
  }
  if (dir !== 'callers') walk(id => g.out.get(id) ?? [], e => e.to)
  if (dir !== 'calls') walk(id => g.in.get(id) ?? [], e => e.from)
  return { nodes, edges }
}

// ── Re-patching ──────────────────────────────────────────────────────────────

export interface PatchTargets {
  /** Nodes the cord can be plugged into instead: the name's definitions in other layers. */
  nodes: string[]
  /** It can go back to resolving through the stack (it names a layer now). */
  stack: boolean
}

/** Where a cord can be re-plugged, among the nodes `shown`. Undefined names can't. */
export function patchTargets(g: Graph, e: GraphEdge, shown: Iterable<string>): PatchTargets {
  if (g.nodes.get(e.to)!.kind === 'missing' || !e.ref.uses?.length) return { nodes: [], stack: false }
  const current = e.ref.qualifier ? `${e.ref.qualifier}.${e.ref.name}` : null
  const nodes = [...shown].filter(id => {
    const n = g.nodes.get(id)!
    return id !== current && n.name === e.ref.name && (n.kind === 'def' || n.kind === 'builtin')
  })
  return { nodes, stack: !!e.ref.qualifier }
}

/**
 * Why a dragged cord has nowhere to go (its own end doesn't count), and what
 * would give it somewhere; null when it can be re-plugged.
 */
export function nowhereToPlug(g: Graph, e: GraphEdge, targets: PatchTargets): string | null {
  if (targets.stack || targets.nodes.some(id => id !== e.to)) return null
  const r = e.ref
  if (g.nodes.get(e.to)!.kind === 'missing') return `Nothing defines ${g.nodes.get(e.to)!.name}: there is nowhere to plug this cord.`
  if (!r.uses?.length) return 'Reload the page: the interpreter it loaded is older than the editor.'
  const res = g.modes.get(r.name)
  const definers = res?.layers ?? r.targets
  if (definers.length > 1) return `The other definitions of ${r.name} are hidden in this view.`
  const only = `Only ${definers[0]} defines ${r.name}: a cord re-plugs into another layer's definition of it.`
  if (!res || res.mode !== 'override') return `${only} Add one to another layer.`
  const above = g.rows.slice(1, g.rows.indexOf(definers[0])) // active layers above the definition
  if (above.length === 0) return `${only} Enable a layer above ${definers[0]} in the layer stack, then click its + socket in this column to add one.`
  return `${only} Click a + socket in this column to add one (it calls ${definers[0]}.${r.name} until you change it).`
}

export interface Patch {
  /** "main: total → core.total" */
  label: string
  /** What the new reference reaches. */
  meaning: string
  /** The caller would call itself (fine for recursion, a loop otherwise). */
  selfCall: boolean
}

/** What plugging `e` into layer `to`'s definition (null: through the stack) means. */
export function describePatch(g: Graph, e: GraphEdge, to: string | null): Patch {
  const caller = g.nodes.get(e.from)!
  const r = e.ref
  const before = r.qualifier ? `${r.qualifier}.${r.name}` : r.name
  const after = to ? `${to}.${r.name}` : r.name
  const res = g.modes.get(r.name)
  let selfCall = false
  if (caller.kind === 'def' && caller.name === r.name) {
    // Unqualified, a layer's own name is the top definition (override) or stays in the layer (combining modes).
    selfCall = to ? to === caller.row : !res || res.mode !== 'override' || res.layers[0] === caller.row
  }
  let meaning = `${to}'s definition, whatever the layers above define`
  if (!to) {
    if (!res || res.layers.length <= 1) meaning = 'through the stack'
    else if (res.mode === 'override') meaning = `through the stack: the top definition, ${res.layers[0]}.${r.name}`
    else meaning = `through the stack: ${res.mode} of ${res.layers.join(', ')}`
  } else if (!r.qualifier && r.targets.length === 1 && r.targets[0] === to) {
    meaning = `the same definition, pinned: layers added above won't change it`
  }
  return { label: `${nodeLabel(caller)}: ${before} → ${after}`, meaning, selfCall }
}

// ── Layout ───────────────────────────────────────────────────────────────────

export const GUTTER = 112 // layer labels
export const HEADER = 30 // blend-mode chips above the columns
const PAD = 20
const COL_GAP = 60
const NODE_H = 38
const ROW_H = 62
const EMPTY_ROW_H = 30
const NAME_CHAR = 6.8 // 11px monospace
const SUB_CHAR = 5.6 // 9px monospace

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface Layout {
  width: number
  height: number
  rows: { id: string; y: number; h: number }[]
  cols: { name: string; x: number; w: number }[]
  nodes: Map<string, Box>
}

/**
 * Place the visible nodes. A column exists for each name with a visible node;
 * a row for each row with a visible node, plus the rows in `keepRows` (layers
 * shown even when empty).
 */
export function layoutGraph(g: Graph, visible: Set<string>, keepRows: Set<string>): Layout {
  const shown = [...visible].map(id => g.nodes.get(id)!).filter(Boolean)
  const width = (n: GraphNode) => Math.ceil(Math.max(56, nodeLabel(n).length * NAME_CHAR, nodeSubtitle(n).length * SUB_CHAR) + 30)

  const colNames = [MAIN, ...g.names].filter(name => shown.some(n => n.name === name))
  const cols: Layout['cols'] = []
  let x = GUTTER + PAD
  for (const name of colNames) {
    const w = Math.max(...shown.filter(n => n.name === name).map(width))
    cols.push({ name, x, w })
    x += w + COL_GAP
  }

  const rows: Layout['rows'] = []
  let y = HEADER
  for (const id of g.rows) {
    const used = shown.some(n => n.row === id)
    if (!used && !keepRows.has(id)) continue
    const h = used ? ROW_H : EMPTY_ROW_H
    rows.push({ id, y, h })
    y += h
  }

  const boxes = new Map<string, Box>()
  for (const n of shown) {
    const col = cols.find(c => c.name === n.name)!
    const row = rows.find(r => r.id === n.row)!
    const w = width(n)
    boxes.set(n.id, { x: col.x + (col.w - w) / 2, y: row.y + (row.h - NODE_H) / 2, w, h: NODE_H })
  }

  return { width: Math.max(x - COL_GAP + PAD, GUTTER + 2 * PAD), height: y + PAD, rows, cols, nodes: boxes }
}

export interface Cord {
  d: string
  /** Arrowhead (a closed path) for cords that don't run between side ports. */
  arrow?: string
}

/**
 * A patch cord from a node's output port (right) to another's input port
 * (left). `others` are the other nodes, so a cord along a row arches over
 * the nodes between its ends instead of seeming to plug into them.
 *
 * Within a column (the same function in two layers) the cord runs
 * vertically instead: down on the left (a layer calling the one below, e.g.
 * core.f), up on the right (open recursion back to the top).
 */
export function cordPath(from: Box, to: Box, others: Iterable<Box>): Cord {
  const center = (box: Box) => box.x + box.w / 2
  if (from !== to && Math.abs(center(from) - center(to)) < 1) {
    const down = to.y > from.y
    const x = center(from) + (down ? -14 : 14)
    const y1 = down ? from.y + from.h : from.y
    const tip = down ? to.y : to.y + to.h
    const base = tip + (down ? -7 : 7)
    return { d: `M ${x} ${y1} L ${x} ${base}`, arrow: `M ${x - 4} ${base} L ${x + 4} ${base} L ${x} ${tip} Z` }
  }

  const a = { x: from.x + from.w, y: from.y + from.h / 2 }
  const b = { x: to.x, y: to.y + to.h / 2 }
  const via = (c1x: number, c1y: number, c2x: number, c2y: number) => ({ d: `M ${a.x} ${a.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${b.x} ${b.y}` })

  // A cubic whose control points sit `lift` above the ports peaks at 3/4 of it:
  // 46 clears the top of the node (half a node above the ports) through the gap between rows.
  const lift = 46
  if (from === to) return via(a.x + 36, a.y - lift, b.x - 36, b.y - lift)

  const sameRow = Math.abs(a.y - b.y) < 1
  if (sameRow) {
    const [left, right] = b.x >= a.x ? [a.x, b.x] : [b.x, a.x]
    const blocked = b.x < a.x || [...others].some(o => o !== from && o !== to && Math.abs(o.y + o.h / 2 - a.y) < 1 && o.x < right && o.x + o.w > left)
    if (blocked) {
      const reach = b.x >= a.x ? 30 : 40
      return via(a.x + reach, a.y - lift, b.x - reach, b.y - lift)
    }
  }

  // Forward cords stretch with the distance; backward ones swing out a fixed
  // amount (a proportional swing would hook far past both ends).
  const dx = b.x >= a.x ? Math.max(36, (b.x - a.x) * 0.5) : 44
  return via(a.x + dx, a.y, b.x - dx, b.y)
}
