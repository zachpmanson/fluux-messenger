import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

const MIN_PANEL_WIDTH = 208
const MIN_TIMELINE_WIDTH = 256
const KEY_STEP = 16
const DEFAULT_WIDTH = { dm: 320, 'room-members': 256, 'room-thread': 416 } as const
type RightPanelKind = keyof typeof DEFAULT_WIDTH

function widthKey(kind: RightPanelKind) {
  return `fluux:right-panel-width:${kind}`
}

function readWidth(key: string, fallback: number) {
  try {
    const width = Number(localStorage.getItem(key))
    if (Number.isFinite(width) && width >= MIN_PANEL_WIDTH) return Math.round(width)
  } catch { /* Storage can be unavailable. */ }
  return fallback
}

function saveWidth(key: string, width: number) {
  try { localStorage.setItem(key, String(Math.max(MIN_PANEL_WIDTH, width))) } catch { /* Optional preference. */ }
}

function inwardDirection(element: HTMLElement) {
  return getComputedStyle(element).direction === 'rtl' ? 1 : -1
}

/** A horizontally docked accessory at inline-end. Each pane remembers its own docked width. */
export function ResizableRightPanel({ docked, kind = 'dm', label, onClose, children }: {
  docked: boolean
  kind?: RightPanelKind
  label: string
  onClose: () => void
  children: ReactNode
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; width: number; preferred: number; direction: number; latest: number } | null>(null)
  const room = kind !== 'dm'
  const [widths, setWidths] = useState(() => ({
    dm: readWidth(widthKey('dm'), DEFAULT_WIDTH.dm),
    'room-members': readWidth(widthKey('room-members'), DEFAULT_WIDTH['room-members']),
    'room-thread': readWidth(widthKey('room-thread'), DEFAULT_WIDTH['room-thread']),
  }))
  const preferred = widths[kind]
  const setPreferred = (width: number) => setWidths(previous => ({ ...previous, [kind]: width }))
  const [contentWidth, setContentWidth] = useState(0)

  useLayoutEffect(() => {
    // Changing panes replaces the separator, so an in-progress drag must not transfer.
    return () => { drag.current = null }
  }, [kind])

  useLayoutEffect(() => {
    const content = panel.current?.parentElement
    if (!docked || !content) return
    const measure = () => setContentWidth(content.clientWidth)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(content)
    if (!observer) window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      if (!observer) window.removeEventListener('resize', measure)
      // Undocking or closing removes the separator, which releases its pointer capture.
      drag.current = null
    }
  }, [docked])

  // Reserve room for the timeline, even if other panes shrink this flex row. In a very
  // narrow row give the accessory at most half the space rather than hiding it entirely.
  const max = Math.max(contentWidth - MIN_TIMELINE_WIDTH, Math.min(MIN_PANEL_WIDTH, Math.floor(contentWidth / 2)))
  const min = Math.min(MIN_PANEL_WIDTH, max)
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)))
  const width = contentWidth ? clamp(preferred) : preferred

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || drag.current) return
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault() // Keep the timeline/composer's existing focus when dragging.
    drag.current = { id: event.pointerId, x: event.clientX, width, preferred, direction: inwardDirection(event.currentTarget), latest: width }
    event.currentTarget.dataset.resizing = ''
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current
    if (!active || event.pointerId !== active.id) return
    const next = clamp(active.width + (event.clientX - active.x) * active.direction)
    if (next === active.latest) return
    active.latest = next
    setPreferred(next === active.width ? active.preferred : Math.max(MIN_PANEL_WIDTH, next))
  }
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current
    if (!active || event.pointerId !== active.id) return
    if (event.type === 'pointerup') move(event)
    drag.current = null
    delete event.currentTarget.dataset.resizing
    if (event.currentTarget.hasPointerCapture(active.id)) event.currentTarget.releasePointerCapture(active.id)
    // On cancel/lost capture, keep the last position that was actually applied.
    if (active.latest !== active.width) saveWidth(widthKey(kind), active.latest)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    let next: number
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowRight':
        next = clamp(width + (event.key === 'ArrowLeft' ? -KEY_STEP : KEY_STEP) * inwardDirection(event.currentTarget))
        break
      case 'Home': next = min; break
      case 'End': next = max; break
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    if (next === width || drag.current) return
    setPreferred(Math.max(MIN_PANEL_WIDTH, next))
    saveWidth(widthKey(kind), next)
  }

  return (
    <div
      id={id}
      ref={panel}
      data-room-accessory={room ? '' : undefined}
      className={room
        ? 'absolute inset-0 z-20 flex min-h-0 min-w-0 md:fixed md:inset-auto md:bottom-0 md:top-[var(--fluux-window-titlebar-height)] md:end-0 md:z-40 md:shadow-xl md:animate-drawer-in md:w-[var(--right-panel-drawer-width)] lg:relative lg:inset-auto lg:z-auto lg:shadow-none lg:shrink-0 lg:@container/members lg:w-[var(--right-panel-width)]'
        : 'absolute inset-0 z-20 flex min-h-0 min-w-0 xl:relative xl:inset-auto xl:shrink-0 xl:w-[var(--right-panel-width)]'}
      style={{ '--right-panel-width': `${width}px`, '--right-panel-drawer-width': `${DEFAULT_WIDTH[kind]}px` } as CSSProperties}
    >
      {docked && contentWidth > 0 && <div
        key={kind}
        role="separator"
        tabIndex={0}
        aria-label={label}
        aria-orientation="vertical"
        aria-controls={id}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        data-right-panel-resize
        className={`absolute inset-y-0 start-0 z-10 hidden w-2 cursor-ew-resize touch-none select-none hover:bg-fluux-brand/20 focus-visible:bg-fluux-brand/20 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-fluux-brand data-[resizing]:bg-fluux-brand/40 ${room ? 'lg:block' : 'xl:block'}`}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onKeyDown={onKeyDown}
      />}
      {children}
    </div>
  )
}
