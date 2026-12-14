import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { Message } from '@fluux/sdk'
import { messageRowId } from '@/components/conversation/messageRowIdentity'
import { useChatDisplayReceipts } from './useChatDisplayReceipts'
import { useFocusedVisibleRows } from './useFocusedVisibleRows'
import { THROTTLE_MS, useViewportObserver } from './useViewportObserver'

const peer = 'bob@example.com'
const own = 'alice@example.com'
const session = { account: own, jid: `${own}/desktop` }
const connection = { windowVisible: true }
const settings = { sendReadReceipts: true }
const chat = { activeConversationId: peer, messages: new Map<string, Message[]>() }
const getRoom = vi.fn<(jid: string) => { jid: string } | undefined>()
const sendChatMarker = vi.fn().mockResolvedValue(undefined)
const client = { getJid: () => session.jid, messages: { sendChatMarker } }

vi.mock('@fluux/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@fluux/sdk')>()),
  getStorageScopeJid: () => session.account,
  chatStore: { getState: () => chat },
  connectionStore: { getState: () => connection },
  roomStore: { getState: () => ({ getRoom }) },
}))

vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: Object.assign((select: (s: typeof settings) => unknown) => select(settings), {
    getState: () => settings,
  }),
}))

function message(id: string, overrides?: Partial<Message>): Message {
  return {
    type: 'chat', conversationId: peer, from: peer, id, stanzaId: `archive-${id}`,
    originId: undefined, timestamp: new Date(), body: id, isOutgoing: false, ...overrides,
  }
}

beforeEach(() => {
  session.account = own
  session.jid = `${own}/desktop`
  connection.windowVisible = true
  settings.sendReadReceipts = true
  chat.activeConversationId = peer
  chat.messages.clear()
  sendChatMarker.mockClear()
  getRoom.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const current = () => true
const rect = (top: number, height: number) => new DOMRect(0, top, 600, height)

describe('useChatDisplayReceipts', () => {
  it('does not acknowledge a newer DM below a synced anchor until half of its bubble is visible', () => {
    const syncedAnchor = message('synced-anchor')
    const newer = message('after-known-gap')
    const rows = [syncedAnchor, newer]
    chat.messages.set(peer, rows)

    vi.useFakeTimers()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    let reportIntersection!: (entries: Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>[]) => void
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) {
        reportIntersection = entries => callback(entries as IntersectionObserverEntry[], this as unknown as IntersectionObserver)
      }
      observe() {}
      disconnect() {}
    })

    const scroller = document.createElement('div')
    const [anchorEl, newerEl] = rows.map(row => {
      const wrapper = document.createElement('div')
      const bubble = document.createElement('div')
      wrapper.dataset.messageId = bubble.dataset.messageId = row.id
      wrapper.dataset.messageRowId = messageRowId(row)
      wrapper.append(bubble)
      scroller.append(wrapper)
      return { wrapper, bubble }
    })
    const gapControl = document.createElement('button')
    gapControl.textContent = 'Load missing history'
    newerEl.wrapper.prepend(gapControl)
    const ref = { current: scroller }
    document.body.append(scroller)
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(0, 400))
    vi.spyOn(anchorEl.bubble, 'getBoundingClientRect').mockReturnValue(rect(80, 60))
    const newerWrapperRect = vi.spyOn(newerEl.wrapper, 'getBoundingClientRect').mockReturnValue(rect(450, 150))
    const newerBubbleRect = vi.spyOn(newerEl.bubble, 'getBoundingClientRect').mockReturnValue(rect(540, 60))
    const view = renderHook(() => {
      const onRows = useChatDisplayReceipts(client, peer)
      const onVisibleRows = useFocusedVisibleRows(ref, rows, onRows, true, peer)
      useViewportObserver({ scrollContainerRef: ref, conversationId: peer, onVisibleRows, focusedRowTarget: 'bubble' })
    })

    try {
      expect(sendChatMarker).not.toHaveBeenCalled()
      act(() => {
        reportIntersection([{ target: anchorEl.bubble, isIntersecting: true }, { target: newerEl.wrapper, isIntersecting: false }])
        vi.advanceTimersByTime(THROTTLE_MS)
      })
      expect(sendChatMarker).not.toHaveBeenCalled()

      // Only the gap controls are visible; over half the wrapper is in view.
      newerWrapperRect.mockReturnValue(rect(320, 150))
      newerBubbleRect.mockReturnValue(rect(410, 60))
      act(() => {
        reportIntersection([{ target: anchorEl.bubble, isIntersecting: false }, { target: newerEl.wrapper, isIntersecting: true }])
        vi.advanceTimersByTime(THROTTLE_MS)
      })
      expect(sendChatMarker).not.toHaveBeenCalled()

      newerWrapperRect.mockReturnValue(rect(290, 150))
      newerBubbleRect.mockReturnValue(rect(380, 60))
      act(() => {
        reportIntersection([{ target: newerEl.bubble, isIntersecting: true }])
        vi.advanceTimersByTime(THROTTLE_MS)
      })
      expect(sendChatMarker).not.toHaveBeenCalled()

      newerWrapperRect.mockReturnValue(rect(280, 150))
      newerBubbleRect.mockReturnValue(rect(370, 60))
      act(() => {
        scroller.dispatchEvent(new Event('scroll'))
        vi.advanceTimersByTime(THROTTLE_MS)
      })
      expect(sendChatMarker).toHaveBeenCalledExactlyOnceWith(peer, newer.id, 'displayed')
    } finally {
      view.unmount()
      scroller.remove()
    }
  })

  it('ignores a folded newest row and evidence for a replaced row with the same id', () => {
    const earlier = message('visible')
    const folded = message('folded')
    chat.messages.set(peer, [earlier, folded])
    const { result } = renderHook(() => useChatDisplayReceipts(client, peer))

    result.current?.([earlier], current)
    result.current?.([{ ...folded }], current)
    expect(sendChatMarker).not.toHaveBeenCalled()
  })

  it('ignores outgoing echoes, another sender, and locally synthesized ids', () => {
    const { result } = renderHook(() => useChatDisplayReceipts(client, peer))
    for (const row of [
      message('outgoing', { isOutgoing: true, from: own }),
      message('self', { from: own }),
      message('wrong-sender', { from: 'someone@example.com' }),
      message('stable-12345678-abcdef01'),
    ]) {
      chat.messages.set(peer, [row])
      result.current?.([row], current)
    }
    expect(sendChatMarker).not.toHaveBeenCalled()
  })

  it('requires current, permitted evidence from the focused DM', () => {
    const row = message('private')
    chat.messages.set(peer, [row])
    const { result } = renderHook(() => useChatDisplayReceipts(client, peer))
    const viewed = result.current!

    viewed([row], () => false)
    connection.windowVisible = false
    viewed([row], current)
    connection.windowVisible = true
    settings.sendReadReceipts = false
    viewed([row], current)
    settings.sendReadReceipts = true
    chat.activeConversationId = 'different@example.com'
    viewed([row], current)
    chat.activeConversationId = peer
    getRoom.mockReturnValue({ jid: peer })
    viewed([row], current)
    expect(sendChatMarker).not.toHaveBeenCalled()
  })

  it('deduplicates the peer message id within an account and rejects evidence after an account change', () => {
    const row = message('same-peer-id')
    chat.messages.set(peer, [row])
    const { result, rerender } = renderHook(() => useChatDisplayReceipts(client, peer))
    const oldAccountViewed = result.current!
    oldAccountViewed([row], current)
    oldAccountViewed([row], current)
    expect(sendChatMarker).toHaveBeenCalledTimes(1)

    session.account = 'another@example.com'
    const nextRow = message('not-yet-sent')
    chat.messages.set(peer, [nextRow])
    oldAccountViewed([nextRow], current)
    rerender()
    result.current?.([nextRow], current) // The client has not switched accounts yet.
    expect(sendChatMarker).toHaveBeenCalledTimes(1)

    session.jid = `${session.account}/desktop`
    const otherAccountRow = { ...row }
    chat.messages.set(peer, [otherAccountRow])
    result.current?.([otherAccountRow], current)
    expect(sendChatMarker).toHaveBeenCalledTimes(2)
  })
})
