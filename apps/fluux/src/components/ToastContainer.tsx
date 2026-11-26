import { useLayoutEffect, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { X, CheckCircle2, AlertCircle, Info } from 'lucide-react'
import { platform } from '@/platform'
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

export function ToastContainer() {
  const { t } = useTranslation()
  const toasts = useToastStore((s) => s.toasts)
  const removeToast = useToastStore((s) => s.removeToast)

  const phone = platform().shell === 'mobile'

  // Arrival banners are announced politely; focus never moves.
  const announced = [...toasts].reverse().find((toast) => toast.onClick)?.message ?? ''

  // Reaction toasts stay at the bottom on native mobile too. Other mobile
  // notifications keep the top slot (e.g. arrival banners).
  const topToasts = phone ? toasts.filter((toast) => toast.placement !== 'bottom-right') : []
  const bottomToasts = phone ? toasts.filter((toast) => toast.placement === 'bottom-right') : toasts

  const bottomStackRef = useRef<HTMLDivElement>(null)
  const hasBottomStack = bottomToasts.length > 0
  useLayoutEffect(() => {
    const stack = bottomStackRef.current
    const viewport = window.visualViewport
    if (!phone || !hasBottomStack || !stack || !viewport) return
    // The body portal isn't moved with #root on iOS. Keep it above the keyboard.
    const update = () => {
      const keyboardInset = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0
      stack.style.setProperty('--toast-viewport-inset', `${keyboardInset}px`)
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      stack.style.removeProperty('--toast-viewport-inset')
    }
  }, [phone, hasBottomStack])

  const renderStack = (stack: Toast[], position: string, ref?: RefObject<HTMLDivElement | null>) => stack.length > 0 && (
    <div ref={ref} className={`fixed z-[9999] flex flex-col gap-2 pointer-events-none ${position}`}>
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
            <Icon className={`size-5 shrink-0 ${colors.icon}`} />
            <span className="text-sm text-fluux-text flex-1 line-clamp-3 break-words">{toast.message}</span>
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
      {renderStack(topToasts, 'end-4 top-[calc(env(safe-area-inset-top)+1rem)]')}
      {renderStack(bottomToasts, phone
        // Leave the composer Send button reachable on narrow screens.
        ? 'right-4 bottom-[calc(var(--toast-viewport-inset,0px)+env(safe-area-inset-bottom)+4.5rem)]'
        : 'right-4 bottom-[calc(env(safe-area-inset-bottom)+1rem)]', bottomStackRef)}
    </>,
    document.body
  )
}
