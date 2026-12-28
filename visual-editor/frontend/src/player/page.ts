// The script of an exported page (src/exportPage.ts puts it there, with the
// interpreter and the program). It runs without the editor and without a
// network: no React, no Material UI, nothing fetched.
import { buildProgram, conditionNames, describeLocation, locateIssue, projectFromSplit, switchableLayers, type Program } from '../program'
import type { ExportedProgram } from '../exportPage'
import type { Issue, Layer, RunResult, SplitResult } from '../types'
import { callInterpreter, completeRun, startInterpreter } from '../wasm/interpreter'
import { Picture } from './picture'
import { createView } from './view'

/** The controls of a picture hide when the pointer rests this long. */
const HIDE_AFTER_MS = 2500

const root = document.getElementById('player')!
const embedded = (id: string) => document.getElementById(id)?.textContent ?? ''

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text) el.textContent = text
  return el
}

/** The interpreter: gzip, then base64. */
async function unpack(text: string): Promise<ArrayBuffer> {
  if (!('DecompressionStream' in window)) throw new Error('this page needs a more recent browser')
  const bytes = Uint8Array.from(atob(text), c => c.charCodeAt(0))
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

/** One line per issue, with the layer it is in. */
const describe = (issues: Issue[], program: Program, layers: Layer[]) =>
  issues.map(issue => [describeLocation(locateIssue(issue, program), layers), issue.message].filter(Boolean).join('  ')).join('\n')

async function start() {
  const { name, source, vars }: ExportedProgram = JSON.parse(embedded('program'))
  await startInterpreter(await unpack(embedded('interpreter')))
  const split = callInterpreter<SplitResult>('parseLayerFile', source)
  if (!split.success) throw new Error(split.errors?.map(e => e.message).join('\n') || 'the program could not be read')
  const project = projectFromSplit(split)

  // As the editor runs it: the active layers, the variables their conditions read, and t for pictures.
  const prepare = (layers: Layer[]) => {
    const program = buildProgram(layers, project.mainCode, project.blend)
    const names = conditionNames(layers)
    const set = Object.fromEntries(Object.entries(vars).filter(([v]) => names.has(v)))
    const run = (options: { model?: unknown; messages?: unknown[]; t?: number } = {}): RunResult => {
      const { t = 0, ...app } = options
      return completeRun(callInterpreter('executeLayer', program.source, JSON.stringify({ ...app, vars: program.usesScene ? { ...set, t } : set })))
    }
    return { program, run, describe: (issues: Issue[]) => describe(issues, program, layers) }
  }
  type Prepared = ReturnType<typeof prepare>

  const storageKey = `layer-app:${name}`

  const showPicture = (first: Prepared) => {
    let layers = project.layers
    const box = element('div', 'picture')
    const bar = element('div', 'bar')
    const note = element('pre', 'note')
    note.setAttribute('role', 'status')
    root.append(box, bar)

    let hiding = 0
    const showBar = (hide = true) => {
      document.documentElement.classList.remove('idle')
      clearTimeout(hiding)
      if (hide) hiding = window.setTimeout(() => document.documentElement.classList.add('idle'), HIDE_AFTER_MS)
    }

    let current = first
    const picture = new Picture(box, t => current.run({ t }), issues => {
      note.textContent = current.describe(issues)
      showBar()
    })

    const button = (label: string, action: () => void) => {
      const el = element('button', '', label)
      el.type = 'button'
      el.onclick = action
      return el
    }
    // Clicking a control doesn't focus it: space goes on pausing.
    bar.onmousedown = e => e.preventDefault()

    // The screen must not go to sleep while it plays.
    let lock: WakeLockSentinel | undefined
    const keepAwake = async () => {
      await lock?.release().catch(() => {})
      lock = undefined
      if (picture.playing && document.visibilityState === 'visible') lock = await navigator.wakeLock?.request('screen').catch(() => undefined)
    }
    document.addEventListener('visibilitychange', () => void keepAwake())

    const setPlaying = (playing: boolean) => {
      picture.playing = playing
      play.textContent = playing ? 'Pause' : 'Play'
      void keepAwake()
    }
    const play = button('', () => setPlaying(!picture.playing))
    const fullScreen = () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})

    const switches = switchableLayers(layers)
    const toggle = (id: string) => {
      const next = layers.map(l => (l.id === id ? { ...l, enabled: !l.enabled } : l))
      const layer = next.find(l => l.id === id)!
      const prepared = prepare(next)
      const issues = picture.use(t => prepared.run({ t }))
      if (issues.length > 0) {
        note.textContent = `${layer.name} stays ${layer.enabled ? 'off' : 'on'}: ${prepared.describe(issues)}`
        return showBar()
      }
      note.textContent = ''
      current = prepared
      layers = next
      showSwitches()
    }
    const buttons = switches.map((l, i) => {
      const el = button(i < 9 ? `${i + 1} ${l.name}` : l.name, () => toggle(l.id))
      el.setAttribute('aria-label', `Switch ${l.name}`)
      el.style.setProperty('--color', l.color)
      if (l.condition) el.title = `on when ${l.condition}`
      return el
    })
    const showSwitches = () => buttons.forEach((el, i) => el.setAttribute('aria-pressed', String(layers.find(l => l.id === switches[i].id)!.enabled)))
    showSwitches()
    bar.append(note, play, ...buttons, button('Full screen', fullScreen))

    document.onpointermove = () => showBar()
    box.ondblclick = fullScreen
    document.onkeydown = e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const layer = /^[1-9]$/.test(e.key) ? switches[Number(e.key) - 1] : undefined
      if (e.key === 'Tab') return showBar()
      if (layer) toggle(layer.id)
      else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) setPlaying(!picture.playing)
      else if (e.key === 'f') fullScreen()
      else return
      e.preventDefault()
    }

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    setPlaying(!still)
    showBar(!still)
  }

  const showApp = (prepared: Prepared, first: RunResult, resumed: boolean) => {
    let model = first.model
    const problem = element('pre', 'note')
    problem.setAttribute('role', 'alert')
    const again = element('button', 'again', 'Start again')
    again.type = 'button'
    again.hidden = !resumed
    again.onclick = () => {
      if (!window.confirm('Start again? What you did here is forgotten.')) return
      forget(storageKey)
      window.location.reload() // also empties the data layer's store
    }
    const page = element('main')
    const show = createView(page, msg => {
      const res = prepared.run({ model, messages: [msg] })
      res.logs.forEach(line => console.log(line))
      problem.textContent = res.success ? '' : prepared.describe(res.errors)
      if (!res.success || res.kind !== 'app') return
      model = res.model
      store(storageKey, model)
      again.hidden = false
      show(res.result)
    })
    root.append(page, problem, again)
    show(first.result)
  }

  document.title = name || 'Layer'
  const prepared = prepare(project.layers)

  const kept = recall(storageKey)
  if (kept !== undefined) {
    // A model kept by an older version of the program may not fit this one.
    const res = prepared.run({ model: kept })
    if (res.success && res.kind === 'app') {
      document.documentElement.className = res.kind
      return showApp(prepared, res, true)
    }
  }

  const res = prepared.run()
  if (!res.success) throw new Error(prepared.describe(res.errors))
  document.documentElement.className = res.kind
  if (res.kind === 'scene') return showPicture(prepared)
  if (res.kind === 'app') return showApp(prepared, res, false)
  const page = element('main')
  if (res.logs.length > 0) page.append(element('pre', '', res.logs.join('\n')))
  if (res.kind === 'ui') {
    const view = element('div')
    page.append(view)
    createView(view, null)(res.result)
  } else if (res.kind === 'value') {
    page.append(element('pre', 'result', res.result))
  }
  root.append(page)
}

// What an app keeps between visits. Storage may be off or full: it then just forgets.
function store(key: string, model: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(model))
  } catch {
    // kept until the page closes
  }
}
function recall(key: string): unknown {
  try {
    const text = localStorage.getItem(key)
    return text === null ? undefined : JSON.parse(text)
  } catch {
    return undefined
  }
}
function forget(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // nothing was kept
  }
}

start().catch(error => {
  document.documentElement.className = 'failed'
  const message = element('pre', 'note', error instanceof Error ? error.message : String(error))
  message.setAttribute('role', 'alert')
  root.append(message)
})
