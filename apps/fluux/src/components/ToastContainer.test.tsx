import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, screen, fireEvent } from '@testing-library/react'
import { setPlatformForTesting } from '@/platform'
import { ToastContainer } from './ToastContainer'
import { useToastStore } from '@/stores/toastStore'

describe('ToastContainer', () => {
  beforeEach(() => {
    useToastStore.setState({ toasts: [] })
  })

  it('renders nothing when there are no toasts', () => {
    const { container } = render(<ToastContainer />)
    expect(container.innerHTML).toBe('')
  })

  it('renders a toast message', () => {
    useToastStore.getState().addToast('success', 'It worked', 0)

    render(<ToastContainer />)
    expect(screen.getByText('It worked')).toBeInTheDocument()
  })

  it('renders multiple toasts', () => {
    useToastStore.getState().addToast('success', 'First', 0)
    useToastStore.getState().addToast('error', 'Second', 0)

    render(<ToastContainer />)
    expect(screen.getByText('First')).toBeInTheDocument()
    expect(screen.getByText('Second')).toBeInTheDocument()
  })

  it('removes a toast when dismiss button is clicked', () => {
    useToastStore.getState().addToast('info', 'Dismiss me', 0)

    render(<ToastContainer />)
    expect(screen.getByText('Dismiss me')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Dismiss'))
    expect(screen.queryByText('Dismiss me')).not.toBeInTheDocument()
  })

  it('renders toast with role="status" for accessibility', () => {
    useToastStore.getState().addToast('success', 'Accessible', 0)

    render(<ToastContainer />)
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('floats a reaction bottom-right on mobile without shifting the standard top toast, then expires it', () => {
    const restore = setPlatformForTesting({ shell: 'mobile', os: 'ios' })
    const viewport = Object.assign(new EventTarget(), {
      scale: 1, height: window.innerHeight - 250, offsetTop: 20,
    })
    vi.stubGlobal('visualViewport', viewport)
    vi.useFakeTimers()
    try {
      useToastStore.getState().addToast('success', 'Standard toast', 0)
      useToastStore.getState().addToast('info', 'Alice reacted', 10_000, vi.fn(), 'bottom-right')

      render(<ToastContainer />)
      const reaction = screen.getByRole('button', { name: /Alice reacted/ })
      const stack = reaction.parentElement!
      expect(stack).toHaveClass('fixed', 'right-4')
      expect(stack.style.getPropertyValue('--toast-viewport-inset')).toBe('230px')
      expect(stack.style.getPropertyValue('--toast-composer-inset')).toBe('0px')
      const topStack = screen.getByRole('status').parentElement!
      expect(topStack).toHaveAttribute('data-toast-stack')
      expect(topStack.className).toContain('top-[')
      expect(topStack).not.toBe(stack)

      act(() => vi.advanceTimersByTime(9_999))
      expect(reaction).toBeInTheDocument()
      act(() => vi.advanceTimersByTime(1))
      expect(reaction).not.toBeInTheDocument()
      expect(screen.getByText('Standard toast')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      restore()
    }
  })

  it('follows the composer height when the drawer opens on the web', async () => {
    let notifyResize: () => void = () => { throw new Error('Resize observer is missing') }
    const observe = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notifyResize = callback }
      observe = observe
      disconnect() {}
      unobserve() {}
    })
    let height = 48
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      height, top: window.innerHeight - height, bottom: window.innerHeight,
    }) as DOMRect)
    try {
      useToastStore.getState().addToast('info', 'Alice reacted', 0, vi.fn(), 'bottom-right')
      render(<><form className="composer-form"><button type="submit">Send</button></form><ToastContainer /></>)
      const stack = screen.getByRole('button', { name: /Alice reacted/ }).parentElement!
      expect(observe).toHaveBeenCalledWith(screen.getByRole('button', { name: 'Send' }).closest('form'))
      expect(stack.style.getPropertyValue('--toast-composer-inset')).toBe('48px')
      height = 96
      notifyResize()
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      expect(stack.style.getPropertyValue('--toast-composer-inset')).toBe('96px')
    } finally {
      rect.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('can open or dismiss an actionable toast without both actions firing', () => {
    const open = vi.fn()
    useToastStore.getState().addToast('info', 'Alice reacted', 0, open, 'bottom-right')
    useToastStore.getState().addToast('info', 'Bob reacted', 0, open, 'bottom-right')
    render(<ToastContainer />)

    const [dismiss] = screen.getAllByRole('button', { name: 'Dismiss' })
    fireEvent.keyDown(dismiss, { key: 'Enter' })
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(dismiss)
    expect(screen.queryByRole('button', { name: /Alice reacted/ })).not.toBeInTheDocument()

    fireEvent.keyDown(screen.getByRole('button', { name: /Bob reacted/ }), { key: 'Enter' })
    expect(open).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /Bob reacted/ })).not.toBeInTheDocument()
  })

  // FLM-145 review R7: arrival banners are announced politely, without moving focus.
  it('announces a clickable banner in a polite live region', () => {
    useToastStore.getState().addToast('info', 'Alice: hello', 0, () => {})
    const { baseElement } = render(<ToastContainer />)
    expect(baseElement.querySelector('[aria-live="polite"]')?.textContent).toBe('Alice: hello')
  })

  // FLM-228: notices anchor at the top, never the bottom where the composer is.
  it('anchors the stack at the top of the window', () => {
    useToastStore.getState().addToast('success', 'Top', 0)
    render(<ToastContainer />)
    const stack = document.querySelector('[data-toast-stack]') as HTMLElement
    expect(stack.className).not.toContain('bottom-')
    expect(stack.className).toContain('top-')
  })

  // FLM-228: with little room above the composer the stack shrinks, never overlapping it.
  describe('room above the composer', () => {
    const at = (bottomOrTop: number, key: 'bottom' | 'top') =>
      ({ getBoundingClientRect: () => ({ [key]: bottomOrTop }) as unknown as DOMRect })

    function mountPane(headerBottom: number, composerTop: number) {
      const main = document.createElement('main')
      main.innerHTML = '<header></header><form class="composer-form"></form>'
      document.body.appendChild(main)
      Object.assign(main.querySelector('header')!, at(headerBottom, 'bottom'))
      Object.assign(main.querySelector('.composer-form')!, at(composerTop, 'top'))
      return main
    }
    const stackStyle = () => (document.querySelector('[data-toast-stack]') as HTMLElement).style

    it('caps the stack at the space left, even when under one notice tall', () => {
      const main = mountPane(100, 150) // top 112, composer 150 -> 26px left
      useToastStore.getState().addToast('info', 'Tight', 0)
      render(<ToastContainer />)
      expect(stackStyle().top).toBe('112px')
      expect(stackStyle().maxHeight).toBe('26px')
      main.remove()
    })

    it('shows no notice when the composer leaves no room', () => {
      const main = mountPane(100, 90)
      useToastStore.getState().addToast('info', 'None', 0)
      render(<ToastContainer />)
      expect(stackStyle().maxHeight).toBe('0')
      main.remove()
    })
  })
})
