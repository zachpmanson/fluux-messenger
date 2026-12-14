// @vitest-environment jsdom
/**
 * Regression guard for the NON-VIRTUALIZED render path.
 *
 * The search result preview (SearchContextView) and StrangerRequestPreviewView
 * mount one MessageList per result with `staticMode`, and depend on every message
 * rendering directly into the DOM — there is no virtualizer window and no
 * virtualizer cache to leak between results.
 *
 * That contract lives in a single line of MessageList:
 *   const virtualized = isFeatureEnabled('enableMessageVirtualization') && !staticMode
 *
 * If the non-virtualized path is ever removed (e.g. making virtualization
 * unconditional and dropping the `&& !staticMode` guard), these previews break
 * silently. To make that failure loud, this test enables the virtualization flag
 * and deliberately does NOT mock @tanstack/react-virtual: with the guard intact,
 * staticMode forces the static map and every row renders; if the guard is removed,
 * the real virtualizer runs with no layout under jsdom and windows down to ~nothing,
 * so the "all rows present" assertion fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { FlatMessageList as MessageList } from './MessageList.flat-test-utils'
import { MessageList as SharedMessageList } from './MessageList'
import { createTestMessages } from './MessageList.test-utils'
import { scrollStateManager } from '@/utils/scrollStateManager'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))

vi.mock('@/hooks', () => ({
  useMessageCopyFormatter: vi.fn(),
  useMessageRangeSelection: vi.fn(() => ({
    copySelectedIds: new Set<string>(),
    selectionCount: 0,
    isSelecting: false,
    selectAll: vi.fn(),
    extendTo: vi.fn(),
    clearSelection: vi.fn(),
    copySelected: vi.fn(),
  })),
}))

describe('MessageList staticMode — non-virtualized render path (search/preview contract)', () => {
  beforeEach(() => scrollStateManager.reset())
  afterEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
  })

  const COUNT = 100
  const messages = createTestMessages(COUNT)
  const renderMessage = (m: { id: string }) => <div>{m.id}</div>

  it('renders every message even with the virtualization flag ON', () => {
    // Flag ON: without the `!staticMode` guard the real virtualizer would take over
    // and window the list down (to ~nothing under jsdom, which has no layout).
    localStorage.setItem('fluux:flags:enableMessageVirtualization', 'true')

    const { container } = render(
      <MessageList
        messages={messages}
        conversationId="static-conv"
        renderMessage={renderMessage}
        staticMode
      />,
    )

    const rows = container.querySelectorAll('[data-message-id]')
    expect(rows).toHaveLength(COUNT)
    // Spot-check first, middle, and last so a partial window can't pass by count alone.
    expect(container.querySelector('[data-message-id="msg-0"]')).not.toBeNull()
    expect(container.querySelector('[data-message-id="msg-50"]')).not.toBeNull()
    expect(container.querySelector(`[data-message-id="msg-${COUNT - 1}"]`)).not.toBeNull()
  })

  it('renders every message with the virtualization flag explicitly OFF', () => {
    // The flag defaults to ON in production, so the preview relies on staticMode to
    // force the static path. This covers the other branch: staticMode must also win
    // when virtualization is explicitly disabled.
    localStorage.setItem('fluux:flags:enableMessageVirtualization', 'false')

    const { container } = render(
      <MessageList
        messages={messages}
        conversationId="static-conv"
        renderMessage={renderMessage}
        staticMode
      />,
    )

    expect(container.querySelectorAll('[data-message-id]')).toHaveLength(COUNT)
  })

  it('keeps supplied thread order and does not install the live list shortcut', () => {
    const [reply, head] = createTestMessages(2)
    const { getByRole } = render(
      <SharedMessageList
        conversationId='thread-fixture'
        timeline={{ messages: [head, reply] }}
        renderMessage={renderMessage}
        staticRows={{ preserveOrder: true, localRegionLabel: 'Thread messages' }}
      />,
    )
    const scroller = getByRole('region', { name: 'Thread messages' })
    const scrollTo = vi.fn()
    scroller.scrollTo = scrollTo
    expect([...scroller.querySelectorAll('[data-message-id]')].map(row => row.getAttribute('data-message-id')))
      .toEqual([head.id, reply.id])
    expect(scroller).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(window, { key: 'Home' })
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('follows an accepted local send once its own row arrives, then leaves manual scroll alone', () => {
    const [head, unrelated, echo, later] = createTestMessages(4)
    const requested = 'accepted-origin'
    const timeline = (rows: typeof messages, acceptedSendId?: string) => <SharedMessageList
      conversationId="isolated-send"
      timeline={{ messages: rows }}
      renderMessage={renderMessage}
      staticRows={{ preserveOrder: true, localRegionLabel: 'Thread messages', acceptedSendId }}
    />
    const { getByRole, rerender } = render(timeline([head]))
    const scroller = getByRole('region', { name: 'Thread messages' })
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 800 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 200 })
    scroller.scrollTop = 90
    rerender(timeline([head, { ...unrelated, originId: requested, isOutgoing: false }], requested))
    expect(scroller.scrollTop).toBe(90)
    const ownEcho = { ...echo, originId: requested, isOutgoing: true }
    rerender(timeline([head, ownEcho], requested))
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(600)
    scroller.scrollTop = 120
    rerender(timeline([head, ownEcho, later], requested))
    expect(scroller.scrollTop).toBe(120)
  })

  it('follows incoming thread arrivals only when the reader was at the bottom', () => {
    const [head, older, first, second, third] = createTestMessages(5)
    const local = (rows: typeof messages, followIncoming = true) => <SharedMessageList
      conversationId="isolated-incoming"
      timeline={{ messages: rows }}
      renderMessage={renderMessage}
      staticRows={{ preserveOrder: true, localRegionLabel: 'Thread messages', followIncoming }}
    />
    const { getByRole, rerender } = render(local([head]))
    const scroller = getByRole('region', { name: 'Thread messages' })
    let height = 800
    Object.defineProperty(scroller, 'scrollHeight', { get: () => height })
    Object.defineProperty(scroller, 'clientHeight', { value: 200 })
    const userScroll = (top: number) => {
      scroller.scrollTop = top
      fireEvent.scroll(scroller)
    }
    userScroll(600)
    height = 1000
    rerender(local([head, first]))
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(800)

    userScroll(200)
    height = 1200
    rerender(local([head, first, second]))
    expect(scroller.scrollTop).toBe(200)

    userScroll(1000)
    height = 1400
    rerender(local([older, head, first, second]))
    expect(scroller.scrollTop).toBe(1000) // This was a prepend, not an arrival.
    userScroll(1200)
    height = 1600
    rerender(local([older, head, first, second, third]))
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(1400)
  })

  it('keeps Home navigation inside the isolated static preview scroller', () => {
    const { container } = render(
      <MessageList
        messages={messages}
        conversationId="static-conv"
        renderMessage={renderMessage}
        staticMode
      />,
    )
    const scroller = container.querySelector('[data-message-list]') as HTMLDivElement
    const scrollTo = vi.fn()
    scroller.scrollTo = scrollTo

    fireEvent.keyDown(window, { key: 'Home' })

    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
  })
})
