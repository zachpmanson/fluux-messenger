/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ResizableRightPanel } from './ResizableRightPanel'

const roomKey = 'fluux:right-panel-width:room-members'
const dmKey = 'fluux:right-panel-width:dm'
let contentWidth: number
let measure: () => void

function Fixture({ room = false, docked = true }: { room?: boolean; docked?: boolean }) {
  return <div ref={element => {
    if (element) Object.defineProperty(element, 'clientWidth', { configurable: true, get: () => contentWidth })
  }}>
    <ResizableRightPanel kind={room ? 'room-members' : 'dm'} docked={docked} label="Threads" onClose={() => {}}>
      <p>Thread history</p>
    </ResizableRightPanel>
  </div>
}

function renderPanel(room = false) {
  const view = render(<Fixture room={room} />)
  // Deliver the resize notification after the fixture's parent ref is attached.
  act(() => measure())
  return view
}

function pointer(handle: HTMLElement, type: string, clientX = 0, pointerId = 1) {
  fireEvent(handle, Object.assign(new MouseEvent(type, { clientX, bubbles: true, cancelable: true }), {
    pointerId, isPrimary: pointerId === 1,
  }))
}

function mockCapture(handle: HTMLElement) {
  const captured = new Set<number>()
  return Object.assign(handle, {
    setPointerCapture: vi.fn((id: number) => { captured.add(id) }),
    hasPointerCapture: vi.fn((id: number) => captured.has(id)),
    releasePointerCapture: vi.fn((id: number) => { captured.delete(id) }),
  })
}

function expectWidth(handle: HTMLElement, width: number) {
  expect(handle).toHaveAttribute('aria-valuenow', String(width))
  const controlled = document.getElementById(handle.getAttribute('aria-controls')!)!
  expect(controlled.style.getPropertyValue('--right-panel-width')).toBe(`${width}px`)
}

describe('docked right panel resize', () => {
  beforeEach(() => {
    contentWidth = 720
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { measure = callback }
      observe() {}
      disconnect() {}
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.removeItem(roomKey)
    localStorage.removeItem(dmKey)
  })

  it('uses the existing default widths, clamps to the content row, and restores the preferred width when there is space', () => {
    localStorage.setItem(dmKey, 'invalid')
    const { unmount } = renderPanel()
    const handle = screen.getByRole('separator', { name: 'Threads' })
    expect(handle).toHaveAttribute('aria-orientation', 'vertical')
    expect(handle).toHaveAttribute('tabindex', '0')
    expect(handle).toHaveAttribute('aria-valuemin', '208')
    expect(handle).toHaveAttribute('aria-valuemax', '464')
    expectWidth(handle, 320)

    for (const [available, expected] of [[500, 244], [300, 150], [720, 320]]) {
      contentWidth = available
      act(() => measure())
      expectWidth(handle, expected)
    }

    unmount()
    renderPanel(true)
    expectWidth(screen.getByRole('separator'), 256)
  })

  it('supports keyboard limits, logical RTL direction, and persistence across remount', () => {
    const { unmount } = renderPanel()
    const handle = screen.getByRole('separator')
    expect(fireEvent.keyDown(handle, { key: 'ArrowLeft' })).toBe(false)
    expectWidth(handle, 336)
    handle.style.direction = 'rtl'
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expectWidth(handle, 320)
    fireEvent.keyDown(handle, { key: 'Home' })
    expectWidth(handle, 208)
    fireEvent.keyDown(handle, { key: 'End' })
    expectWidth(handle, 464)
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expectWidth(handle, 448)

    unmount()
    renderPanel()
    expectWidth(screen.getByRole('separator'), 448)
  })

  it('uses pointer capture through release, cancel and capture loss, and ignores other pointers', () => {
    renderPanel(true)
    const handle = mockCapture(screen.getByRole('separator'))
    pointer(handle, 'pointerdown', 460, 2)
    expect(handle.setPointerCapture).not.toHaveBeenCalled()
    pointer(handle, 'pointerdown', 460)
    expect(handle.setPointerCapture).toHaveBeenCalledWith(1)
    pointer(handle, 'pointermove', 400, 2)
    expectWidth(handle, 256)
    pointer(handle, 'pointermove', 420)
    expectWidth(handle, 296)
    expect(localStorage.getItem(roomKey)).toBeNull()
    pointer(handle, 'pointerup', 410)
    expectWidth(handle, 306)
    expect(handle.releasePointerCapture).toHaveBeenCalledWith(1)
    expect(localStorage.getItem(roomKey)).toBe('306')

    handle.style.direction = 'rtl'
    pointer(handle, 'pointerdown', 300)
    pointer(handle, 'pointermove', 330)
    expectWidth(handle, 336)
    pointer(handle, 'pointercancel')
    expect(handle.releasePointerCapture).toHaveBeenCalledTimes(2)
    pointer(handle, 'pointermove', 600)
    expectWidth(handle, 336)

    pointer(handle, 'pointerdown', 330)
    handle.releasePointerCapture(1)
    pointer(handle, 'lostpointercapture')
    pointer(handle, 'pointermove', 600)
    expectWidth(handle, 336)
  })
})
