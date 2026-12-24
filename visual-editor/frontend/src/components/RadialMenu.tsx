import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Box } from '@mui/material'

// A radial (pie) menu, like the marking menus of 3D and painting tools: the
// actions sit around the pointer, always in the same places, so the hand
// learns the directions. Right-press, move toward an action and release; or
// right-click and then click one. Any point in an action's direction, between
// the center and the outer edge, chooses it. Keyboard: arrows go around the
// ring, Enter chooses, Esc closes. An action that can't be used stays in its
// place, dimmed, and says why.

export interface RadialItem {
  id: string
  label: string
  /** What choosing it does, or (disabled) why it can't be chosen. */
  hint: string
  disabled?: boolean
}

interface RadialMenuProps {
  /** The center, on screen. */
  x: number
  y: number
  title: string
  color?: string
  /** Clockwise from 12 o'clock, evenly spaced. */
  items: RadialItem[]
  /** Opened by pressing the right button: releasing it over an action chooses it. */
  pressed: boolean
  /** Opened from the keyboard: the first action starts focused. */
  keyboard: boolean
  onSelect: (id: string) => void
  onClose: () => void
}

/** Nearer the center than this, the pointer points at nothing. */
const DEAD_ZONE = 22
/** Farther than this, a click closes the menu instead of choosing. */
const OUTER = 170
const RADIUS = 96
const CYAN = '#00d8ff'
const mono = '"JetBrains Mono", ui-monospace, Menlo, monospace'

const RadialMenu: React.FC<RadialMenuProps> = ({ x, y, title, color = '#a1a1aa', items, pressed, keyboard, onSelect, onClose }) => {
  const [active, setActive] = useState<number | null>(keyboard ? 0 : null)
  const holding = useRef(pressed)
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLDivElement | null)[]>([])
  const step = 360 / items.length

  useEffect(() => {
    if (keyboard) itemRefs.current[0]?.focus()
    else menuRef.current?.focus()
  }, [keyboard])

  /** The action in the direction of a point, if it is inside the ring. */
  const pointedAt = (cx: number, cy: number): number | null => {
    const dx = cx - x
    const dy = cy - y
    const dist = Math.hypot(dx, dy)
    if (dist < DEAD_ZONE || dist > OUTER) return null
    const angle = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360 // 0 = up, clockwise
    return Math.round(angle / step) % items.length
  }

  const choose = (i: number | null) => {
    if (i === null) return onClose()
    if (!items[i].disabled) onSelect(items[i].id)
  }

  const keyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation() // the graph's own keys (Esc clears its focus) wait until the menu is closed
    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (move) {
      e.preventDefault()
      const next = ((active ?? (move > 0 ? -1 : 0)) + move + items.length) % items.length
      setActive(next)
      itemRefs.current[next]?.focus()
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (active !== null) choose(active)
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      onClose()
    }
  }

  const hint = active !== null ? items[active].hint : 'Move toward an action'

  // createPortal, not MUI's Portal: that one mounts its children a render
  // later, after the effect that focuses the menu.
  return createPortal(
    <>
      {/* Covers the page: no click reaches what is under the menu. */}
      <Box
        ref={menuRef}
        role="menu"
        aria-label={`${title} actions`}
        tabIndex={-1}
        onKeyDown={keyDown}
        onContextMenu={e => e.preventDefault()}
        onPointerMove={e => setActive(pointedAt(e.clientX, e.clientY))}
        onPointerDown={e => {
          if (e.button === 2) onClose() // another right-press: let go of this menu
        }}
        onPointerUp={e => {
          if (e.button !== 2 || !holding.current) return
          holding.current = false
          const i = pointedAt(e.clientX, e.clientY)
          if (i !== null) choose(i) // released in the center: the menu stays, for clicking
        }}
        onClick={e => choose(pointedAt(e.clientX, e.clientY))}
        sx={{ position: 'fixed', inset: 0, zIndex: 1400, outline: 'none', cursor: 'default' }}
      >
        <Box sx={{ position: 'absolute', left: x, top: y, fontFamily: mono, pointerEvents: 'none' }}>
          <svg width={2 * OUTER} height={2 * OUTER} viewBox={`${-OUTER} ${-OUTER} ${2 * OUTER} ${2 * OUTER}`} aria-hidden style={{ position: 'absolute', left: -OUTER, top: -OUTER }}>
            <circle r={RADIUS + 34} fill="#0d0d10cc" stroke="#26262e" />
            {items.map((item, i) => {
              const a = ((i * step - 90) * Math.PI) / 180
              const on = i === active
              return (
                <line
                  key={item.id}
                  x1={Math.cos(a) * 26}
                  y1={Math.sin(a) * 26}
                  x2={Math.cos(a) * (RADIUS - 30)}
                  y2={Math.sin(a) * (RADIUS - 30)}
                  stroke={on ? (item.disabled ? '#71717a' : CYAN) : '#26262e'}
                  strokeWidth={on ? 2 : 1}
                  strokeLinecap="round"
                />
              )
            })}
          </svg>
          <Box
            sx={{
              position: 'absolute',
              left: -22,
              top: -22,
              width: 44,
              height: 44,
              borderRadius: '50%',
              border: `2px solid ${color}`,
              bgcolor: '#16161b',
              boxShadow: `0 0 14px ${color}55`,
            }}
          />
          {items.map((item, i) => {
            const a = ((i * step - 90) * Math.PI) / 180
            const on = i === active
            return (
              <Box
                key={item.id}
                ref={(el: HTMLDivElement | null) => {
                  itemRefs.current[i] = el
                }}
                role="menuitem"
                aria-disabled={item.disabled || undefined}
                aria-description={item.hint}
                tabIndex={on ? 0 : -1}
                onFocus={() => setActive(i)}
                // A label is chosen by itself, even where it reaches past its direction's edge.
                onPointerMove={(e: React.PointerEvent) => {
                  e.stopPropagation()
                  setActive(i)
                }}
                onPointerUp={(e: React.PointerEvent) => {
                  if (e.button !== 2 || !holding.current) return
                  e.stopPropagation()
                  holding.current = false
                  choose(i)
                }}
                onClick={(e: React.MouseEvent) => {
                  e.stopPropagation()
                  choose(i)
                }}
                sx={{
                  pointerEvents: 'auto',
                  cursor: item.disabled ? 'not-allowed' : 'pointer',
                  position: 'absolute',
                  left: Math.cos(a) * RADIUS,
                  top: Math.sin(a) * RADIUS,
                  transform: 'translate(-50%, -50%)',
                  px: 1,
                  py: 0.4,
                  borderRadius: 1,
                  whiteSpace: 'nowrap',
                  fontSize: '0.72rem',
                  fontWeight: 600,
                  bgcolor: on ? '#0b2a33' : '#16161b',
                  border: `1px solid ${on ? (item.disabled ? '#52525b' : CYAN) : '#3f3f46'}`,
                  color: item.disabled ? '#52525b' : on ? CYAN : '#e4e4e7',
                  textDecoration: item.disabled ? 'line-through' : 'none',
                  boxShadow: on && !item.disabled ? `0 0 12px ${CYAN}55` : '0 6px 16px -8px rgba(0,0,0,0.8)',
                  outline: 'none',
                }}
              >
                {item.label}
              </Box>
            )
          })}
          {/* What the pointed action does: below the ring, where nothing covers it */}
          <Box
            role="status"
            sx={{
              position: 'absolute',
              top: RADIUS + 44,
              left: 0,
              transform: 'translateX(-50%)',
              width: 'max-content',
              maxWidth: 340,
              px: 1,
              py: 0.5,
              borderRadius: 1,
              bgcolor: '#18181dee',
              border: '1px solid #3f3f46',
              fontSize: '0.66rem',
              textAlign: 'center',
              color: active !== null && items[active].disabled ? '#fbbf24' : '#a1a1aa',
            }}
          >
            <Box component="span" sx={{ color, fontWeight: 600 }}>
              {title}
            </Box>
            {' · '}
            {hint}
          </Box>
        </Box>
      </Box>
    </>,
    document.body,
  )
}

export default RadialMenu
