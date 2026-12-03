/**
 * Two messages from one sender may share a client id — a restarted client can
 * re-issue one — while their archive ids prove them distinct. In a 1:1
 * conversation both must be held, persisted and indexed, and every mutation
 * that holds one of them must reach that one. See `docs/MESSAGE_IDENTIFIERS.md`.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { chatStore, chatTimelineConfig } from './chatStore'
import { appendLive, mergeArchive } from './shared/messageTimeline'
import type { Message } from '../core/types'
import { _resetStorageScopeForTesting } from '../utils/storageScope'
import { _resetForTesting } from './shared/throttledStorage'
import { _clearAllTransientForTesting, transientCounts } from './shared/transientUnread'
import { getStorageScopeJid } from '../utils/storageScope'

const localStorageMock = (() => {
  let store: Record<string, string> = {}
  return {
    getItem: vi.fn((key: string) => store[key] || null),
    setItem: vi.fn((key: string, value: string) => { store[key] = value }),
    removeItem: vi.fn((key: string) => { delete store[key] }),
    clear: vi.fn(() => { store = {} }),
  }
})()
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true })

vi.mock('../utils/messageCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/messageCache')>()
  return {
    ...actual,
    saveMessage: vi.fn().mockResolvedValue(undefined),
    saveMessageWithResult: vi.fn().mockResolvedValue(true),
    saveMessages: vi.fn().mockResolvedValue(true),
    getMessages: vi.fn().mockResolvedValue([]),
    getMessagesAround: vi.fn().mockResolvedValue([]),
    readMessages: vi.fn().mockResolvedValue({ status: 'ok', value: [] }),
    updateMessage: vi.fn().mockResolvedValue(undefined),
    updateMessageReactions: vi.fn().mockResolvedValue(true),
    deleteMessage: vi.fn().mockResolvedValue(undefined),
  }
})
vi.mock('../utils/searchIndex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/searchIndex')>()
  return {
    ...actual,
    indexMessage: vi.fn().mockResolvedValue(undefined),
    indexMessages: vi.fn().mockResolvedValue(undefined),
    updateMessage: vi.fn().mockResolvedValue(undefined),
    removeMessage: vi.fn().mockResolvedValue(undefined),
  }
})
import * as messageCache from '../utils/messageCache'
import * as searchIndex from '../utils/searchIndex'

const A = 'alice@example.test'
const LATER = new Date(1_700_000_001_000)

function msg(over: Partial<Message>): Message {
  return {
    type: 'chat', id: 'X', conversationId: A, from: A, originId: undefined, stanzaId: undefined,
    body: 'b', timestamp: new Date(1_700_000_000_000), isOutgoing: false, ...over,
  }
}

const first = () => msg({ stanzaId: 's1', body: 'first' })
const second = () => msg({ stanzaId: 's2', body: 'second', timestamp: LATER })
const resident = () => chatStore.getState().messages.get(A) ?? []

function resetStore(activeConversationId: string | null = A) {
  _resetStorageScopeForTesting()
  _clearAllTransientForTesting()
  localStorageMock.clear()
  chatStore.setState({
    conversationEntities: new Map(), conversationMeta: new Map(), conversations: new Map(),
    messages: new Map(), activeConversationId, archivedConversations: new Set(), mamQueryStates: new Map(),
    conversationGaps: new Map(), conversationCoverage: new Map(), pendingRetractions: new Map(),
    typingStates: new Map(), drafts: new Map(), windowAtLiveEdge: new Map(),
  })
  _resetForTesting()
  vi.clearAllMocks()
  vi.mocked(messageCache.saveMessageWithResult).mockResolvedValue(true)
  vi.mocked(messageCache.getMessages).mockResolvedValue([])
}

describe('chat timeline with a reused client id', () => {
  const config = chatTimelineConfig()

  it('appendLive accepts a live message whose archive id contradicts the resident one', () => {
    const result = appendLive([first()], second(), true, config)
    expect(result.kind).toBe('appended')
    if (result.kind !== 'appended') return
    expect(result.messages.map(m => m.stanzaId)).toEqual(['s1', 's2'])
  })

  it('appendLive still merges an archive copy of the resident message', () => {
    const live = msg({ body: 'first' })
    const result = appendLive([live], first(), true, config)
    expect(result.kind).toBe('duplicate-backfilled')
    if (result.kind !== 'duplicate-backfilled') return
    expect(result.messages.map(m => m.stanzaId)).toEqual(['s1'])
  })

  it('appendLive treats a copy sharing the stanza-id as the same message despite another origin-id', () => {
    const result = appendLive([msg({ id: 'A', stanzaId: 's9', originId: 'oA' })], msg({ id: 'B', stanzaId: 's9', originId: 'oB' }), true, config)
    expect(result.kind).not.toBe('appended')
  })

  it('mergeArchive keeps a page message whose archive id contradicts the resident one', () => {
    for (const direction of ['backward', 'forward'] as const) {
      const result = mergeArchive([first()], [second()], direction, config)
      expect(result.newMessages.map(m => m.stanzaId)).toEqual(['s2'])
      expect(result.patched).toEqual([])
      expect(result.resident.map(m => m.stanzaId)).toEqual(['s1', 's2'])
    }
  })

  it('mergeArchive backfills, and never onto a twin, the archive id of the resident copy', () => {
    const live = msg({ body: 'first' })
    const result = mergeArchive([live, second()], [first()], 'forward', config)
    expect(result.newMessages).toEqual([])
    expect(result.resident.map(m => m.stanzaId)).toEqual(['s1', 's2'])
  })
})

describe('resident chat window with a reused client id', () => {
  beforeEach(() => resetStore())

  it('holds, persists and indexes a live message sharing from+id with a resident row', () => {
    chatStore.getState().addMessage(first())
    chatStore.getState().addMessage(second())
    expect(resident().map(m => [m.stanzaId, m.body])).toEqual([['s1', 'first'], ['s2', 'second']])
    expect(vi.mocked(messageCache.saveMessageWithResult).mock.calls.map(c => c[1].stanzaId)).toEqual(['s1', 's2'])
    expect(vi.mocked(searchIndex.indexMessage).mock.calls.map(c => c[0].stanzaId)).toEqual(['s1', 's2'])
  })

  it('holds and persists a MAM page message sharing from+id with a resident row', () => {
    chatStore.getState().addMessage(first())
    chatStore.getState().mergeMAMMessages(A, [second()], { last: 's2' }, true, 'forward')
    expect(resident().map(m => [m.stanzaId, m.body])).toEqual([['s1', 'first'], ['s2', 'second']])
    expect(vi.mocked(messageCache.saveMessages).mock.calls.flatMap(c => c[1].map(m => m.stanzaId))).toEqual(['s2'])
  })

  it('persists both when the conversation is not resident', () => {
    resetStore(null)
    chatStore.getState().addMessage(first())
    chatStore.setState({ messages: new Map() })
    chatStore.getState().addMessage(second())
    expect(vi.mocked(messageCache.saveMessageWithResult).mock.calls.map(c => c[1].stanzaId)).toEqual(['s1', 's2'])
  })

  it('loads both cached rows into the window', async () => {
    vi.mocked(messageCache.getMessages).mockResolvedValueOnce([first(), second()])
    await chatStore.getState().loadMessagesFromCache(A, { limit: 100 })
    expect(resident().map(m => [m.id, m.stanzaId])).toEqual([['X', 's1'], ['X', 's2']])
  })
})

describe('resident direct-thread refusal', () => {
  const threaded = () => ({ ...first(), threadId: 'topic', threadIsProtected: true, reactions: { '👍': [A] } })
  const refusal = (row: Message): Message => ({
    ...row, threadId: undefined, threadIsProtected: undefined, threadMetadataDiscarded: true,
  })
  const seed = (rows: Message[], parked = false) => chatStore.setState({
    messages: new Map([[A, rows]]), windowAtLiveEdge: parked ? new Map([[A, false]]) : new Map(),
  })
  const fetchArchive = (page: Message[]) => chatStore.getState().mergeMAMMessages(A, page, {}, false, 'forward')

  beforeEach(() => resetStore())

  it.each(['latest', 'around', 'older', 'newer', 'recenter', 'parked'] as const)(
    'keeps a cache duplicate refusal on the already-archived resident (%s)', async load => {
      const held = threaded()
      const parked = load === 'parked'
      seed([held], parked)
      const copy = { ...refusal(held), body: 'cached body', reactions: undefined }
      const page = parked ? [copy, second()] : [copy]
      const state = chatStore.getState()
      if (load === 'around') {
        vi.mocked(messageCache.getMessagesAround).mockResolvedValueOnce(page)
        await state.loadMessagesAroundFromCache(A, { id: held.id, stanzaId: held.stanzaId })
      } else if (load === 'newer' || load === 'recenter') {
        vi.mocked(messageCache.readMessages).mockResolvedValueOnce({ status: 'ok', value: page })
        if (load === 'newer') await state.loadNewerMessagesFromCache(A)
        else await state.recenterToLatest(A)
      } else {
        vi.mocked(messageCache.getMessages).mockResolvedValueOnce(page)
        if (load === 'older') await state.loadOlderMessagesFromCache(A)
        else await state.loadMessagesFromCache(A)
      }
      expect(resident()).toEqual([refusal(held)])
      expect(resident()[0].reactions).toBe(held.reactions)
      expect(chatStore.getState().windowAtLiveEdge.get(A)).toBe(parked ? false : undefined)
    },
  )

  it('keeps the refusal from a reconciled MAM duplicate with no archive ID to backfill', async () => {
    const held = threaded()
    seed([held])
    const state = chatStore.getState()
    const reconciled = await state.reconcileHistoryMessages([first()])
    expect(reconciled[0].threadMetadataDiscarded).toBe(true)
    fetchArchive(reconciled)
    expect(resident()).toEqual([refusal(held)])
    expect(messageCache.saveMessages).toHaveBeenCalledExactlyOnceWith('chat', [refusal(held)])
  })

  it.each([false, true])('patches a loaded non-active window without attaching new page rows (mixed page: %s)', async mixed => {
    const held = threaded()
    seed([held], true)
    chatStore.setState({ activeConversationId: null })
    const unrelated = { ...second(), id: 'later-client' }
    const page = await chatStore.getState().reconcileHistoryMessages(mixed ? [first(), unrelated] : [first()])
    fetchArchive(page)
    expect(resident()).toEqual([refusal(held)])
    expect(chatStore.getState().windowAtLiveEdge.get(A)).toBe(false)
    expect(messageCache.saveMessages).toHaveBeenCalledExactlyOnceWith('chat', mixed ? [page[1], refusal(held)] : [refusal(held)])
  })

  it('does not allocate a window for an unloaded non-active MAM page', async () => {
    chatStore.setState({ activeConversationId: null })
    const page = await chatStore.getState().reconcileHistoryMessages([refusal(first())])
    fetchArchive(page)
    expect(chatStore.getState().messages.has(A)).toBe(false)
    expect(messageCache.saveMessages).toHaveBeenCalledExactlyOnceWith('chat', page)
  })

  it.each([false, true])('patches a parked MAM duplicate without attaching the page (has archive ID: %s)', async hasArchiveId => {
    const held = { ...threaded(), stanzaId: hasArchiveId ? 's1' : undefined }
    seed([held], true)
    const newer = { ...second(), id: 'later-client' }
    const page = await chatStore.getState().reconcileHistoryMessages([{ ...refusal(first()), body: 'archive body' }, newer])
    fetchArchive(page)
    const patched = { ...refusal(held), stanzaId: 's1' }
    expect(resident()).toEqual([patched])
    expect(chatStore.getState().windowAtLiveEdge.get(A)).toBe(false)
    expect(messageCache.saveMessages).toHaveBeenCalledExactlyOnceWith('chat', [page[1], patched])
  })

  it.each(['cache', 'archive'] as const)('does not transfer %s refusal between conflicting occurrences', async source => {
    const held = threaded()
    seed([held])
    const copy = refusal(second())
    if (source === 'archive') fetchArchive([copy])
    else {
      vi.mocked(messageCache.getMessages).mockResolvedValueOnce([copy])
      await chatStore.getState().loadMessagesFromCache(A)
    }
    expect(resident()).toEqual([held, copy])
    expect(resident()[0]).toBe(held)
  })

  it.each([false, true])('queues an independent archive row without backfilling weak resident matches (intake marked: %s)', async marked => {
    const rows = [
      { ...threaded(), stanzaId: undefined, originId: 'o1' },
      { ...second(), stanzaId: undefined, originId: 'o2' },
    ]
    seed(rows)
    const incoming = { ...first(), stanzaId: 'independent-entry' }
    const original = marked ? refusal(incoming) : incoming
    const page = await chatStore.getState().reconcileHistoryMessages([original])
    expect(page[0]).toMatchObject(original)
    expect(page[0].threadMetadataDiscarded).toBe(original.threadMetadataDiscarded)
    fetchArchive(page)
    expect(resident()).toHaveLength(3)
    expect(resident()).toEqual(expect.arrayContaining([...rows, page[0]]))
    expect(messageCache.saveMessages).toHaveBeenCalledExactlyOnceWith('chat', page)
  })

  it('queues a guarded archive write ahead of an exact resident backfill', async () => {
    const exact = threaded()
    const weak = { ...refusal(exact), stanzaId: undefined, originId: 'weak-origin' }
    seed([weak, exact])
    const page = await chatStore.getState().reconcileHistoryMessages([
      { ...exact, ownArchiveId: 'archive-entry', ownArchiveBy: 'owner@example.test' },
    ])
    expect(page[0].originId).toBeUndefined()
    expect(page[0].threadId).toBe(exact.threadId)
    fetchArchive(page)
    expect(resident()).toHaveLength(2)
    expect(messageCache.saveMessages).toHaveBeenCalledExactlyOnceWith('chat', [page[0], {
      ...exact, ownArchiveId: 'archive-entry', ownArchiveBy: 'owner@example.test',
    }])
  })

  it('does not let an archive backfill disambiguate a refusal between competing copies in the same page', () => {
    const held = { ...threaded(), stanzaId: undefined }
    seed([held])
    fetchArchive([refusal(first()), second()])
    expect(resident()[0]).toMatchObject({ stanzaId: 's1', threadId: held.threadId, threadIsProtected: true })
    expect(resident()[0].threadMetadataDiscarded).toBeUndefined()
  })

  it.each(['cache', 'archive'] as const)('leaves a resident row untouched when a %s duplicate has no marker', async source => {
    const rows = [threaded()]
    seed(rows)
    if (source === 'archive') fetchArchive([first()])
    else {
      vi.mocked(messageCache.getMessages).mockResolvedValueOnce([first()])
      await chatStore.getState().loadMessagesFromCache(A)
    }
    expect(resident()).toBe(rows)
  })
})

describe('resident mutators addressing one of two twins', () => {
  beforeEach(async () => {
    resetStore()
    vi.mocked(messageCache.getMessages).mockResolvedValueOnce([
      first(),
      msg({ stanzaId: 's2', body: '[encrypted]', encryptedPayload: 'CIPHERTEXT', timestamp: LATER }),
    ])
    await chatStore.getState().loadMessagesFromCache(A, { limit: 100 })
  })

  it('updateMessage by the archive reference writes onto the named twin, in memory and in the cache', () => {
    chatStore.getState().updateMessage(A, 's2', { body: 'decrypted second', encryptedPayload: undefined })
    expect(resident().map(m => [m.stanzaId, m.body])).toEqual([['s1', 'first'], ['s2', 'decrypted second']])
    const [call] = vi.mocked(messageCache.updateMessage).mock.calls
    expect(call[2]).toBe('X')
    expect(call[6]).toMatchObject({ stanzaId: 's2' })
  })

  it('getMessage and removeMessage by the archive reference pick the named twin', () => {
    expect(chatStore.getState().getMessage(A, 's2')?.body).toBe('[encrypted]')
    chatStore.getState().removeMessage(A, 's2')
    expect(resident().map(m => m.stanzaId)).toEqual(['s1'])
    const [call] = vi.mocked(messageCache.deleteMessage).mock.calls
    expect(call[2]).toBe('X')
    expect(call[5]).toMatchObject({ stanzaId: 's2' })
  })

  it('updateReactions naming the archive id lands on that twin, in memory and in the cache', () => {
    chatStore.getState().updateReactions(A, 's2', 'bob@example.test', ['👍'])
    expect(resident().map(m => [m.stanzaId, Object.keys(m.reactions ?? {})])).toEqual([['s1', []], ['s2', ['👍']]])
    expect(messageCache.updateMessageReactions).toHaveBeenCalledWith(
      'chat', A, 's2', 'bob@example.test', ['👍'],
      expect.objectContaining({ id: 'X', stanzaId: 's2' }), expect.any(Number),
    )
  })

  it('a correction of the second twin, addressed by its archive reference, edits only that twin', () => {
    chatStore.getState().updateMessage(A, 's2', { body: 'edited', isEdited: true }, undefined, { actorJid: A })
    expect(resident().map(m => [m.stanzaId, m.body])).toEqual([['s1', 'first'], ['s2', 'edited']])
  })

  it('a retraction naming the archive id tombstones only that twin', () => {
    chatStore.getState().updateMessage(A, 's2', { isRetracted: true, retractedAt: LATER })
    expect(resident().map(m => [m.stanzaId, m.isRetracted ?? false])).toEqual([['s1', false], ['s2', true]])
  })
})


describe('unseen chat twins before durable settlement', () => {
  beforeEach(() => {
    resetStore(null)
    chatStore.getState().addConversation({ id: A, name: 'Alice', type: 'chat', unreadCount: 0 })
  })

  const overlayCount = () => transientCounts({ accountScope: getStorageScopeJid() ?? '', kind: 'chat', entityId: A }, undefined).unread

  it.each(['stanza', 'origin'] as const)('counts both %s twins and settles each write independently', async identity => {
    const writes: Array<(value: boolean) => void> = []
    vi.mocked(messageCache.saveMessageWithResult).mockImplementation(() => new Promise(resolve => { writes.push(resolve) }))
    const twins = identity === 'stanza'
      ? [first(), msg({ ...second(), timestamp: first().timestamp })]
      : [msg({ originId: 'o1' }), msg({ originId: 'o2' })]
    for (const twin of twins) chatStore.getState().addMessage(twin)
    expect(overlayCount()).toBe(2)
    expect(chatStore.getState().conversationMeta.get(A)?.unreadCount).toBe(2)
    writes[0](true)
    await vi.waitFor(() => expect(overlayCount()).toBe(1))
    writes[1](true)
    await vi.waitFor(() => expect(overlayCount()).toBe(0))
  })

  it('drops only the retracted twin from never-persisted unread arrivals', () => {
    for (const twin of [first(), second()]) chatStore.getState().addMessage({ ...twin, noLocalStore: true } as Message)
    expect(overlayCount()).toBe(2)
    chatStore.getState().updateMessage(A, second(), { isRetracted: true })
    expect(overlayCount()).toBe(1)
    chatStore.getState().removeMessage(A, 's1')
    expect(overlayCount()).toBe(0)
  })
})
