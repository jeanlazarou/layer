import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  AppBar,
  Toolbar,
  Typography,
  IconButton,
  Tooltip,
  Dialog,
  DialogContent,
  DialogTitle,
  Button,
  MenuItem,
  ListItemText,
  Select,
  Snackbar,
} from '@mui/material'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import SaveIcon from '@mui/icons-material/Save'
import WebAssetIcon from '@mui/icons-material/WebAsset'
import FolderOpenIcon from '@mui/icons-material/FolderOpen'
import NoteAddIcon from '@mui/icons-material/NoteAdd'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import HelpOutlineIcon from '@mui/icons-material/HelpOutline'
import MenuBookIcon from '@mui/icons-material/MenuBook'
import CloseFullscreenIcon from '@mui/icons-material/CloseFullscreen'
import CableIcon from '@mui/icons-material/Cable'
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelGroupHandle } from 'react-resizable-panels'

import LayerStack from './components/LayerStack'
import CodeEditor from './components/CodeEditor'
import OutputConsole, { IDLE_OUTPUT, type OutputState } from './components/OutputConsole'
import ResolutionPanel from './components/ResolutionPanel'
import ProgramGraph from './components/ProgramGraph'
import HelpDialog from './components/HelpDialog'
import MenuTooltip from './components/MenuTooltip'
import Stage from './components/Stage'
import ConditionVariables, { type VarsChange } from './components/ConditionVariables'
import { describeProgram, runProgram, splitLayerFile, type Vars } from './wasm/layerWasm'
import { buildProgram, conditionNames, describeLocation, locateIssue, normalizeOrder, projectFromSplit, serializeProject, type Program } from './program'
import { exportPage } from './exportPage'
import { loadWorkspace, saveWorkspace } from './storage'
import type { ScrubPhase } from './language/numberScrub'
import { addDefinition, passThrough, repatchReference, wrapInLayer, type Code } from './repatch'
import { LiveRuns, SLOW_LIVE_RUN_MS } from './liveRuns'
import type { PadDrag } from './components/XYPad'
import ExamplesDialog from './components/ExamplesDialog'
import { findExample, START_EXAMPLE } from './examples'
import { DEFAULT_LAYERS, DEFAULT_MAIN } from './defaults'
import { BLEND_MODES, DEFAULT_BLEND, isLayerPure, type AppSession, type AppStep, type BlendMode, type BlendSettings, type ConditionState, type ConditionVariable, type Description, type Layer, type LayerId, type LocatedIssue, type PreviewOutcome, type Reference, type RunResult } from './types'

const saved = loadWorkspace()

const GRAPH_OUTDATED = 'The program changed since the graph was drawn: try again in a moment.'

/** Hovering a layer's eye this long previews its toggle (passing over the eyes doesn't). */
const PREVIEW_DELAY_MS = 120

/** What re-runs the program by itself when it changes: the stack's structure. */
const structureOf = (layers: Layer[], blend: BlendSettings) => JSON.stringify([layers.map(l => [l.id, l.enabled, l.impure ?? false, l.condition ?? '']), blend])

/** The value a condition variable starts at (as the interpreter's ConditionVar.Default). */
const defaultOf = (v: ConditionVariable) => v.values[0] ?? true

/** ", blend: chain, 2 per-function modes" for status messages. */
function describeBlend(blend: BlendSettings): string {
  const n = Object.keys(blend.perFunction).length
  const parts = [
    ...(blend.mode !== 'override' ? [`blend: ${blend.mode}`] : []),
    ...(n ? [`${n} per-function blend mode${n === 1 ? '' : 's'}`] : []),
  ]
  return parts.length ? `, ${parts.join(', ')}` : ''
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

function App() {
  const [layers, setLayers] = useState<Layer[]>(() => normalizeOrder(saved?.layers ?? DEFAULT_LAYERS))
  const [mainCode, setMainCode] = useState(saved?.mainCode ?? DEFAULT_MAIN)
  const [blend, setBlend] = useState<BlendSettings>(saved?.blend ?? DEFAULT_BLEND)
  const [projectName, setProjectName] = useState(saved?.projectName ?? '')
  // The comments at the top of the file. They play no part in running it.
  const [header, setHeader] = useState(saved?.header ?? '')
  // The condition variables set (the CLI's -D); the others are at their default.
  const [vars, setVars] = useState<Vars>(saved?.vars ?? {})
  const [variables, setVariables] = useState<ConditionVariable[]>([])
  const [conditionStates, setConditionStates] = useState<ConditionState[]>([])
  const [selectedLayerId, setSelectedLayerId] = useState<LayerId>('core')

  const [output, setOutput] = useState<OutputState>(IDLE_OUTPUT)
  const [description, setDescription] = useState<Description | null>(null)
  // The program source the description was made from: its positions are only valid for that source.
  const [describedSource, setDescribedSource] = useState('')
  const [liveIssues, setLiveIssues] = useState<LocatedIssue[]>([])
  const [runIssues, setRunIssues] = useState<{ source: string; issues: LocatedIssue[] }>({ source: '', issues: [] })

  const [showResolution, setShowResolution] = useState(() => window.innerWidth >= 1200)
  const [showGraph, setShowGraph] = useState(false)
  // Blend settings being previewed in the graph (hovering a mode), and the
  // program described with them.
  const [blendPreview, setBlendPreview] = useState<BlendSettings | null>(null)
  const [previewDescription, setPreviewDescription] = useState<Description | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  const [consoleMaximized, setConsoleMaximized] = useState(false)
  const [examplesOpen, setExamplesOpen] = useState(false)
  // On a first visit, until the example it starts with is there.
  const [starting, setStarting] = useState(!saved)
  const [blendMenuOpen, setBlendMenuOpen] = useState(false)
  const [reveal, setReveal] = useState<{ line: number; column: number; nonce: number }>()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const hasRun = useRef(false)

  const selectedLayer = layers.find(l => l.id === selectedLayerId)

  // The program as it would run right now (enabled layers only).
  const program: Program = useMemo(() => buildProgram(layers, mainCode, blend), [layers, mainCode, blend])
  // The variables its conditions read, as set (a key keeps them the same object while they are).
  const conditionNamesNow = conditionNames(layers)
  const varsKey = JSON.stringify(Object.fromEntries(Object.entries(vars).filter(([name]) => conditionNamesNow.has(name))))
  const conditionVars = useMemo(() => JSON.parse(varsKey) as Vars, [varsKey])
  // A program that draws (scene({...})) reads the time as t. The stage runs
  // it with the time of each frame; everything else sees t in coarser steps,
  // and only when a condition depends on it.
  const [sceneTime, setSceneTime] = useState(0)
  const time = !program.usesScene ? null : conditionNamesNow.has('t') ? sceneTime : 0
  const runVars = useMemo<Vars>(() => (time === null ? conditionVars : { ...conditionVars, t: time }), [conditionVars, time])
  const runVarsRef = useRef(runVars)
  runVarsRef.current = runVars

  // ── Persistence ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (starting) return
    const t = setTimeout(() => saveWorkspace({ layers, mainCode, blend, projectName, header, vars }), 300)
    return () => clearTimeout(t)
  }, [starting, layers, mainCode, blend, projectName, header, vars])

  useEffect(() => {
    document.title = projectName ? `${projectName} — Layer` : 'Layer Visual Editor'
  }, [projectName])

  // ── Live diagnostics + resolution view (debounced while typing) ───────────
  // A change of variables only (the condition pad) is described sooner.
  const lastDescribed = useRef<Program | null>(null)
  useEffect(() => {
    let cancelled = false
    const delay = lastDescribed.current === program ? 50 : 350
    lastDescribed.current = program
    const t = setTimeout(async () => {
      const res = await describeProgram(program.source, runVars)
      if (cancelled) return
      setLiveIssues(res.errors.map(e => locateIssue(e, program)))
      setDescription(res.success && res.description ? res.description : null)
      setDescribedSource(program.source)
      // A syntax error says nothing about the conditions: keep the last ones.
      if (!res.errors.some(e => e.kind === 'lexer' || e.kind === 'parser')) {
        setVariables(res.variables ?? [])
        setConditionStates(res.conditions ?? [])
      }
    }, delay)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [program, runVars])

  // Hovering a layer's eye previews the program with that layer toggled.
  const [layerPreview, setLayerPreview] = useState<string | null>(null)
  const previewTimer = useRef<number | undefined>(undefined)
  const handleTogglePreview = (id: string | null) => {
    window.clearTimeout(previewTimer.current)
    if (id === null) setLayerPreview(null)
    else previewTimer.current = window.setTimeout(() => setLayerPreview(id), PREVIEW_DELAY_MS)
  }
  const previewedLayer = layerPreview ? layers.find(l => l.id === layerPreview) : undefined
  const previewLayers = useMemo(() => (layerPreview ? layers.map(l => (l.id === layerPreview ? { ...l, enabled: !l.enabled } : l)) : null), [layerPreview, layers])

  useEffect(() => {
    if (!blendPreview && !previewLayers) {
      setPreviewDescription(null)
      return
    }
    let cancelled = false
    void describeProgram(buildProgram(previewLayers ?? layers, mainCode, blendPreview ?? blend).source, runVars).then(res => {
      if (!cancelled) setPreviewDescription(res.success && res.description ? res.description : null)
    })
    return () => {
      cancelled = true
    }
  }, [blendPreview, previewLayers, layers, mainCode, blend, runVars])

  // Runtime errors only stay on screen while the program is unchanged.
  const issues = useMemo(() => {
    const runtime = runIssues.source === program.source ? runIssues.issues.filter(i => i.kind === 'runtime') : []
    return [...liveIssues, ...runtime]
  }, [liveIssues, runIssues, program.source])

  const errorCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const issue of issues) if (issue.target) counts[issue.target] = (counts[issue.target] ?? 0) + 1
    return counts
  }, [issues])

  // ── Running ────────────────────────────────────────────────────────────────
  // When the main expression returns app({...}), the editor runs it: every
  // message produces a new state (kept for time travel). Run and structural
  // changes re-render the running app with the current code but keep its
  // model ("hot reload"); Restart starts again from init.
  const [appSession, setAppSessionState] = useState<AppSession | null>(null)
  const sessionRef = useRef<AppSession | null>(null)
  const setAppSession = (session: AppSession | null) => {
    sessionRef.current = session
    setAppSessionState(session)
  }
  const programRef = useRef(program)
  programRef.current = program

  // App operations run one at a time, in order (rapid clicks, typing).
  const queue = useRef<Promise<void>>(Promise.resolve())
  const enqueue = (task: () => Promise<void>) => {
    queue.current = queue.current.then(task, task)
    return queue.current
  }

  // The last run returned a picture: the stage plays it and re-runs it by
  // itself (every frame, and after every change), instead of the output panel.
  const [sceneMode, setSceneModeState] = useState(false)
  const hidResolution = useRef(false)
  const sceneModeRef = useRef(false)
  const setSceneMode = (on: boolean) => {
    if (on && !sceneModeRef.current) {
      hidResolution.current = showResolution // to make room for the picture
      setShowResolution(false)
    } else if (!on && sceneModeRef.current && hidResolution.current) {
      setShowResolution(true)
    }
    sceneModeRef.current = on
    setSceneModeState(on)
  }
  const [playRequest, setPlayRequest] = useState(0)
  const [stageKey, setStageKey] = useState(0)

  const showRun = (res: RunResult, prog: Program) => {
    if (res.success) setSceneMode(res.kind === 'scene')
    const located = res.errors.map(e => locateIssue(e, prog))
    setRunIssues({ source: prog.source, issues: located })
    setOutput({ status: 'done', success: res.success, result: res.result, kind: res.kind, logs: res.logs, errors: located })
  }

  // Whether the last run was slow: previews (hovering a layer's eye) then
  // don't run the program, which runs on the main thread.
  const lastRunSlow = useRef(false)
  const timedRun = async (...args: Parameters<typeof runProgram>) => {
    const started = performance.now()
    const res = await runProgram(...args)
    lastRunSlow.current = performance.now() - started > SLOW_LIVE_RUN_MS
    return res
  }

  // Run the latest program now (callers queue it with enqueue).
  const runNow = async (fresh: boolean) => {
    hasRun.current = true
    const prog = programRef.current
    const session = sessionRef.current
    const current = !fresh && session ? session.steps[session.index] : undefined
    setOutput(prev => ({ ...prev, status: 'running', notice: undefined }))
    const res = await timedRun(prog.source, { ...(current ? { model: current.model } : {}), vars: runVarsRef.current })
    if (res.success && res.kind === 'app') {
      const step: AppStep = { msg: current?.msg, model: res.model, modelText: res.modelText ?? '', view: res.result }
      if (session && current) {
        const steps = [...session.steps]
        steps[session.index] = step
        setAppSession({ steps, index: session.index })
      } else {
        setAppSession({ steps: [step], index: 0 })
      }
    } else if (res.success) {
      setAppSession(null)
    }
    // On failure a running app keeps its last good view on screen.
    showRun(res, prog)
  }

  const run = (fresh: boolean) => enqueue(() => runNow(fresh))

  const handleRun = () => {
    setPlayRequest(n => n + 1)
    return run(false)
  }
  /** Re-run after a change; the stage does it by itself. */
  const rerun = () => (sceneModeRef.current ? Promise.resolve() : run(false))
  const handleRestart = () => run(true)

  // Send a message to the running app. Messages of one group (keystrokes in
  // an input, one drag on an xy_pad) share a history entry.
  const stepApp = async (msg: unknown, group?: string) => {
    const session = sessionRef.current
    if (!session) return
    const prog = programRef.current
    const current = session.steps[session.index]
    const res = await timedRun(prog.source, { model: current.model, messages: [msg], vars: runVarsRef.current })
    const located = res.errors.map(e => locateIssue(e, prog))
    if (res.success && res.kind === 'app') {
      const step: AppStep = { msg, model: res.model, modelText: res.modelText ?? '', view: res.result, group }
      const kept = session.steps.slice(0, session.index + 1)
      const merge = group !== undefined && current.group === group
      const steps = merge ? [...kept.slice(0, -1), step] : [...kept, step]
      setAppSession({ steps, index: steps.length - 1 })
    } else {
      setRunIssues({ source: prog.source, issues: located })
    }
    setOutput(prev => ({ ...prev, status: 'done', success: res.success, errors: located, logs: [...prev.logs, ...res.logs] }))
  }
  const stepAppRef = useRef(stepApp)
  stepAppRef.current = stepApp
  const rerunNowRef = useRef(runNow)
  rerunNowRef.current = fresh => (sceneModeRef.current ? Promise.resolve() : runNow(fresh))

  const handleMessage = (msg: unknown, group?: string) => enqueue(() => stepApp(msg, group))

  const handleTimeTravel = (index: number) => {
    const session = sessionRef.current
    if (session) setAppSession({ ...session, index })
  }

  // The output with the previewed layer toggled: a preview run (no lasting
  // effects), for an app its view with the current model. Only once the
  // program has run (there is an output to compare with), and not after a
  // slow run.
  const [previewOutput, setPreviewOutput] = useState<{ output: OutputState; view?: string } | 'slow' | null>(null)
  useEffect(() => {
    setPreviewOutput(null)
    if (!previewLayers || !hasRun.current || sceneModeRef.current) return
    if (lastRunSlow.current) {
      setPreviewOutput('slow')
      return
    }
    let cancelled = false
    const prog = buildProgram(previewLayers, mainCode, blend)
    const session = sessionRef.current
    const current = session?.steps[session.index]
    void timedRun(prog.source, { ...(current ? { model: current.model } : {}), preview: true, vars: runVarsRef.current }).then(res => {
      if (cancelled) return
      const errors = res.errors.map(e => locateIssue(e, prog))
      setPreviewOutput({
        output: { status: 'done', success: res.success, result: res.result, kind: res.kind, logs: res.logs, errors },
        view: res.success && res.kind === 'app' ? res.result : undefined,
      })
    })
    return () => {
      cancelled = true
    }
  }, [previewLayers, mainCode, blend, conditionVars])

  // Scrubbing a number in the code (⌥/Alt + drag) re-runs the program as the
  // number changes (see LiveRuns: one waiting run at most, none while slow).
  const [scrubRuns] = useState(() => new LiveRuns(task => enqueue(task), () => rerunNowRef.current(false)))
  const [scrubTick, setScrubTick] = useState(0)
  const handleScrub = (phase: ScrubPhase) => {
    if (phase === 'start') return scrubRuns.start()
    if (phase === 'step') scrubRuns.mark()
    else scrubRuns.stop()
    setScrubTick(t => t + 1) // run once the edit has re-rendered (programRef is then current)
  }
  useEffect(() => scrubRuns.request(), [scrubTick, scrubRuns])

  // A dragged xy_pad sends its position as it moves. Positions are absolute,
  // so only the latest one waits to be sent: a slow program skips some, and
  // after a slow run the rest wait for the release (LiveRuns). The last
  // position is always sent.
  const padMessage = useRef<{ msg: unknown; group: string } | null>(null)
  const [padRuns] = useState(
    () =>
      new LiveRuns(
        task => enqueue(task),
        async () => {
          const pending = padMessage.current
          padMessage.current = null
          if (pending) await stepAppRef.current(pending.msg, pending.group)
        },
      ),
  )
  const handlePadDrag = ({ phase, msg, group }: PadDrag) => {
    if (phase === 'start') padRuns.start()
    if (msg !== undefined) {
      padMessage.current = { msg, group }
      padRuns.mark()
    }
    if (phase === 'end') padRuns.stop()
    padRuns.request()
  }

  // Setting a condition variable re-runs the program (once it has run), live
  // while the condition pad is dragged (LiveRuns).
  const [varRuns] = useState(() => new LiveRuns(task => enqueue(task), () => (hasRun.current ? rerunNowRef.current(false) : Promise.resolve())))
  const [varTick, setVarTick] = useState(0)
  const handleVarsChange = ({ values, drag }: VarsChange) => {
    if (drag === 'start') varRuns.start()
    if (Object.keys(values).length > 0) {
      setVars(prev => {
        const next = { ...prev }
        for (const [name, value] of Object.entries(values)) {
          if (value === undefined) delete next[name]
          else next[name] = value
        }
        return next
      })
      varRuns.mark()
    }
    if (drag === 'end') varRuns.stop()
    setVarTick(t => t + 1) // run once the change has rendered (runVarsRef is then current)
  }
  useEffect(() => varRuns.request(), [varTick, varRuns])
  // The variables as set right now (the last description may be a moment older).
  // The stage sets t.
  const shownVariables = variables.filter(v => !(program.usesScene && v.name === 't')).map(v => (v.name in vars ? { ...v, value: vars[v.name], default: false } : v.default ? v : { ...v, value: defaultOf(v), default: true }))

  // Re-run automatically when the stack's structure changes (toggle,
  // reorder, purity, condition, blend mode) — the core interaction of the editor.
  const runRef = useRef(rerun)
  runRef.current = rerun
  const structureKey = structureOf(layers, blend)
  useEffect(() => {
    if (hasRun.current) void runRef.current()
  }, [structureKey])

  // ── Editing ────────────────────────────────────────────────────────────────
  const handleCodeChange = useCallback(
    (code: string) => {
      if (selectedLayerId === 'main') setMainCode(code)
      else if (selectedLayerId === 'header') setHeader(code)
      else setLayers(prev => prev.map(l => (l.id === selectedLayerId ? { ...l, code } : l)))
    },
    [selectedLayerId],
  )

  const updateLayer = (id: string, change: (l: Layer) => Partial<Layer>) =>
    setLayers(prev => prev.map(l => (l.id === id ? { ...l, ...change(l) } : l)))

  const handleIssueClick = (issue: LocatedIssue) => {
    if (!issue.target) return
    setSelectedLayerId(issue.target)
    setShowGraph(false)
    // Let the editor switch buffers before revealing the line.
    setTimeout(() => setReveal({ line: issue.targetLine, column: issue.targetColumn, nonce: Date.now() }), 0)
    setConsoleMaximized(false)
  }

  // Open the code at a position of the assembled program (from the graph).
  const openProgramPosition = (line: number, column: number) =>
    handleIssueClick(locateIssue({ kind: 'check', line, column, message: '' }, program))

  // Edits made from the graph (re-patching a cord, adding a definition).
  // The last one can be undone while the code is still as it left it.
  const [graphEdit, setGraphEdit] = useState<{ label: string; before: Code; after: Code } | null>(null)
  const [editRunTick, setEditRunTick] = useState(0)
  useEffect(() => {
    if (editRunTick && hasRun.current) void runRef.current()
  }, [editRunTick])
  const applyCode = (code: Code) => {
    setLayers(code.layers)
    setMainCode(code.mainCode)
    // Re-run like a structural change, once the new program has rendered (a
    // structural edit — a layer added or turned off — re-runs by itself).
    if (structureOf(code.layers, blend) === structureKey) setEditRunTick(t => t + 1)
  }
  const applyGraphEdit = (label: string, outcome: ReturnType<typeof repatchReference>): string | null => {
    if (!outcome.ok) return outcome.error
    setGraphEdit({ label, before: { layers, mainCode }, after: outcome.code })
    applyCode(outcome.code)
    return null
  }
  const handleRepatch = (ref: Reference, to: string | null, label: string) =>
    describedSource !== program.source ? GRAPH_OUTDATED : applyGraphEdit(label, repatchReference(program, { layers, mainCode }, ref, to))
  const handleAddPassThrough = (layerName: string, name: string, params: string[], lower: string) => {
    const layer = layers.find(l => l.enabled && l.name === layerName)
    if (!layer) return 'That layer is not active any more.'
    return applyGraphEdit(`added ${layerName}.${name}`, addDefinition({ layers, mainCode }, layer.id, passThrough(name, params, lower)))
  }
  const handleWrapInLayer = (layerName: string, name: string, params: string[]) => {
    const layer = layers.find(l => l.enabled && l.name === layerName)
    if (!layer) return 'That layer is not active any more.'
    const outcome = wrapInLayer({ layers, mainCode }, layer.id, name, params)
    return applyGraphEdit(`wrapped ${layerName}.${name} in ${outcome.layerName ?? 'a new layer'}`, outcome)
  }
  const handleHideLayer = (layerName: string) => {
    const layer = layers.find(l => l.enabled && l.name === layerName)
    if (!layer) return 'That layer is not active any more.'
    if (layer.name === 'core') return 'core is always active.'
    const code = { layers: layers.map(l => (l.id === layer.id ? { ...l, enabled: false } : l)), mainCode }
    return applyGraphEdit(`hid ${layerName}`, { ok: true, code })
  }
  const undoable = graphEdit && graphEdit.after.layers === layers && graphEdit.after.mainCode === mainCode ? graphEdit : null
  const undoGraphEdit = () => {
    if (!undoable) return
    setGraphEdit(null)
    applyCode(undoable.before)
  }

  // What the program returns with other blend settings (the graph's blend
  // dial and mode menu compare modes), without lasting effects.
  const previewRun = async (preview: BlendSettings): Promise<PreviewOutcome> => {
    const res = await runProgram(buildProgram(layers, mainCode, preview).source, { preview: true, vars: runVars })
    if (!res.success) return { text: res.errors[0]?.message ?? 'error', error: true }
    if (res.kind === 'value') return { text: res.result }
    return { text: res.kind === 'app' ? 'an app' : res.kind === 'scene' ? 'a picture' : res.kind === 'ui' ? 'a view' : 'no result' }
  }

  const setFunctionMode = (name: string, mode: BlendMode | null) =>
    setBlend(prev => {
      const perFunction = { ...prev.perFunction }
      if (mode) perFunction[name] = mode
      else delete perFunction[name]
      return { ...prev, perFunction }
    })

  // A picture plays as soon as it is opened.
  const justOpened = useRef(true)
  useEffect(() => {
    if (justOpened.current && program.usesScene) void runRef.current()
    justOpened.current = false
  }, [program])

  // ── Projects ───────────────────────────────────────────────────────────────
  const loadSource = async (source: string, name: string) => {
    const split = await splitLayerFile(source)
    if (!split.success) {
      setOutput({
        ...IDLE_OUTPUT,
        status: 'done',
        success: false,
        notice: `Could not open ${name}:`,
        errors: split.errors.map(err => ({ ...err, target: null, targetLine: err.line, targetColumn: err.column })),
      })
      return
    }
    const project = projectFromSplit(split)
    justOpened.current = true
    setSceneMode(false)
    setStageKey(k => k + 1)
    setSceneTime(0)
    setDescription(null) // refreshed (debounced) from the new program
    setLiveIssues([])
    setLayers(project.layers)
    setMainCode(project.mainCode)
    setHeader(project.header)
    setBlend(project.blend)
    setVars({})
    setVariables([])
    setConditionStates([])
    setProjectName(name)
    // Start on a layer that is on: one with a condition may be off.
    setSelectedLayerId(project.layers.find(l => l.enabled && !l.condition && l.name !== 'core')?.id ?? 'core')
    setRunIssues({ source: '', issues: [] })
    setAppSession(null)
    hasRun.current = false
    const active = project.layers.filter(l => l.enabled).length
    setOutput({ ...IDLE_OUTPUT, notice: `Opened ${name}: ${active} active layer${active === 1 ? '' : 's'}${describeBlend(project.blend)}. Press ▶ to run.` })
  }

  const loadSourceRef = useRef(loadSource)
  loadSourceRef.current = loadSource
  useEffect(() => {
    const example = starting ? findExample(START_EXAMPLE) : undefined
    if (example) void loadSourceRef.current(example.source, example.id).finally(() => setStarting(false))
  }, [starting])

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = '' // allow re-opening the same file
    if (!file) return
    await loadSource(await file.text(), file.name.replace(/\.layer$/, ''))
  }

  const handleSave = () => {
    const name = `${projectName || 'program'}.layer`
    download(name, serializeProject(layers, mainCode, blend, header), 'text/plain')
    setOutput(prev => ({ ...prev, notice: `Saved ${name} (hidden layers are kept, but not listed in @layers)` }))
  }

  // The program as a page that runs without the editor (src/exportPage.ts).
  const [exporting, setExporting] = useState(false)
  const [exportNote, setExportNote] = useState<string | null>(null)
  const handleExport = async () => {
    setExporting(true)
    try {
      // A program with check errors is still described: look at the errors.
      const [error] = (await describeProgram(program.source, runVars)).errors
      if (error) {
        setExportNote(`Not exported, the program has errors: ${describeLocation(locateIssue(error, program), layers)} ${error.message}`)
        return
      }
      // Only the variables its conditions read, those of hidden layers too.
      const names = conditionNames(layers.map(l => ({ ...l, enabled: true })))
      const used = Object.fromEntries(Object.entries(vars).filter(([v]) => names.has(v)))
      const name = `${projectName || 'program'}.html`
      download(name, await exportPage({ name: projectName, source: serializeProject(layers, mainCode, blend, header), vars: used }, program.usesScene), 'text/html')
      setExportNote(`Exported ${name}. It opens in any recent browser, without a network.`)
    } catch (error) {
      setExportNote(`Not exported: ${error instanceof Error ? error.message : error}`)
    } finally {
      setExporting(false)
    }
  }

  const handleNew = () => {
    if (!window.confirm('Start a new project? The current one is only kept if you saved it.')) return
    setSceneMode(false)
    setStageKey(k => k + 1)
    setSceneTime(0)
    setLayers(DEFAULT_LAYERS)
    setMainCode(DEFAULT_MAIN)
    setHeader('')
    setBlend(DEFAULT_BLEND)
    setVars({})
    setVariables([])
    setConditionStates([])
    setProjectName('')
    setSelectedLayerId('core')
    setRunIssues({ source: '', issues: [] })
    setAppSession(null)
    hasRun.current = false
    setOutput(IDLE_OUTPUT)
  }

  // ── Layout ─────────────────────────────────────────────────────────────────
  const editingHeader = selectedLayerId === 'header'
  const editorTitle = selectedLayer ? selectedLayer.name : editingHeader ? 'about' : 'main'
  const selectedCondition = selectedLayer?.enabled && selectedLayer.condition ? conditionStates.find(c => c.layer === selectedLayer.name) : undefined
  const editorBadge = selectedLayer
    ? `${isLayerPure(selectedLayer) ? 'pure' : 'impure'} layer${selectedLayer.enabled ? '' : ' • hidden (not in @layers)'}${selectedCondition && !selectedCondition.active ? ` • off: its condition ${selectedCondition.error ? 'fails' : 'is false'}` : ''}`
    : editingHeader
      ? 'comments at the top of the file'
      : 'main expression — runs on top of the stack'
  const bufferId = selectedLayer ? selectedLayer.id : editingHeader ? 'header' : 'main'
  const bufferIssues = issues.filter(i => i.target === bufferId)

  // While a layer's toggle is previewed, the output shows the preview run.
  const preview = previewedLayer && previewOutput ? previewOutput : null
  const previewApp = (session: AppSession, view: string): AppSession => ({ ...session, steps: session.steps.map((s, i) => (i === session.index ? { ...s, view } : s)) })
  const shownOutput = preview && preview !== 'slow' ? preview.output : output
  const shownApp = preview && preview !== 'slow' && preview.view !== undefined && appSession ? previewApp(appSession, preview.view) : appSession
  const previewLabel = previewedLayer ? `${previewedLayer.enabled ? 'without' : 'with'} ${previewedLayer.name}` : null

  // The stage draws what is being previewed (a layer's toggle, a blend mode).
  const previewProgram = useMemo(
    () => (previewLayers || blendPreview ? buildProgram(previewLayers ?? layers, mainCode, blendPreview ?? blend) : null),
    [previewLayers, blendPreview, layers, mainCode, blend],
  )
  // Code beside a picture, above any other output.
  const panels = useRef<ImperativePanelGroupHandle>(null)
  useEffect(() => panels.current?.setLayout(sceneMode ? [42, 58] : [60, 40]), [sceneMode])

  const stage = () => (
    <Stage
      key={stageKey}
      program={previewProgram ?? program}
      vars={conditionVars}
      preview={previewProgram ? previewLabel ?? 'blend mode' : null}
      layers={layers}
      conditionStates={conditionStates}
      playRequest={playRequest}
      onTime={setSceneTime}
      onIssues={(prog, found) => setRunIssues({ source: prog.source, issues: found })}
      onLeave={() => void run(false)}
      onToggleLayer={id => updateLayer(id, l => ({ enabled: !l.enabled }))}
      describeLocation={issue => describeLocation(issue, layers)}
      onIssueClick={handleIssueClick}
    />
  )

  const outputConsole = (maximize?: () => void) => (
    <OutputConsole
      output={shownOutput}
      app={shownApp}
      preview={preview && previewLabel ? { label: previewLabel, note: preview === 'slow' ? 'not run: the last run was slow · click the eye to apply' : undefined } : null}
      describeLocation={issue => describeLocation(issue, layers)}
      onIssueClick={handleIssueClick}
      onMessage={(msg, group) => void handleMessage(msg, group)}
      onTimeTravel={handleTimeTravel}
      onRestart={() => void handleRestart()}
      onPadDrag={handlePadDrag}
      onMaximize={maximize}
    />
  )

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <AppBar position="static" elevation={1}>
        <Toolbar variant="dense" sx={{ gap: 0.5 }}>
          <Typography variant="h6" sx={{ fontWeight: 700, mr: 1 }}>
            Layer
          </Typography>
          <Typography variant="body2" sx={{ opacity: 0.8, flexGrow: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {projectName || 'untitled'}
          </Typography>

          <Tooltip title="Run (⌘/Ctrl + Enter). A running app keeps its state — use Restart in the Output panel to start over.">
            <span>
              <Button
                variant="contained"
                color="success"
                size="small"
                startIcon={<PlayArrowIcon />}
                onClick={() => void handleRun()}
                disabled={output.status === 'running'}
                sx={{ mr: 1 }}
              >
                Run
              </Button>
            </span>
          </Tooltip>

          <MenuTooltip title="Blend mode: how functions defined in several layers combine" menuOpen={blendMenuOpen}>
            <Select
              size="small"
              open={blendMenuOpen}
              SelectDisplayProps={{ 'aria-label': 'Blend mode' } as React.HTMLAttributes<HTMLDivElement>}
              onOpen={() => setBlendMenuOpen(true)}
              onClose={() => setBlendMenuOpen(false)}
              value={blend.mode}
              onChange={e => setBlend(prev => ({ ...prev, mode: e.target.value as BlendMode }))}
              renderValue={v => {
                const n = Object.keys(blend.perFunction).length
                return `blend: ${v}${n ? ` · ${n} per-function` : ''}`
              }}
              sx={{ color: 'inherit', fontSize: '0.8rem', height: 30, mr: 1, '.MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,0.4)' }, '.MuiSvgIcon-root': { color: 'inherit' } }}
            >
              {BLEND_MODES.map(m => (
                <MenuItem key={m.value} value={m.value}>
                  <ListItemText primary={m.label} secondary={m.help} />
                </MenuItem>
              ))}
            </Select>
          </MenuTooltip>

          <Button color="inherit" size="small" startIcon={<MenuBookIcon />} onClick={() => setExamplesOpen(true)} sx={{ textTransform: 'none', px: 1 }}>
            Examples
          </Button>
          <Tooltip title="New project">
            <IconButton color="inherit" onClick={handleNew}>
              <NoteAddIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Open .layer file">
            <IconButton color="inherit" onClick={() => fileInputRef.current?.click()}>
              <FolderOpenIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Save as .layer file">
            <IconButton color="inherit" onClick={handleSave}>
              <SaveIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Export as a web page: one file that runs without the editor">
            <span>
              <IconButton color="inherit" aria-label="Export as a web page" onClick={() => void handleExport()} disabled={exporting}>
                <WebAssetIcon />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Program graph: the whole program as patched modules">
            <IconButton
              color="inherit"
              aria-label="Program graph"
              aria-pressed={showGraph}
              onClick={() => setShowGraph(v => !v)}
              sx={{ bgcolor: showGraph ? 'rgba(255,255,255,0.15)' : 'transparent' }}
            >
              <CableIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Who answers each call?">
            <IconButton
              color="inherit"
              onClick={() => setShowResolution(v => !v)}
              sx={{ bgcolor: showResolution ? 'rgba(255,255,255,0.15)' : 'transparent' }}
            >
              <AccountTreeIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Help">
            <IconButton color="inherit" onClick={() => setHelpOpen(true)}>
              <HelpOutlineIcon />
            </IconButton>
          </Tooltip>
        </Toolbar>
      </AppBar>

      <ExamplesDialog
        open={examplesOpen}
        onClose={() => setExamplesOpen(false)}
        onOpen={example => {
          setExamplesOpen(false)
          void loadSource(example.source, example.id)
        }}
      />

      <Snackbar open={exportNote !== null} message={exportNote} autoHideDuration={6000} onClose={(_, reason) => reason !== 'clickaway' && setExportNote(null)} />

      <input type="file" ref={fileInputRef} accept=".layer" style={{ display: 'none' }} onChange={handleFileChange} />

      <Box sx={{ display: 'flex', flex: 1, overflow: 'hidden', visibility: starting ? 'hidden' : 'visible' }}>
        <Box sx={{ width: 240, flexShrink: 0, borderRight: 1, borderColor: 'divider', bgcolor: 'background.paper', display: 'flex', flexDirection: 'column' }}>
          <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
            <LayerStack
              layers={layers}
              header={header}
              selectedLayerId={selectedLayerId}
              errorCounts={errorCounts}
              onLayerSelect={setSelectedLayerId}
              onLayerReorder={next => setLayers(normalizeOrder(next))}
              onLayerToggle={id => updateLayer(id, l => ({ enabled: !l.enabled }))}
              onTogglePreview={handleTogglePreview}
              previewLayerId={previewedLayer ? previewedLayer.id : null}
              conditionStates={Object.fromEntries(conditionStates.map(c => [c.layer, c]))}
              onConditionChange={(id, condition) => updateLayer(id, () => ({ condition }))}
              onLockToggle={id => id !== 'core' && updateLayer(id, l => ({ locked: !l.locked }))}
              onPurityToggle={id => updateLayer(id, l => ({ impure: l.impure ? undefined : true }))}
              onDeleteLayer={id => {
                const layer = layers.find(l => l.id === id)
                if (!layer || !window.confirm(`Delete layer "${layer.name}" and its code?`)) return
                setLayers(prev => prev.filter(l => l.id !== id))
                if (selectedLayerId === id) setSelectedLayerId('core')
              }}
              onAddLayer={data => {
                const layer: Layer = { ...data, id: `custom_${data.name}_${Date.now()}` }
                setLayers(prev => [layer, ...prev])
                setSelectedLayerId(layer.id)
              }}
            />
          </Box>
          <ConditionVariables
            variables={shownVariables}
            conditions={conditionStates}
            layers={layers}
            source={program.source}
            vars={runVars}
            onChange={handleVarsChange}
          />
        </Box>

        <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <PanelGroup ref={panels} direction={sceneMode ? 'horizontal' : 'vertical'}>
            <Panel defaultSize={60} minSize={20}>
              {/* Both stay mounted: the graph keeps its focus and filters while you edit. */}
              <Box sx={{ height: '100%', display: showGraph ? 'none' : 'block' }}>
                <CodeEditor
                  bufferId={bufferId}
                  code={selectedLayer ? selectedLayer.code : editingHeader ? header : mainCode}
                  title={editorTitle}
                  color={selectedLayer ? selectedLayer.color : '#455a64'}
                  badge={editorBadge}
                  issues={bufferIssues}
                  onChange={handleCodeChange}
                  onRun={() => void handleRun()}
                  reveal={reveal}
                  onScrub={handleScrub}
                />
              </Box>
              <Box sx={{ height: '100%', display: showGraph ? 'block' : 'none' }}>
                <ProgramGraph
                  active={showGraph}
                  description={previewDescription ?? description}
                  previewing={!!previewDescription}
                  previewLabel={previewLabel}
                  layers={layers}
                  blend={blend}
                  onOpen={openProgramPosition}
                  onFunctionModeChange={setFunctionMode}
                  onBlendPreview={setBlendPreview}
                  previewRun={previewRun}
                  onRepatch={handleRepatch}
                  onAddPassThrough={handleAddPassThrough}
                  onWrapInLayer={handleWrapInLayer}
                  onHideLayer={handleHideLayer}
                  lastEdit={undoable ? { label: undoable.label, undo: undoGraphEdit } : null}
                />
              </Box>
            </Panel>
            <PanelResizeHandle>
              <Box sx={{ ...(sceneMode ? { width: '4px', height: '100%', cursor: 'col-resize' } : { height: '4px', cursor: 'row-resize' }), bgcolor: 'divider', '&:hover': { bgcolor: 'primary.main' } }} />
            </PanelResizeHandle>
            <Panel defaultSize={40} minSize={15}>{sceneMode ? stage() : outputConsole(() => setConsoleMaximized(true))}</Panel>
          </PanelGroup>
        </Box>

        {showResolution && (
          <Box sx={{ width: 300, flexShrink: 0, borderLeft: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
            <ResolutionPanel
              description={description}
              layers={layers}
              blend={blend}
              onFunctionModeChange={setFunctionMode}
            />
          </Box>
        )}
      </Box>

      <Dialog open={consoleMaximized} onClose={() => setConsoleMaximized(false)} maxWidth="lg" fullWidth PaperProps={{ sx: { height: '90vh' } }}>
        <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', py: 1 }}>
          Output
          <IconButton onClick={() => setConsoleMaximized(false)} size="small">
            <CloseFullscreenIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 0, display: 'flex' }}>
          <Box sx={{ flex: 1 }}>{outputConsole()}</Box>
        </DialogContent>
      </Dialog>

      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </Box>
  )
}

export default App
