import React, { useEffect, useRef, useState } from 'react'
import { Box, IconButton, Slider, Tooltip, Typography } from '@mui/material'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import PauseIcon from '@mui/icons-material/Pause'
import SkipPreviousIcon from '@mui/icons-material/SkipPrevious'
import FullscreenIcon from '@mui/icons-material/Fullscreen'
import { Errors, Logs } from './OutputConsole'
import { drawScene, fitCanvas, type Scene } from '../scene'
import { runProgram, type Vars } from '../wasm/layerWasm'
import { definedFunctions, locateIssue, type Program } from '../program'
import type { ConditionState, Layer, LocatedIssue } from '../types'

/** A frame slower than this pauses the picture: programs run on the main thread. */
const TOO_SLOW_MS = 500
/** How often the time and the frame cost shown are refreshed while playing. */
const DISPLAY_MS = 100
/** The app is told the time in steps of 1/4 s (layer cards show which conditions hold). */
const TIME_STEPS = 4

const mono = '"Fira Code", "SFMono-Regular", Menlo, monospace'

interface StageProps {
  /** The program to draw: the current one, or the one being previewed. */
  program: Program
  vars: Vars
  /** Drawing a preview (hovering a layer's eye or a blend mode): "without echo". */
  preview: string | null
  /** Top of the stack first. */
  layers: Layer[]
  conditionStates: ConditionState[]
  /** Changes when Run is pressed: play. */
  playRequest: number
  onTime: (t: number) => void
  onIssues: (program: Program, issues: LocatedIssue[]) => void
  /** The program now returns something other than a picture. */
  onLeave: () => void
  onToggleLayer: (id: string) => void
  describeLocation: (issue: LocatedIssue) => string
  onIssueClick: (issue: LocatedIssue) => void
}

/**
 * Plays a program whose main expression is scene({...}): it is run once per
 * frame with the time in seconds as the variable t. While an edit doesn't
 * run, the last program that did keeps playing.
 */
const Stage: React.FC<StageProps> = props => {
  const { program, vars, preview, layers, conditionStates, playRequest, onToggleLayer, describeLocation, onIssueClick } = props
  const propsRef = useRef(props)
  propsRef.current = props

  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [shown, setShown] = useState({ t: 0, duration: 30, shapes: 0, ms: 0 })
  const [errors, setErrors] = useState<LocatedIssue[]>([])
  const [logs, setLogs] = useState<string[]>([])
  const [note, setNote] = useState<string | null>(null)

  // The playback state lives outside React: it changes every frame.
  const play = useRef({
    t: 0,
    playing,
    duration: 30,
    /** Something changed: draw even when paused. */
    dirty: true,
    busy: false,
    scene: null as Scene | null,
    /** The last program that ran, and one that didn't. */
    good: null as Program | null,
    failed: null as Program | null,
    lastFrame: 0,
    lastDisplay: 0,
    issuesKey: '',
  }).current
  play.playing = playing

  useEffect(() => {
    play.dirty = true
    play.failed = null
  }, [program, vars, play])

  const firstRequest = useRef(playRequest)
  useEffect(() => {
    if (playRequest !== firstRequest.current) setPlaying(true)
  }, [playRequest])

  useEffect(() => {
    let stopped = false
    let raf = 0

    const paint = () => {
      if (!play.scene || !canvasRef.current || !boxRef.current) return
      fitCanvas(canvasRef.current, play.scene, boxRef.current.clientWidth, boxRef.current.clientHeight)
      drawScene(canvasRef.current, play.scene)
    }

    const report = (prog: Program, issues: LocatedIssue[]) => {
      const key = JSON.stringify(issues)
      if (key === play.issuesKey) return
      play.issuesKey = key
      setErrors(issues)
      if (propsRef.current.preview === null) propsRef.current.onIssues(prog, issues)
    }

    const draw = async () => {
      const { program: wanted, vars: currentVars, preview: previewing } = propsRef.current
      const prog = wanted === play.failed && play.good ? play.good : wanted
      const started = performance.now()
      const res = await runProgram(prog.source, { vars: { ...currentVars, t: play.t }, preview: previewing !== null })
      const ms = performance.now() - started
      if (stopped) return
      if (!res.success) {
        // A program that ran before fails at this moment: stop there.
        if (prog === play.good) play.good = null
        play.failed = prog
        report(prog, res.errors.map(e => locateIssue(e, prog)))
        if (play.good) play.dirty = true
        return
      }
      if (res.kind !== 'scene' || !res.scene) {
        play.failed = prog // draw the last picture until the app has switched
        if (previewing === null) propsRef.current.onLeave()
        return
      }
      play.scene = res.scene
      play.duration = res.scene.duration
      if (prog === wanted) {
        play.good = prog
        report(prog, [])
      }
      paint()

      const now = performance.now()
      if (!play.playing || now - play.lastDisplay > DISPLAY_MS) {
        play.lastDisplay = now
        setShown({ t: play.t, duration: play.duration, shapes: res.scene.shapes.length, ms })
        setLogs(prev => (prev.length === 0 && res.logs.length === 0 ? prev : res.logs))
      }
      if (ms > TOO_SLOW_MS && play.playing) {
        setPlaying(false)
        setNote(`Paused: a frame took ${Math.round(ms)} ms.`)
      }
      propsRef.current.onTime(Math.floor(play.t * TIME_STEPS) / TIME_STEPS)
    }

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      const elapsed = Math.min(100, now - play.lastFrame) / 1000
      play.lastFrame = now
      // With an error and nothing that runs, wait for a change.
      const running = play.playing && (play.failed === null || play.good !== null)
      if (running) play.t = Math.round(((play.t + elapsed) % play.duration) * 1000) / 1000
      if (play.busy || !(running || play.dirty)) return
      play.busy = true
      play.dirty = false
      void draw().finally(() => {
        play.busy = false
      })
    }
    raf = requestAnimationFrame(frame)

    const observer = new ResizeObserver(paint)
    if (boxRef.current) observer.observe(boxRef.current)
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [play])

  const seek = (t: number) => {
    play.t = t
    play.dirty = true
    setShown(prev => ({ ...prev, t }))
  }
  const togglePlaying = () => {
    setNote(null)
    setPlaying(p => !p)
  }

  // The layers worth switching while it plays, on the keys 1 to 9.
  const switches = layers.filter(l => l.name !== 'core' && definedFunctions(l.code).size > 0)
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const layer = /^[1-9]$/.test(e.key) ? switches[Number(e.key) - 1] : undefined
    if (layer) onToggleLayer(layer.id)
    else if (e.key === ' ' && e.target === boxRef.current) togglePlaying()
    else return
    e.preventDefault()
  }

  const enterFullscreen = () => {
    void boxRef.current?.requestFullscreen().then(() => boxRef.current?.focus())
  }

  const small = { color: '#ccc', p: 0.5 }
  return (
    <Box role="region" aria-label="Picture" onKeyDown={handleKeyDown} sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: '#1e1e1e', color: '#ccc', minHeight: 0 }}>
      <Box sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <Box
          ref={boxRef}
          tabIndex={0}
          sx={{ height: '100%', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: '#000', overflow: 'hidden', outline: 'none', '&:focus-visible': { boxShadow: 'inset 0 0 0 2px #2196f3' } }}
        >
          <canvas ref={canvasRef} role="img" aria-label={`Picture of ${shown.shapes} shapes`} style={{ position: 'absolute' }} />
          {preview && (
            <Box role="status" sx={{ position: 'absolute', top: 8, left: 8, px: 1, py: 0.25, borderRadius: 1, bgcolor: '#0b2a33cc', fontFamily: mono, fontSize: 12, color: '#00d8ff' }}>
              ● preview {preview}
            </Box>
          )}
        </Box>
        {/* Over the picture, so that it keeps its size while you type. */}
        {(errors.length > 0 || note) && (
          <Box sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, px: 1.25, pb: 1, maxHeight: '50%', overflow: 'auto', bgcolor: '#1e1e1ee6' }}>
            {note && <Typography sx={{ fontFamily: mono, fontSize: 12, color: '#ffb74d', pt: 0.75 }}>{note}</Typography>}
            <Errors errors={errors} describeLocation={describeLocation} onIssueClick={onIssueClick} />
          </Box>
        )}
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 1, borderTop: '1px solid #444' }}>
        <Tooltip title="Back to the start">
          <IconButton size="small" aria-label="Back to the start" onClick={() => seek(0)} sx={small}>
            <SkipPreviousIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title={playing ? 'Pause' : 'Play'}>
          <IconButton size="small" aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlaying} sx={small}>
            {playing ? <PauseIcon fontSize="small" /> : <PlayArrowIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
        <Slider
          size="small"
          aria-label="Time"
          min={0}
          max={shown.duration}
          step={0.05}
          value={Math.min(shown.t, shown.duration)}
          onChange={(_, v) => seek(v as number)}
          sx={{ mx: 1, color: '#90caf9' }}
        />
        <Typography component="span" aria-label="t" sx={{ fontFamily: mono, fontSize: 12, whiteSpace: 'nowrap', width: 64, flexShrink: 0, textAlign: 'right' }}>
          t = {shown.t.toFixed(1)}
        </Typography>
        <Tooltip title="Shapes drawn, and the time the program took for the last frame">
          <Typography component="span" sx={{ fontFamily: mono, fontSize: 11, color: '#888', whiteSpace: 'nowrap', width: 118, textAlign: 'right' }}>
            {shown.shapes} · {shown.ms.toFixed(0)} ms
          </Typography>
        </Tooltip>
        <Tooltip title="Full screen (keys 1–9 switch layers, space pauses)">
          <IconButton size="small" aria-label="Full screen" onClick={enterFullscreen} sx={small}>
            <FullscreenIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>

      <Box role="group" aria-label="Switch layers" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, px: 1.25, pb: 1 }}>
        {switches.map((l, i) => {
          const waiting = l.enabled && conditionStates.some(c => c.layer === l.name && !c.active)
          return (
            <Box
              key={l.id}
              component="button"
              aria-pressed={l.enabled}
              aria-label={`Switch ${l.name}`}
              title={waiting ? `on when ${l.condition}` : undefined}
              onClick={() => onToggleLayer(l.id)}
              sx={{ font: 'inherit', fontFamily: mono, fontSize: 12, px: 1, py: 0.4, borderRadius: 1, cursor: 'pointer', border: `1px ${waiting ? 'dashed' : 'solid'} ${l.color}`, bgcolor: l.enabled && !waiting ? l.color : 'transparent', color: l.enabled && !waiting ? '#fff' : '#aaa' }}
            >
              {i < 9 && <span style={{ opacity: 0.6 }}>{i + 1} </span>}
              {l.name}
            </Box>
          )
        })}
      </Box>

      <Logs lines={logs} maxHeight={90} />
    </Box>
  )
}

export default Stage
