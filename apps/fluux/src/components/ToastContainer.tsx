import { useLayoutEffect, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { X, CheckCircle2, AlertCircle, Info } from 'lucide-react'
import { RoomAvatar } from '@/components/RoomAvatar'
import { useToastStore, type Toast, type ToastType } from '@/stores/toastStore'

const iconMap: Record<ToastType, typeof CheckCircle2> = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info,
}

const colorMap: Record<ToastType, { border: string; icon: string }> = {
  success: { border: 'border-s-fluux-green', icon: 'text-fluux-green' },
  error: { border: 'border-s-fluux-red', icon: 'text-fluux-error' },
  info: { border: 'border-s-fluux-brand', icon: 'text-fluux-brand' },
}

const GAP_PX = 12

interface StackBox {
  top: number | null
  maxHeight: number | null
}

/**
 * Where the notice stack goes: just under the main pane's header (and the
 * find-in-conversation bar when open), and no taller than the space above the
 * composer, so notices never cover what is being typed. The stack scrolls when
 * its notices do not fit. Both are null when no pane header / composer is on
 * screen (settings, empty state), which falls back to a fixed top offset.
 */
function measureStack(find: Element | null): StackBox {
  const header = document.querySelector('main header')
  if (!header) return { top: null, maxHeight: null }
  let bottom = header.getBoundingClientRect().bottom
  if (find) bottom = Math.max(bottom, find.getBoundingClientRect().bottom + 8)
  // Follow the visible area when a mobile keyboard moves the visual viewport.
  const vv = window.visualViewport
  const top = Math.max(bottom + GAP_PX, (vv?.offsetTop ?? 0) + GAP_PX)
  const composer = document.querySelector('main .composer-form')
  const maxHeight = composer
    ? Math.max(0, composer.getBoundingClientRect().top - GAP_PX - top)
    : null
  return { top, maxHeight }
}

export function ToastContainer() {
  const { t } = useTranslation()
  const toasts = useToastStore((s) => s.toasts)
  const removeToast = useToastStore((s) => s.removeToast)

  const stackRef = useRef<HTMLDivElement>(null)
  const topToasts = toasts.filter((toast) => toast.placement !== 'bottom-right')
  const bottomToasts = toasts.filter((toast) => toast.placement === 'bottom-right')
  const hasTopStack = topToasts.length > 0

  useLayoutEffect(() => {
    const stack = stackRef.current
    if (!hasTopStack || !stack) return
    let frame = 0
    let find: Element | null = null
    let lastBox: StackBox = { top: null, maxHeight: null }

    // Apply placement in the same rendering update as a Find wrap, without waiting for a React commit.
    // The stack disables transitions because reduced motion still sets a nonzero duration.
    const place = () => {
      const next = measureStack(find)
      if (next.top !== lastBox.top) stack.style.top = next.top === null ? '' : `${next.top}px`
      if (next.maxHeight !== lastBox.maxHeight) {
        stack.style.maxHeight = next.maxHeight === null ? '' : next.maxHeight === 0 ? '0' : `${next.maxHeight}px`
      }
      lastBox = next
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)

    // The header and visual viewport can move without Find ever changing size.
    const tick = () => {
      const nextFind = document.querySelector('[data-find-on-page-bar]')
      if (nextFind !== find) {
        if (find) observer?.unobserve(find)
        find = nextFind
        if (find) observer?.observe(find, { box: 'border-box' })
      }
      place()
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      stack.style.top = ''
      stack.style.maxHeight = ''
    }
  }, [hasTopStack])

  // Arrival banners are announced politely; focus never moves.
  const announced = [...toasts].reverse().find((toast) => toast.onClick)?.message ?? ''

  const bottomStackRef = useRef<HTMLDivElement>(null)
  const hasReaction = bottomToasts.length > 0
  useLayoutEffect(() => {
    const stack = bottomStackRef.current
    if (!hasReaction || !stack) return
    const viewport = window.visualViewport
    const root = document.getElementById('root') ?? document.body
    let composer: HTMLElement | null = null
    let frame = 0
    const update = () => {
      frame = 0
      const keyboard = viewport?.scale === 1 ? window.innerHeight - viewport.height - viewport.offsetTop : 0
      const nextComposer = root.querySelector<HTMLElement>('.composer-form')
      if (composer !== nextComposer) {
        if (composer) resize?.unobserve(composer)
        composer = nextComposer
        if (composer) resize?.observe(composer)
      }
      const rect = composer?.getBoundingClientRect()
      const inset = rect?.height && rect.bottom > 0 && rect.top < window.innerHeight ? window.innerHeight - rect.top : 0
      stack.style.setProperty('--toast-viewport-inset', `${Math.max(0, keyboard)}px`)
      stack.style.setProperty('--toast-composer-inset', `${inset}px`)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    // The body portal doesn't move with the on-screen keyboard or the composer.
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    const remount = new MutationObserver(schedule)
    remount.observe(root, { childList: true, subtree: true })
    update()
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    return () => {
      cancelAnimationFrame(frame)
      resize?.disconnect()
      remount.disconnect()
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      stack.style.removeProperty('--toast-viewport-inset')
      stack.style.removeProperty('--toast-composer-inset')
    }
  }, [hasReaction])

  const renderStack = (stack: Toast[], position: string, ref?: RefObject<HTMLDivElement | null>, isTop = false) => stack.length > 0 && (
    <div
      ref={ref}
      className={`fixed z-[9999] flex flex-col gap-2 pointer-events-none ${position}`}
      data-toast-stack={isTop ? '' : undefined}
    >
      {stack.map((toast) => {
        const Icon = iconMap[toast.type]
        const colors = colorMap[toast.type]
        const hasAction = Boolean(toast.onClick)
        return (
          <div
            key={toast.id}
            role={hasAction ? 'button' : 'status'}
            tabIndex={hasAction ? 0 : undefined}
            onClick={hasAction ? () => { toast.onClick!(); removeToast(toast.id) } : undefined}
            onKeyDown={hasAction ? (e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault()
                toast.onClick!()
                removeToast(toast.id)
              }
            } : undefined}
            className={`pointer-events-auto flex items-center gap-3 px-4 py-3
                        bg-fluux-sidebar border border-fluux-border border-s-4
                        ${colors.border}
                        rounded-lg shadow-lg animate-toast-in
                        max-w-sm min-w-[280px]
                        ${hasAction ? 'cursor-pointer' : ''}`}
          >
            {toast.roomBanner ? (
              <>
                <RoomAvatar identifier={toast.roomBanner.roomJid} name={toast.roomBanner.roomName}
                  avatarUrl={toast.roomBanner.avatarUrl} size="md" className="shrink-0" />
                <div className="text-sm text-fluux-text flex-1 min-w-0 break-words">
                  <div className="font-semibold truncate">{toast.roomBanner.kind === 'message' ? toast.roomBanner.sender : toast.roomBanner.roomName}</div>
                  <div className="line-clamp-2">
                    {toast.roomBanner.kind === 'message' && <span className="text-fluux-muted">{toast.roomBanner.roomName}: </span>}
                    {toast.roomBanner.body}
                  </div>
                </div>
              </>
            ) : (
              <>
                <Icon className={`size-5 shrink-0 ${colors.icon}`} />
                <span className="text-sm text-fluux-text flex-1 line-clamp-3 break-words">{toast.message}</span>
              </>
            )}
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); removeToast(toast.id) }}
              className="p-0.5 rounded hover:bg-fluux-hover text-fluux-muted hover:text-fluux-text shrink-0"
              aria-label={t('common.dismiss')}
            >
              <X className="size-4" />
            </button>
          </div>
        )
      })}
    </div>
  )

  return createPortal(
    <>
      <div aria-live="polite" className="sr-only">{announced}</div>
      {renderStack(topToasts, 'end-4 top-[calc(env(safe-area-inset-top)+4.5rem)] overflow-y-auto overscroll-contain transition-none', stackRef, true)}
      {renderStack(bottomToasts, 'right-4 bottom-[calc(max(var(--toast-composer-inset,0px),var(--toast-viewport-inset,0px)+env(safe-area-inset-bottom))+1rem)]', bottomStackRef)}
    </>,
    document.body
  )
}
