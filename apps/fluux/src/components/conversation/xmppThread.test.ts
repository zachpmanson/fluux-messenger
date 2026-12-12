import { describe, expect, it } from 'vitest'
import { makeReadPointer, messageRowRef, type Message, type RoomMessage } from '@fluux/sdk'
import { messageRowId } from './messageRowIdentity'
import { collapseThreadReplies, directThreadHead, directThreadKey, explicitThreadSelection, footerThreadOpeners, indexDirectThreads, indexRoomThreads, loadedThreadMessages, roomThreadHeadId, unreadThreadKeys } from './xmppThread'

const alice = 'alice@example.org'
const bob = 'bob@example.org'
const row = (fields: Partial<Message> = {}): Message => ({
  type: 'chat', conversationId: bob, from: alice, id: 'sender-stanza-id', originId: undefined,
  stanzaId: 'local-archive-id', body: 'The head', timestamp: new Date(100), isOutgoing: true, ...fields,
})

function lookup(messages: Message[], jid: string, selection: NonNullable<ReturnType<typeof directThreadHead>>) {
  return loadedThreadMessages(messages, selection, indexDirectThreads(messages, jid).heads.get(directThreadKey(selection)))
}

describe('direct XMPP head lookup', () => {
  it.each([undefined, 'origin-id'])('maps both sides by sender identity (%s)', originId => {
    const sent = row({ originId })
    const received = row({ originId, ...(originId && { id: 'rewritten-id' }), from: `${alice}/mobile`, conversationId: alice,
      isOutgoing: false, stanzaId: 'other-archive-id', ownArchiveId: 'other-cursor', timestamp: new Date(200) })
    const local = directThreadHead(sent, bob)!
    const remote = directThreadHead(received, alice)!
    expect(remote.threadId).toBe(local.threadId)
    const reply = row({ id: 'reply', from: bob, conversationId: alice, body: 'New text', threadId: local.threadId })
    expect(lookup([received, reply], alice, remote)).toEqual([received, reply])
  })

  it('distinguishes opposite authors and reused IDs, and does not guess between identical twins', () => {
    const head = row()
    const oppositeAuthor = row({ from: bob })
    const reusedId = row({ body: 'Different content', stanzaId: 'second-archive-id' })
    const twin = row({ stanzaId: 'third-archive-id' })
    const selection = directThreadHead(head, bob)!
    expect(directThreadHead(oppositeAuthor, bob)?.threadId).not.toBe(selection.threadId)
    expect(directThreadHead(reusedId, bob)?.threadId).not.toBe(selection.threadId)
    const reply = row({ id: 'reply', threadId: selection.threadId })
    expect(lookup([oppositeAuthor, reusedId, head, reply], bob, selection)).toEqual([head, reply])
    expect(lookup([oppositeAuthor, reusedId, head, twin, reply], bob, selection)).toEqual([reply])
    expect(directThreadHead(row({ id: 'stable-deadbeef-cafe0123' }), bob)).toBeUndefined()
    expect(directThreadHead(row({ isEdited: true }), bob)).toBeUndefined()
  })

  it('does not offer a head or a thread selection after the cache discards thread metadata', () => {
    const unthreaded = row({ securityContext: { protocolId: 'openpgp', trust: 'verified' } })
    const head = directThreadHead(unthreaded, bob)!
    expect(head.protection).toBe('encrypted')
    const discarded = row({ ...unthreaded, threadMetadataDiscarded: true })
    expect(directThreadHead(discarded, bob)).toBeUndefined()
    expect(explicitThreadSelection({ ...discarded, threadId: head.threadId, threadIsProtected: true })).toBeUndefined()
  })

  it('does not attach a plaintext, outer encrypted, or reply-only row to a protected token', () => {
    const securityContext = { protocolId: 'openpgp', trust: 'verified' } as const
    const protectedHead = row({ securityContext })
    const plainHead = row()
    const selection = directThreadHead(protectedHead, bob)!
    const common = { threadId: selection.threadId, body: 'New text' }
    const protectedReply = row({ ...common, id: 'protected', threadIsProtected: true, securityContext })
    const forgedOuter = row({ ...common, id: 'outer', securityContext })
    const cleartext = row({ ...common, id: 'plain' })
    const replyOnly = row({ id: 'reply-only', replyTo: { id: protectedHead.id }, securityContext })
    const rows = [plainHead, protectedHead, protectedReply, forgedOuter, cleartext, replyOnly]
    expect(lookup(rows, bob, selection)).toEqual([protectedHead, protectedReply])
    expect(lookup(rows, bob, directThreadHead(plainHead, bob)!)).toEqual([plainHead, cleartext])
    expect(explicitThreadSelection(forgedOuter)).toBeUndefined()
  })

  it('deduplicates the known DM peer across resources and never presents another sender', () => {
    const head = row()
    const selection = directThreadHead(head, bob)!
    const threadId = selection.threadId
    const replies = [
      row({ id: 'bob-laptop', from: `${bob}/laptop`, isOutgoing: false, threadId }),
      row({ id: 'bob-phone', from: `${bob}/phone`, isOutgoing: false, threadId }),
      row({ id: 'unexpected-sender', from: 'other@example.org', isOutgoing: false, threadId }),
    ]
    const index = indexDirectThreads([head, ...replies], bob)
    const key = directThreadKey(selection)
    expect(index.count(key)).toBe(4)
    expect(index.participants(key)).toMatchObject({ count: 2, preview: [
      { key: 'self', author: 'self' }, { key: 'peer', author: 'peer' },
    ] })
  })
})

describe('thread unread keys', () => {
  const scope = { type: 'chat', jid: bob } as const
  const head = row({ isOutgoing: false, from: bob })
  const selection = directThreadHead(head, bob)!
  const threadId = selection.threadId
  const reply = row({ id: 'reply', from: `${bob}/phone`, threadId, isOutgoing: false })
  const key = directThreadKey(selection)

  it('uses the conversation boundary, including an inclusive history floor and exact same-ms ordering', () => {
    const rows = [head, reply]
    const orderOf = (message: Message) => makeReadPointer(message, 'chat').order
    expect(unreadThreadKeys(rows, scope, undefined)).toBeUndefined()
    expect(unreadThreadKeys(rows, scope, new Date(+reply.timestamp + 1))).toBeUndefined()
    expect(unreadThreadKeys(rows, scope, reply.timestamp)?.has(key)).toBe(true)
    expect(unreadThreadKeys(rows, scope, orderOf({ ...reply, id: 'earlier' }))?.has(key)).toBe(true)
    expect(unreadThreadKeys(rows, scope, orderOf(reply))).toBeUndefined()
  })

  it('excludes roots, own replies, out-of-scope rows and unauthenticated thread metadata', () => {
    const securityContext = { protocolId: 'openpgp', trust: 'verified' } as const
    const protectedReply = { ...reply, threadIsProtected: true, securityContext }
    const rows = [head, { ...reply, isOutgoing: true }, { ...reply, conversationId: alice },
      { ...reply, from: alice }, { ...reply, securityContext },
    ]
    expect(unreadThreadKeys(rows, scope, reply.timestamp)).toBeUndefined()
    const unread = unreadThreadKeys([...rows, protectedReply], scope, reply.timestamp)
    expect(unread).toEqual(new Set([directThreadKey({ ...selection, protection: 'encrypted' })]))
  })
})

describe('collapsed thread timeline', () => {
  it('retains the real head even when a loaded reply sorts before it', () => {
    const head = row()
    const selection = directThreadHead(head, bob)!
    const first = row({ id: 'first', threadId: selection.threadId })
    const second = row({ id: 'second', threadId: selection.threadId })
    const quoted = row({ id: 'quote', replyTo: { id: head.id } })
    const rows = [first, quoted, head, second]
    const scope = { type: 'chat', jid: bob } as const
    expect(collapseThreadReplies(rows, scope).messages).toEqual([quoted, head])
    expect(lookup(rows, bob, selection)).toEqual([head, first, second])
    const continuation = [quoted, first, second]
    const projection = collapseThreadReplies(continuation, scope)
    expect(projection.messages).toEqual([quoted])
    expect([...projection.openers.values()]).toEqual([selection])
  })

  it('ranks DM protection scopes separately regardless of head availability', () => {
    const head = row()
    const token = directThreadHead(head, bob)!.threadId
    const plain = row({ id: 'plain', threadId: token, timestamp: new Date(200) })
    const encrypted = row({ id: 'encrypted', threadId: token, threadIsProtected: true,
      securityContext: { protocolId: 'openpgp', trust: 'verified' } })
    const other = row({ id: 'different-peer', conversationId: alice, threadId: token, timestamp: new Date(300) })
    const rows = [head, plain, encrypted, other]
    const scope = { type: 'chat', jid: bob } as const
    const projection = collapseThreadReplies(rows, scope)
    const expected = [explicitThreadSelection(plain), explicitThreadSelection(encrypted)]
    expect(projection.messages).toEqual([head, other])
    expect([...projection.openers.values()]).toEqual(expected)
    const ambiguous = [...rows, { ...head, stanzaId: 'second-archive-id' }]
    expect([...collapseThreadReplies(ambiguous, scope).openers.values()]).toEqual(expected)
    const failed = [head, { ...plain, deliveryError: { condition: 'service-unavailable' } } as Message]
    const failedProjection = collapseThreadReplies(failed, scope)
    expect(failedProjection.messages).toBe(failed)
    expect(failedProjection.openers.size).toBe(0)
  })
})

describe('collapsed room projection identities', () => {
  const jid = 'studio@conference.example.org'
  const roomRow = (fields: Partial<RoomMessage> = {}): RoomMessage => ({
    type: 'groupchat', roomJid: jid, from: jid + '/nick', nick: 'nick', id: 'head', stanzaId: 'server-head', originId: undefined, occupantId: undefined,
    body: 'body', timestamp: new Date(100), isOutgoing: false, ...fields,
  })
  const scope = { type: 'groupchat', jid, suppressDelayedHeads: false } as const

  it('ranks at most five threads by their newest eligible reply and reranks on arrival', () => {
    const head = roomRow({ timestamp: new Date(1000) })
    const reply = (id: string, threadId: string, time: number) => roomRow({ id, stanzaId: id, threadId, timestamp: new Date(time) })
    const oldest = reply('e1', 'e', 20)
    const rows = [
      reply('b1', 'b', 60), head, reply('h2', 'server-head', 50), reply('h1', 'server-head', 5),
      oldest, reply('d1', 'd', 30), reply('a1', 'a', 60), reply('c1', 'c', 40),
      { ...reply('whisper', 'e', 500), isPrivate: true },
      { ...reply('other-room', 'e', 700), roomJid: 'other@conference.example.org' },
    ]
    const projection = collapseThreadReplies(rows, scope, { canonicalRows: [...rows, reply('not-displayed', 'e', 2000)] })
    const expected = ['a', 'b', 'server-head', 'c', 'd']
    const keys = (openers: typeof projection.openers, unread?: string[]) =>
      footerThreadOpeners(openers, unread && new Set(unread)).map(([key]) => key)
    expect(keys(projection.openers)).toEqual(expected)
    expect(keys(collapseThreadReplies([...rows].reverse(), scope).openers)).toEqual(expected)
    expect(keys(projection.openers, ['e', 'c'])).toEqual(['c', 'e', 'a', 'b', 'server-head'])
    expect(keys(projection.openers, [...projection.openers.keys()].reverse())).toEqual(expected)
    expect(projection.hiddenTarget(messageRowRef(oldest))).toEqual({
      selection: explicitThreadSelection(oldest), rowId: messageRowId(oldest),
    })

    const updated = collapseThreadReplies([...rows, reply('e2', 'e', 70)], scope)
    expect(keys(updated.openers)).toEqual(['e', 'a', 'b', 'server-head', 'c'])
  })

  it('prefers stable IDs over nick-derived self attribution', () => {
    const token = 'thread'
    const rowOf = (id: string, nick: string, occupantId: string, isOutgoing: boolean) => roomRow({
      id, stanzaId: id, threadId: token, from: `${jid}/${nick}`, nick, occupantId, isOutgoing,
    })
    const index = indexRoomThreads([
      rowOf('self', 'Me', 'self-id', true),
      rowOf('prior-own-nick', 'OldMe', 'self-id', false),
      rowOf('recycled-nick', 'Me', 'other-id', true),
    ], jid, false)
    expect(index.count(token)).toBe(3)
    expect(index.participants(token)).toMatchObject({ count: 2, preview: [
      { key: 'id:self-id', author: { nick: 'Me', occupantId: 'self-id' } },
      { key: 'id:other-id', author: { nick: 'Me', occupantId: 'other-id' } },
    ] })
  })

  it('routes exact occupant-qualified targets, not a reused raw id; preserves whispers', () => {
    const head = roomRow()
    const hidden = roomRow({ id: 'reply', occupantId: 'alice', stanzaId: 'alice-reply', threadId: head.stanzaId })
    const visible = roomRow({ id: 'reply', occupantId: 'bob', stanzaId: 'bob-reply', isPrivate: true, threadId: head.stanzaId })
    const nonThread = roomRow({ id: 'nearby', stanzaId: 'nearby-stanza' })
    const result = collapseThreadReplies([head, visible, nonThread, hidden], scope)
    expect(result.messages).toEqual([head, visible, nonThread])
    expect(result.hiddenTarget({ id: hidden.id }, true)).toBeUndefined()
    expect(result.hiddenTarget(messageRowRef(visible), true)).toBeUndefined()
    expect(result.hiddenTarget(messageRowRef(hidden), true)).toEqual({
      rowId: messageRowId(hidden), selection: { type: 'groupchat', conversationId: jid, threadId: head.stanzaId },
    })
    expect(result.savedAnchor(messageRowId(hidden)!)).toBe(messageRowId(nonThread))
  })

  it('retains hidden-jump and saved-anchor identity across a display-only clone', () => {
    const head = roomRow()
    const reply = roomRow({ id: 'reply', occupantId: 'alice', stanzaId: 'alice-reply', threadId: head.stanzaId })
    const clone = { ...reply, reactions: undefined }
    const canonicalRows = [head, reply]
    const displayed = [head, clone]
    const projection = collapseThreadReplies(displayed, scope, { canonicalRows })
    expect(projection.messages).toEqual([head])
    expect(projection.hiddenTarget(messageRowRef(reply))?.rowId).toBe(messageRowId(reply))
    expect(projection.savedAnchor(messageRowId(reply)!)).toBe(messageRowId(head))
  })

  it('keeps a bounded gap on its original host when its earlier reply is folded', () => {
    const head = roomRow({ timestamp: new Date(50) })
    const reply = roomRow({ id: 'reply', stanzaId: 'reply-stanza', threadId: head.stanzaId, timestamp: new Date(10) })
    const projection = collapseThreadReplies([reply, head], scope, { gaps: [{ start: 10, end: 30 }] })
    expect(projection.messages).toEqual([head])
    expect([...projection.gapHosts]).toEqual([[head, [10]]])
  })

  it('prefers the qualified occupant across archive backfill, but does not guess among ties', () => {
    const head = roomRow()
    const reply = roomRow({ id: 'reply', occupantId: 'alice', stanzaId: undefined, threadId: head.stanzaId })
    const unknown = roomRow({ id: reply.id, stanzaId: undefined })
    const ref = messageRowRef(reply)
    const enriched = { ...reply, stanzaId: 'backfilled' }
    expect(collapseThreadReplies([head, unknown, reply], scope).hiddenTarget(ref)?.rowId).toBe(messageRowId(reply))
    const projection = collapseThreadReplies([head, unknown, enriched], scope)
    expect(projection.hiddenTarget(ref)?.rowId).toBe(messageRowId(enriched))
    expect(projection.hiddenTarget({ id: reply.id })).toBeUndefined()
    const twin = { ...enriched, stanzaId: 'other' }
    expect(collapseThreadReplies([head, unknown, enriched, twin], scope).hiddenTarget(ref)).toBeUndefined()
  })

  it('does not read through a hidden incoming reply but can acknowledge it from a pane witness', () => {
    const head = roomRow()
    const reply = roomRow({ id: 'reply', stanzaId: 'reply-id', threadId: head.stanzaId, timestamp: new Date(200) })
    const other = roomRow({ id: 'tail', stanzaId: 'tail-id', timestamp: new Date(300) })
    const laterReply = roomRow({ ...reply, id: 'later-reply', stanzaId: 'later-reply-id', timestamp: new Date(400) })
    const result = collapseThreadReplies([head, reply, other, laterReply], scope)
    const selection = explicitThreadSelection(reply)!
    const before = { readPointer: makeReadPointer(head, 'room') }
    const after = { readPointer: makeReadPointer(reply, 'room') }
    const visibleIds = [messageRowId(reply)!, messageRowId(laterReply)!]
    expect(result.messages).toEqual([head, other])
    expect(result.canReportSeen(messageRowRef(head), undefined)).toBe(true)
    expect(result.canReportSeen(messageRowRef(reply), before)).toBe(false)
    expect(result.canReportSeen(messageRowRef(other), before)).toBe(false)
    expect(result.canReportSeen(messageRowRef(other), after)).toBe(true)
    expect(result.paneReadTarget(selection, visibleIds, undefined)).toBeUndefined()
    expect(result.paneReadTarget(selection, visibleIds.slice(1), before)).toBeUndefined()
    expect(result.paneReadTarget(selection, visibleIds, before)).toBe(messageRowId(reply))
    expect(result.paneReadTarget(selection, visibleIds, after)).toBeUndefined()
  })

  it('does not count an occupant-less folded reply as read behind a qualified same-ms boundary', () => {
    const head = roomRow()
    const legacy = roomRow({ id: 'shared', stanzaId: undefined, threadId: head.stanzaId })
    const qualified = roomRow({ id: 'shared', stanzaId: 'occupant-stanza', occupantId: 'occupant' })
    const later = roomRow({ id: 'later', stanzaId: 'later-stanza', timestamp: new Date(200) })
    const projection = collapseThreadReplies([head, legacy, qualified, later], scope)
    expect(projection.canReportSeen(messageRowRef(later), { readPointer: makeReadPointer(qualified, 'room') })).toBe(false)
  })

  it('ignores folded history before a pointerless history floor, but counts rows at the floor', () => {
    const main = roomRow({ timestamp: new Date(250) })
    const old = roomRow({ id: 'old', stanzaId: 'old-id', threadId: 'thread-a', timestamp: new Date(150) })
    const fresh = roomRow({ id: 'fresh', stanzaId: 'fresh-id', threadId: 'thread-b', timestamp: new Date(300) })
    const projection = collapseThreadReplies([old, main, fresh], scope)
    const selection = explicitThreadSelection(fresh)!
    const visible = [messageRowId(fresh)!]
    const afterOld = { historyFloor: new Date(275) }
    expect(projection.paneReadTarget(selection, visible, afterOld)).toBe(messageRowId(fresh))
    expect(projection.canReportSeen(messageRowRef(main), afterOld)).toBe(true)
    expect(projection.paneReadTarget(selection, visible, { historyFloor: old.timestamp })).toBeUndefined()
    expect(projection.canReportSeen(messageRowRef(main), { historyFloor: old.timestamp })).toBe(false)
    expect(projection.paneReadTarget(selection, visible, { historyFloor: fresh.timestamp })).toBe(messageRowId(fresh))
    expect(projection.paneReadTarget(selection, visible, {
      ...afterOld, readPointer: makeReadPointer(roomRow(), 'room'),
    })).toBeUndefined()
  })

  it('allows the named floor to refine without blocking on already filtered rows', () => {
    const head = roomRow()
    const suppressed = roomRow({ id: 'filtered', stanzaId: 'filtered-stanza', timestamp: new Date(150) })
    const reply = roomRow({ id: 'reply', stanzaId: 'reply-id', threadId: head.stanzaId, timestamp: new Date(200) })
    const rows = [head, reply]
    const projection = collapseThreadReplies(rows, scope, { canonicalRows: [head, suppressed, reply] })
    const selection = explicitThreadSelection(reply)!
    const visible = [messageRowId(reply)!]
    const exact = makeReadPointer(reply, 'room')
    const floor = { ...exact, order: { role: 'floor' as const, timestamp: +reply.timestamp } }
    expect(projection.paneReadTarget(selection, visible, { readPointer: makeReadPointer(head, 'room') })).toBe(messageRowId(reply))
    expect(projection.paneReadTarget(selection, visible, { readPointer: floor })).toBe(messageRowId(reply))
    expect(projection.paneReadTarget(selection, visible, { readPointer: exact })).toBeUndefined()
  })

  it('refines the named same-ms row before the scan, without overtaking a later unseen sibling', () => {
    const earlier = roomRow({ id: 'a', stanzaId: 'a-id', threadId: 'other' })
    const named = roomRow({ id: 'b', stanzaId: 'b-id', threadId: 'selected' })
    const later = roomRow({ id: 'c', stanzaId: 'c-id', threadId: 'other' })
    const next = roomRow({ id: 'd', stanzaId: 'd-id', threadId: named.threadId, timestamp: new Date(200) })
    const selection = explicitThreadSelection(named)!
    const exact = makeReadPointer(named, 'room')
    const floor = { ...exact, order: { role: 'floor' as const, timestamp: +named.timestamp } }
    const projection = collapseThreadReplies([earlier, named, later, next], scope)
    const visible = [messageRowId(named)!, messageRowId(next)!]
    expect(projection.paneReadTarget(selection, visible, { readPointer: floor })).toBe(messageRowId(named))
    expect(projection.paneReadTarget(selection, visible.slice(1), { readPointer: floor })).toBeUndefined()
    expect(projection.paneReadTarget(selection, visible, { readPointer: exact })).toBeUndefined()
    expect(projection.paneReadTarget(selection, visible, { readPointer: makeReadPointer(later, 'room') })).toBe(messageRowId(next))
  })

  it('does not submit a local room floor for refinement without SDK evidence', () => {
    const named = roomRow({ id: 'named', stanzaId: undefined, threadId: 'selected' })
    const floor = { ...makeReadPointer(named, 'room'), order: { role: 'floor' as const, timestamp: +named.timestamp } }
    const projection = collapseThreadReplies([named], scope)
    expect(projection.paneReadTarget(explicitThreadSelection(named)!, [messageRowId(named)!], { readPointer: floor })).toBeUndefined()
  })

  it('keeps a corrected reply folded under its preserved token, without inferring an edited head', () => {
    const head = roomRow()
    const editedHead = { ...head, isEdited: true }
    const reply = roomRow({ id: 'reply', stanzaId: 'reply-id', threadId: head.stanzaId, isEdited: true, body: 'Edited reply' })
    const projection = collapseThreadReplies([editedHead, reply], scope)
    const selection = explicitThreadSelection(reply)!
    expect(roomThreadHeadId(editedHead, jid, false)).toBeUndefined()
    expect(projection.messages).toEqual([editedHead])
    expect([...projection.openers.values()]).toEqual([selection])
    expect(loadedThreadMessages([editedHead, reply], selection)).toEqual([reply])
  })

  it('folds explicit poll replies into the pane', () => {
    const head = roomRow()
    const threadId = head.stanzaId!
    const reply = roomRow({ id: 'ordinary-reply', stanzaId: 'reply-stanza', threadId })
    const poll = roomRow({ id: 'poll', stanzaId: 'poll-stanza', threadId, poll: {
      title: 'Pick a time', options: [{ emoji: '1️⃣', label: 'Now' }, { emoji: '2️⃣', label: 'Later' }],
      settings: { allowMultiple: false, hideResultsBeforeVote: false },
    } })
    const rows = [head, reply, poll]
    expect(collapseThreadReplies(rows, scope).messages).toEqual([head])
    expect(loadedThreadMessages(rows, { type: 'groupchat', conversationId: jid, threadId }, head)).toEqual(rows)
  })

  it('folds ambiguous replies without aliases or exposing a withheld delayed head', () => {
    const head = roomRow({ isDelayed: true })
    const reply = roomRow({ id: 'reply', stanzaId: undefined, threadId: head.stanzaId })
    const ambiguous = [head, reply, { ...reply, timestamp: new Date(200) }]
    const ambiguousProjection = collapseThreadReplies(ambiguous, scope)
    expect(ambiguousProjection.messages).toEqual([head])
    expect(ambiguousProjection.hiddenTarget(messageRowRef(reply))).toBeUndefined()
    const delayed = [head, reply]
    const privateProjection = collapseThreadReplies(delayed, { ...scope, suppressDelayedHeads: true })
    expect(privateProjection.messages).toEqual([head])
    expect([...privateProjection.openers.values()]).toEqual([explicitThreadSelection(reply)])
  })
})

describe('room XMPP head lookup', () => {
  it('withholds inferred delayed heads in private rooms while keeping live heads and explicit threads', () => {
    const jid = 'studio@conference.example.org'
    const live: RoomMessage = { type: 'groupchat', id: 'live', stanzaId: 'live-room-id', originId: undefined,
      occupantId: undefined, roomJid: jid, from: `${jid}/Alice`, nick: 'Alice', body: 'Room note',
      timestamp: new Date(100), isOutgoing: false }
    const delayed = { ...live, id: 'delayed', stanzaId: 'delayed-room-id', isDelayed: true }
    const reply = { ...delayed, id: 'reply', stanzaId: 'reply-room-id', threadId: delayed.stanzaId }
    const rows = [delayed, live, reply]
    const privateIndex = indexRoomThreads(rows, jid, true)

    expect(roomThreadHeadId(delayed, jid, true)).toBeUndefined()
    expect(roomThreadHeadId(live, jid, true)).toBe(live.stanzaId)
    expect([...privateIndex.heads.values()]).toEqual([live])
    const selection = explicitThreadSelection(reply)!
    expect(privateIndex.tokens.has(selection.threadId)).toBe(true)
    expect(loadedThreadMessages(rows, selection, privateIndex.heads.get(selection.threadId))).toEqual([reply])
    expect(indexRoomThreads(rows, jid, false).heads.get(selection.threadId)).toBe(delayed)
  })
})
