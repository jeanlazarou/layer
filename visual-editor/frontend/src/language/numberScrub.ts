// Scrubbable number literals: hold ⌥/Alt over a number in the code and drag
// sideways to change it, like the value fields of creative tools. A plain drag
// still selects text. The whole drag is one undo step.
import type { Monaco, OnMount } from '@monaco-editor/react'
import { LAYER_LANGUAGE_ID } from './layerLanguage'

type StandaloneEditor = Parameters<OnMount>[0]

/** Pixels of horizontal drag per step; Shift makes each step 10 times larger. */
export const PIXELS_PER_STEP = 5

export type ScrubPhase = 'start' | 'step' | 'end'

export interface NumberLiteral {
  lineNumber: number
  /** 1-based column of the first character (the sign, when it has one). */
  startColumn: number
  text: string
  value: number
  /** Digits after the point, kept while scrubbing (1.25 steps by 0.01). */
  decimals: number
  /** Whether the literal may become negative: it is signed, or sits where a unary minus fits. */
  allowNegative: boolean
}

// A minus is a sign, not a subtraction, after these (or at the start of a line).
const SIGN_CONTEXT = /(^|[([{,=:|>]|\b(then|else|in|with)\b)\s*$/

/**
 * The number literal at `column` (1-based, as Monaco positions are: the
 * literal includes the characters on either side of the position) of a line,
 * if the tokenizer agrees it is code: digits in strings, comments and names
 * don't count.
 */
export function literalAt(line: string, column: number, tokenTypeAt: (offset: number) => string): NumberLiteral | null {
  const index = column - 1
  for (const m of line.matchAll(/\d+(\.\d+)?/g)) {
    const start = m.index!
    const end = start + m[0].length
    if (index < start || index > end) continue
    if (/[\w.]/.test(line[start - 1] ?? '') || /[\w.]/.test(line[end] ?? '')) return null // x2, 1.2.3, 5abc
    if (!tokenTypeAt(start).startsWith('number')) return null
    const before = line.slice(0, start)
    const signed = before.endsWith('-') && SIGN_CONTEXT.test(before.slice(0, -1))
    const from = signed ? start - 1 : start
    const text = line.slice(from, end)
    return {
      lineNumber: 0,
      startColumn: from + 1,
      text,
      value: Number(text),
      decimals: m[1] ? m[1].length - 1 : 0,
      allowNegative: signed || SIGN_CONTEXT.test(before),
    }
  }
  return null
}

/** The literal's text after dragging `steps` steps from its starting value. */
export function scrubbed(lit: NumberLiteral, steps: number): string {
  const step = 10 ** -lit.decimals
  let value = lit.value + steps * step
  if (!lit.allowNegative) value = Math.max(0, value)
  const text = value.toFixed(lit.decimals)
  return text === `-${(0).toFixed(lit.decimals)}` ? text.slice(1) : text // no "-0"
}

/**
 * Install scrubbing on an editor. `onScrub` hears when a drag starts, after
 * each change of the number, and when it ends. Returns a cleanup function.
 */
export function installNumberScrub(editor: StandaloneEditor, monaco: Monaco, onScrub: (phase: ScrubPhase) => void): () => void {
  // The container, not getDomNode(): Monaco builds a new view (and DOM node)
  // whenever the model changes, i.e. on every switch between buffers.
  const root = editor.getContainerDomNode()
  const hover = editor.createDecorationsCollection()
  let lastPoint: { x: number; y: number } | null = null
  let dragging = false

  const literalAtPoint = (x: number, y: number): NumberLiteral | null => {
    const model = editor.getModel()
    const target = editor.getTargetAtClientPoint(x, y)
    if (!model || !target?.position || target.type !== monaco.editor.MouseTargetType.CONTENT_TEXT) return null
    const { lineNumber, column } = target.position
    const line = model.getLineContent(lineNumber)
    const tokens = monaco.editor.tokenize(line, LAYER_LANGUAGE_ID)[0] ?? []
    const typeAt = (offset: number) => [...tokens].reverse().find(t => t.offset <= offset)?.type ?? ''
    const lit = literalAt(line, column, typeAt)
    return lit && { ...lit, lineNumber }
  }

  const range = (lit: NumberLiteral, length: number) =>
    new monaco.Range(lit.lineNumber, lit.startColumn, lit.lineNumber, lit.startColumn + length)

  const showHover = (lit: NumberLiteral | null, className = 'layer-scrub-target') => {
    root.classList.toggle('layer-scrub-ready', !!lit)
    hover.set(lit ? [{ range: range(lit, lit.text.length), options: { inlineClassName: className } }] : [])
  }

  const refreshHover = (alt: boolean) => {
    if (dragging) return
    showHover(alt && lastPoint && !editor.getOption(monaco.editor.EditorOption.readOnly) ? literalAtPoint(lastPoint.x, lastPoint.y) : null)
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!e.altKey || e.button !== 0 || editor.getOption(monaco.editor.EditorOption.readOnly)) return
    const lit = literalAtPoint(e.clientX, e.clientY)
    if (!lit) return
    // Keep Monaco from placing a cursor or starting a selection (capture
    // phase: this runs before its own handlers).
    e.preventDefault()
    e.stopPropagation()
    dragging = true
    root.classList.add('layer-scrubbing')
    let current = lit.text
    showHover({ ...lit, text: current }, 'layer-scrub-active')
    editor.pushUndoStop()
    onScrub('start')

    const startX = e.clientX
    const onMove = (ev: PointerEvent) => {
      const steps = Math.round((ev.clientX - startX) / PIXELS_PER_STEP) * (ev.shiftKey ? 10 : 1)
      const next = scrubbed(lit, steps)
      if (next === current) return
      editor.executeEdits('scrub-number', [{ range: range(lit, current.length), text: next }])
      current = next
      showHover({ ...lit, text: current }, 'layer-scrub-active')
      onScrub('step')
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      dragging = false
      root.classList.remove('layer-scrubbing')
      editor.pushUndoStop()
      refreshHover(true)
      onScrub('end')
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onPointerMove = (e: PointerEvent) => {
    lastPoint = { x: e.clientX, y: e.clientY }
    refreshHover(e.altKey)
  }
  const onPointerLeave = () => {
    lastPoint = null
    refreshHover(false)
  }
  const onKey = (e: KeyboardEvent) => e.key === 'Alt' && refreshHover(e.type === 'keydown')
  const onBlur = () => refreshHover(false)

  root.addEventListener('pointerdown', onPointerDown, true)
  root.addEventListener('pointermove', onPointerMove)
  root.addEventListener('pointerleave', onPointerLeave)
  window.addEventListener('keydown', onKey)
  window.addEventListener('keyup', onKey)
  window.addEventListener('blur', onBlur)
  return () => {
    root.removeEventListener('pointerdown', onPointerDown, true)
    root.removeEventListener('pointermove', onPointerMove)
    root.removeEventListener('pointerleave', onPointerLeave)
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('keyup', onKey)
    window.removeEventListener('blur', onBlur)
    hover.clear()
  }
}
