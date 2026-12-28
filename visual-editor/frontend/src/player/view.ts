// Draws a view (the ui layer's XML) with plain HTML elements, as UIPreview
// does with React in the editor. A new view updates the elements that are
// already there, so an input keeps its focus and a pad its drag.
import { ACCENT, CYAN, H, parseSpec, stepped, toX, toY, valuesIn, W, type PadSpec } from '../padSpec'
import { drawScene, fitCanvas, type Scene } from '../scene'
import { parseHandler, parseXML, sameValue, type UIComponent } from '../uiXml'

/** Sends a message to the app; null for a static view. */
export type Send = ((msg: unknown) => void) | null

type Node = UIComponent | string

interface Drawn {
  key: string
  el: Element
  update: (node: Node) => void
}

/** The still pictures of a view are drawn this wide, at most. */
const SCENE_WIDTH = 480

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text) el.textContent = text
  return el
}

/** An input is found again by its name wherever it moves; the rest by its place. */
const keyOf = (node: Node, index: number) =>
  typeof node === 'string' ? `#text ${index}` : node.type === 'input' && node.props.name ? `input ${node.props.name}` : `${node.type} ${index}`

/** Returns a function that draws XML in root. */
export function createView(root: HTMLElement, send: Send): (xml: string) => void {
  const draw = children(root, send)
  return xml => {
    const view = parseXML(xml)
    draw(view ? [view] : ['Could not read the view: ' + xml.slice(0, 400)])
  }
}

/** Returns a function that makes nodes the content of an element. */
function children(parent: Element, send: Send): (nodes: Node[]) => void {
  let drawn: Drawn[] = []
  return nodes => {
    const before = new Map(drawn.map(d => [d.key, d]))
    const taken = new Set<string>()
    drawn = nodes.map((node, i) => {
      let key = keyOf(node, i)
      if (taken.has(key)) key += ` ${i}` // a second input of that name
      taken.add(key)
      const d = before.get(key) ?? { key, ...create(node, send) }
      before.delete(key)
      d.update(node)
      return d
    })
    for (const gone of before.values()) gone.el.remove()
    // Put in what is new. What is there and in order isn't moved: it would lose the focus.
    let next = parent.firstChild
    for (const { el } of drawn) {
      if (el === next) next = next.nextSibling
      else parent.insertBefore(el, next)
    }
  }
}

function create(node: Node, send: Send): Omit<Drawn, 'key'> {
  if (typeof node === 'string') {
    const el = element('span')
    return { el, update: text => (el.textContent = text as string) }
  }
  switch (node.type) {
    case 'view':
      return view(send)
    case 'text':
      return withContent(element('p'), 'content', send)
    case 'button':
      return button(send)
    case 'input':
      return input(send)
    case 'xy_pad':
      return pad(send)
    case 'scene':
      return scene()
    default: {
      const el = element('div')
      const fill = children(el, send)
      return {
        el,
        update: n => {
          const { type, props, children: kids } = n as UIComponent
          el.className = type !== 'container' ? '' : props.layout === 'horizontal' ? 'row' : 'column'
          fill(kids)
        },
      }
    }
  }
}

/** An element whose content is a prop, or else the children. */
function withContent(el: HTMLElement, prop: string, send: Send): Omit<Drawn, 'key'> {
  const fill = children(el, send)
  return { el, update: n => fill((n as UIComponent).props[prop] !== undefined ? [(n as UIComponent).props[prop]] : (n as UIComponent).children) }
}

function view(send: Send): Omit<Drawn, 'key'> {
  const el = element('section', 'view')
  const title = element('h2')
  const body = element('div')
  const fill = children(body, send)
  el.append(title, body)
  return {
    el,
    update: n => {
      const { props, children: kids } = n as UIComponent
      title.textContent = props.title ?? ''
      title.hidden = !props.title
      fill(kids)
    },
  }
}

function button(send: Send): Omit<Drawn, 'key'> {
  const el = element('button')
  el.type = 'button'
  const content = withContent(el, 'label', send)
  let handler = parseHandler(undefined)
  el.onclick = () => handler.ok && send?.(handler.value)
  return {
    el,
    update: n => {
      handler = parseHandler((n as UIComponent).props.on_click)
      el.disabled = !handler.ok || !send
      content.update(n)
    },
  }
}

function input(send: Send): Omit<Drawn, 'key'> {
  const el = element('label', 'field')
  const label = element('span')
  const field = element('input')
  el.append(label, field)
  let value: string | undefined
  let tag: string | undefined
  field.oninput = () => {
    if (!tag || !send) return
    if (field.type !== 'number') return send({ [tag]: field.value })
    if (field.value.trim() !== '' && Number.isFinite(Number(field.value))) send({ [tag]: Number(field.value) })
  }
  return {
    el,
    update: n => {
      const { props } = n as UIComponent
      const handler = parseHandler(props.on_input)
      tag = handler.ok && typeof handler.value === 'string' ? handler.value : undefined
      label.textContent = props.label ?? ''
      label.hidden = !props.label
      const type = props.type || 'text'
      if (field.type !== type) field.type = type
      field.name = props.name ?? ''
      field.placeholder = props.placeholder ?? ''
      field.style.width = props.width || '200px'
      // The text typed stays unless the model's value really changes ("1." is 1).
      const next = props.value ?? ''
      if (next !== value && !sameValue(field.value, next, props.type)) field.value = next
      value = next
    },
  }
}

function scene(): Omit<Drawn, 'key'> {
  const el = element('canvas')
  el.setAttribute('role', 'img')
  return {
    el,
    update: n => {
      const picture = JSON.parse((n as UIComponent).props.data) as Scene
      fitCanvas(el, picture, SCENE_WIDTH, SCENE_WIDTH)
      drawScene(el, picture)
      el.setAttribute('aria-label', `Picture of ${picture.shapes.length} shapes`)
    },
  }
}

const PAD = `
  <line data-v y1="0" y2="${H}" stroke="#ffffff1f" /><line data-h x1="0" x2="${W}" stroke="#ffffff1f" />
  <circle data-pointer r="6" fill="none" stroke="${CYAN}" stroke-width="1.5" />
  <circle data-point r="8" fill="#0009" stroke="${ACCENT}" stroke-width="2" /><circle data-point r="2.5" fill="#fff" />`

/** See components/XYPad.tsx: the point is the model, the ring the pointer. */
function pad(send: Send): Omit<Drawn, 'key'> {
  const el = element('div', 'pad')
  const label = element('span')
  const values = element('span')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(W))
  svg.setAttribute('height', String(H))
  svg.setAttribute('role', 'slider')
  svg.innerHTML = PAD
  el.append(label, svg, values)
  const place = (selector: string, attributes: Record<string, number>) => {
    for (const part of svg.querySelectorAll(selector)) for (const [name, v] of Object.entries(attributes)) part.setAttribute(name, String(v))
  }

  let spec: PadSpec | null = null
  let pointer: [number, number] | null = null
  // While dragging, the last position not sent yet: one is sent per frame.
  let waiting: [number, number] | null = null
  let raf = 0

  const live = () => !!send && !!spec?.tag
  const flush = () => {
    cancelAnimationFrame(raf)
    raf = 0
    const position = waiting
    waiting = null
    if (position && spec?.tag) send?.({ [spec.tag]: { x: position[0], y: position[1] } })
  }
  const show = () => {
    if (!spec) return
    const { x, y, xRange, yRange } = spec
    const [px, py] = [toX(x, xRange), toY(y, yRange)]
    place('[data-v]', { x1: px, x2: px })
    place('[data-h]', { y1: py, y2: py })
    place('[data-point]', { cx: px, cy: py })
    const apart = pointer && (pointer[0] !== x || pointer[1] !== y)
    svg.querySelector<SVGElement>('[data-pointer]')!.style.display = apart ? '' : 'none'
    if (pointer) place('[data-pointer]', { cx: toX(pointer[0], xRange), cy: toY(pointer[1], yRange) })
  }
  const move = (e: PointerEvent) => {
    if (!spec) return
    const at = valuesIn(spec, svg.getBoundingClientRect(), e)
    if (at.join() === (pointer ?? [spec.x, spec.y]).join()) return
    pointer = at
    waiting = at
    if (!raf) raf = requestAnimationFrame(flush)
    show()
  }
  svg.onpointerdown = e => {
    if (!live() || e.button !== 0) return
    e.preventDefault()
    svg.focus()
    svg.setPointerCapture(e.pointerId)
    move(e)
  }
  svg.onpointermove = e => {
    if (svg.hasPointerCapture(e.pointerId)) move(e)
  }
  svg.onlostpointercapture = () => {
    flush()
    pointer = null
    show()
  }
  svg.onkeydown = e => {
    const at = spec && live() ? stepped(spec, e) : null
    if (!at || !spec?.tag) return
    e.preventDefault()
    if (at[0] !== spec.x || at[1] !== spec.y) send?.({ [spec.tag]: { x: at[0], y: at[1] } })
  }

  return {
    el,
    update: n => {
      spec = parseSpec((n as UIComponent).props)
      if (!spec) {
        values.textContent = 'xy_pad: could not read its props'
        return
      }
      const { x, y, xRange, xLabel, yLabel } = spec
      label.textContent = spec.label ?? ''
      label.hidden = !spec.label
      values.textContent = `${xLabel} ${x} · ${yLabel} ${y}`
      svg.tabIndex = live() ? 0 : -1
      const aria = { label: spec.label ?? `${xLabel} and ${yLabel}`, disabled: !live(), valuemin: xRange[0], valuemax: xRange[1], valuenow: x, valuetext: `${xLabel} ${x}, ${yLabel} ${y}` }
      for (const [name, v] of Object.entries(aria)) svg.setAttribute(`aria-${name}`, String(v))
      show()
    },
  }
}
