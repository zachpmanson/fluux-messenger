import { describe, expect, it } from 'vitest'
import type { Message, RoomMessage } from '@fluux/sdk'
import { directThreadHead, directThreadKey, explicitThreadSelection, indexDirectThreads, indexRoomThreads, loadedThreadMessages, roomThreadHeadId } from './xmppThread'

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
