import { describe, expect, it } from 'vitest'
import { makeReadPointer, messageRowRef, type Message, type RoomMessage } from '@fluux/sdk'
import { messageRowId } from './messageRowIdentity'
import { collapseThreadReplies, directThreadHead, directThreadKey, explicitThreadSelection, indexDirectThreads, indexRoomThreads, loadedThreadMessages, roomThreadHeadId } from './xmppThread'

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
})

const alreadyRead = { readPointer: makeReadPointer(row({ timestamp: new Date(1000) }), 'chat') }

describe('collapsed thread timeline', () => {
  it('retains the real head even when a loaded reply sorts before it', () => {
    const head = row()
    const selection = directThreadHead(head, bob)!
    const first = row({ id: 'first', threadId: selection.threadId })
    const second = row({ id: 'second', threadId: selection.threadId })
    const quoted = row({ id: 'quote', replyTo: { id: head.id } })
    const rows = [first, quoted, head, second]
    const scope = { type: 'chat', jid: bob } as const
    expect(collapseThreadReplies(rows, scope, alreadyRead).messages).toEqual([quoted, head])
    expect(lookup(rows, bob, selection)).toEqual([head, first, second])
    const continuation = [quoted, first, second]
    expect(collapseThreadReplies(continuation, scope, alreadyRead).messages).toBe(continuation)
  })

  it('keeps protection scopes separate and fails open for missing or colliding heads', () => {
    const head = row()
    const token = directThreadHead(head, bob)!.threadId
    const plain = row({ id: 'plain', threadId: token })
    const encrypted = row({ id: 'encrypted', threadId: token, threadIsProtected: true,
      securityContext: { protocolId: 'openpgp', trust: 'verified' } })
    const other = row({ id: 'different-peer', conversationId: alice, threadId: token })
    const rows = [head, plain, encrypted, other]
    const scope = { type: 'chat', jid: bob } as const
    expect(collapseThreadReplies(rows, scope, alreadyRead).messages).toEqual([head, encrypted, other])
    const ambiguous = [...rows, { ...head, stanzaId: 'second-archive-id' }]
    expect(collapseThreadReplies(ambiguous, scope, alreadyRead).messages).toBe(ambiguous)
    const failed = [head, { ...plain, deliveryError: { condition: 'service-unavailable' } } as Message]
    expect(collapseThreadReplies(failed, scope, alreadyRead).messages).toBe(failed)
  })
})

describe('collapsed room projection identities', () => {
  const jid = 'studio@conference.example.org'
  const roomRow = (fields: Partial<RoomMessage> = {}): RoomMessage => ({
    type: 'groupchat', roomJid: jid, from: jid + '/nick', nick: 'nick', id: 'head', stanzaId: 'server-head', originId: undefined, occupantId: undefined,
    body: 'body', timestamp: new Date(100), isOutgoing: false, ...fields,
  })
  const scope = { type: 'groupchat', jid, suppressDelayedHeads: false } as const

  it('routes exact occupant-qualified targets, not a reused raw id; preserves whispers', () => {
    const head = roomRow()
    const hidden = roomRow({ id: 'reply', occupantId: 'alice', stanzaId: 'alice-reply', threadId: head.stanzaId })
    const visible = roomRow({ id: 'reply', occupantId: 'bob', stanzaId: 'bob-reply', isPrivate: true, threadId: head.stanzaId })
    const nonThread = roomRow({ id: 'nearby', stanzaId: 'nearby-stanza' })
    const result = collapseThreadReplies([head, visible, nonThread, hidden], scope, alreadyRead)
    expect(result.messages).toEqual([head, visible, nonThread])
    expect(result.hiddenTarget({ id: hidden.id }, true)).toBeUndefined()
    expect(result.hiddenTarget(messageRowRef(visible), true)).toBeUndefined()
    expect(result.hiddenTarget(messageRowRef(hidden), true)).toEqual({
      rowId: messageRowId(hidden), selection: { type: 'groupchat', conversationId: jid, threadId: head.stanzaId },
    })
    expect(result.savedAnchor(messageRowId(hidden)!)).toBe(messageRowId(nonThread))
  })

  it('retains exact divider, hidden-jump and saved-anchor identity across a display-only clone', () => {
    const head = roomRow()
    const reply = roomRow({ id: 'reply', occupantId: 'alice', stanzaId: 'alice-reply', threadId: head.stanzaId })
    const clone = { ...reply, reactions: undefined }
    const canonicalRows = [head, reply]
    const displayed = [head, clone]
    const options = { ...alreadyRead, canonicalRows }
    expect(collapseThreadReplies(displayed, scope, { ...options, firstNewRow: messageRowRef(reply) }).messages).toBe(displayed)
    const projection = collapseThreadReplies(displayed, scope, options)
    expect(projection.messages).toEqual([head])
    expect(projection.hiddenTarget(messageRowRef(reply))?.rowId).toBe(messageRowId(reply))
    expect(projection.savedAnchor(messageRowId(reply)!)).toBe(messageRowId(head))
  })

  it('keeps a bounded gap on its original host when its earlier reply is folded', () => {
    const head = roomRow({ timestamp: new Date(50) })
    const reply = roomRow({ id: 'reply', stanzaId: 'reply-stanza', threadId: head.stanzaId, timestamp: new Date(10) })
    const projection = collapseThreadReplies([reply, head], scope, { ...alreadyRead, gaps: [{ start: 10, end: 30 }] })
    expect(projection.messages).toEqual([head])
    expect([...projection.gapHosts]).toEqual([[head, 10]])
  })

  it('prefers the qualified occupant across archive backfill, but does not guess among ties', () => {
    const head = roomRow()
    const reply = roomRow({ id: 'reply', occupantId: 'alice', stanzaId: undefined, threadId: head.stanzaId })
    const unknown = roomRow({ id: reply.id, stanzaId: undefined })
    const ref = messageRowRef(reply)
    const enriched = { ...reply, stanzaId: 'backfilled' }
    expect(collapseThreadReplies([head, unknown, reply], scope, alreadyRead).hiddenTarget(ref)?.rowId).toBe(messageRowId(reply))
    const projection = collapseThreadReplies([head, unknown, enriched], scope, alreadyRead)
    expect(projection.hiddenTarget(ref)?.rowId).toBe(messageRowId(enriched))
    expect(projection.hiddenTarget({ id: reply.id })).toBeUndefined()
    const twin = { ...enriched, stanzaId: 'other' }
    expect(collapseThreadReplies([head, unknown, enriched, twin], scope, alreadyRead).hiddenTarget(ref)).toBeUndefined()
  })

  it('keeps unresolved and same-millisecond replies visible without proven read order', () => {
    const head = roomRow()
    const reply = roomRow({ id: 'reply', occupantId: 'alice', stanzaId: 'reply-id', threadId: head.stanzaId })
    const other = roomRow({ id: 'tail', stanzaId: 'tail-id' })
    const rows = [head, reply, other]
    expect(collapseThreadReplies(rows, scope, {}).messages).toBe(rows)
    const readPointer = makeReadPointer(other, 'room')
    expect(collapseThreadReplies(rows, scope, { readPointer }).messages).toBe(rows)
    expect(collapseThreadReplies(rows, scope, {
      readPointer: { ...makeReadPointer(reply, 'room'), order: { role: 'floor', timestamp: reply.timestamp.getTime() } },
    }).messages).toBe(rows)
  })

  it('keeps interactive polls in the normal timeline without removing them from the pane', () => {
    const head = roomRow()
    const threadId = head.stanzaId!
    const reply = roomRow({ id: 'ordinary-reply', stanzaId: 'reply-stanza', threadId })
    const poll = roomRow({ id: 'poll', stanzaId: 'poll-stanza', threadId, poll: {
      title: 'Pick a time', options: [{ emoji: '1️⃣', label: 'Now' }, { emoji: '2️⃣', label: 'Later' }],
      settings: { allowMultiple: false, hideResultsBeforeVote: false },
    } })
    const rows = [head, reply, poll]
    expect(collapseThreadReplies(rows, scope, alreadyRead).messages).toEqual([head, poll])
    expect(loadedThreadMessages(rows, { type: 'groupchat', conversationId: jid, threadId }, head)).toEqual(rows)
  })

  it('does not hide a repeated unaddressable handle or replies to a withheld delayed head', () => {
    const head = roomRow({ isDelayed: true })
    const reply = roomRow({ id: 'reply', stanzaId: undefined, threadId: head.stanzaId })
    const ambiguous = [head, reply, { ...reply, timestamp: new Date(200) }]
    expect(collapseThreadReplies(ambiguous, scope, alreadyRead).messages).toBe(ambiguous)
    const delayed = [head, reply]
    expect(collapseThreadReplies(delayed, { ...scope, suppressDelayedHeads: true }, alreadyRead).messages).toBe(delayed)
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
