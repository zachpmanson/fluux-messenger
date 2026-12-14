import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'ltx'
import { xml, type Client } from '@xmpp/client'
import { MUC } from './MUC'
import { canSendRoomThread, getRoomThreadSendBlockReason, RoomThreadSendUnconfirmedError, type RoomThreadSendBlockReason } from '../roomThreadPolicy'
import { Chat } from './Chat'
import { DirectThreadWriteUncertainError } from '../errors'
import type { E2EEManager } from '../e2ee/E2EEManager'
import { MAM } from './MAM'
import type { ModuleDependencies } from './BaseModule'
import { createMockPresenceReader, createMockRoom, createMockStores } from '../test-utils'
import { NS_CORRECTION, NS_DISCO_INFO, NS_EME, NS_FALLBACK, NS_FORWARD, NS_HATS, NS_MAM, NS_MENTION_ALL, NS_MUC, NS_MUC_USER, NS_OCCUPANT_ID, NS_REFERENCE, NS_REPLY } from '../namespaces'
import type { Message, QuotedMessage, Room, RoomMessage } from '../types'

const roomJid = 'team@conference.example.org'

function roomQuote(id: string, stanzaId: string, body: string): Extract<QuotedMessage, { type: 'groupchat' }> {
  return {
    type: 'groupchat', roomJid, id, stanzaId, originId: undefined, occupantId: undefined,
    from: `${roomJid}/Bob`, nick: 'Bob', body, timestamp: new Date(), isOutgoing: false, isPrivate: false,
  }
}

function directQuote(peer: string, id: string, body: string): Message {
  return { type: 'chat', conversationId: peer, from: peer, id, stanzaId: undefined, originId: undefined, body, timestamp: new Date(), isOutgoing: false }
}

function harness(fields: Partial<Room> = {}) {
  const stores = createMockStores()
  const room: Room = { ...createMockRoom(roomJid, { joined: true, nickname: 'Alice' }),
    selfOccupant: { nick: 'Alice', role: 'participant' as const, affiliation: 'member' as const, occupantId: 'self-session' }, ...fields }
  stores.room.getRoom = vi.fn(jid => jid === roomJid ? room : undefined)
  const transport = {} as Client
  const deps: ModuleDependencies = {
    stores, presence: createMockPresenceReader(),
    getCurrentJid: () => 'alice@example.org/web', getXmpp: () => transport, hasRoomThreadTransport: () => true,
    sendStanza: vi.fn(async (_stanza, beforeWrite) => beforeWrite?.()), sendIQ: vi.fn(), emit: vi.fn(),
    emitSDK: vi.fn((event, payload) => {
      if (event === 'room:updated') Object.assign(room, (payload as { updates: Partial<Room> }).updates)
      if (event === 'room:self-occupant') room.selfOccupant = (payload as { occupant: Room['selfOccupant'] }).occupant
      if (event === 'room:joined') {
        room.joined = (payload as { joined: boolean }).joined
        room.isJoining = false
      }
    }),
  }
  const mam = new MAM(deps)
  const muc = new MUC(deps, mam)
  return { chat: new Chat(deps, mam), mam, muc, room, deps, send: vi.mocked(deps.sendStanza), emit: vi.mocked(deps.emitSDK) }
}

const token = ' Head&Room <ID> '
const selfPresence = (type?: 'unavailable') => xml('presence', { from: roomJid + '/Alice', ...(type && { type }) }, xml('x', { xmlns: NS_MUC_USER },
  xml('item', { role: 'participant', affiliation: 'member' }), xml('status', { code: '110' })),
  xml('occupant-id', { xmlns: NS_OCCUPANT_ID, id: 'self-session' }))
const discovery = (...features: string[]) => xml('iq', { type: 'result', from: roomJid },
  xml('query', { xmlns: NS_DISCO_INFO }, xml('identity', { category: 'conference', type: 'text' }),
    ...[NS_MUC, ...features].map(feature => xml('feature', { var: feature }))))
const partialDiscovery = (...features: string[]) => xml('iq', { type: 'result', from: roomJid },
  xml('query', { xmlns: NS_DISCO_INFO }, ...features.map(feature => xml('feature', { var: feature }))))
const flushDiscovery = async () => { await Promise.resolve(); await Promise.resolve() }

describe('groupchat threads', () => {
  afterEach(() => { vi.useRealTimers() })

  it('does not adopt a room thread token from a correction, including its missing-target fallback', () => {
    const h = harness()
    h.chat.handle(xml('message', { type: 'groupchat', from: `${roomJid}/Bob`, id: 'edit' },
      xml('replace', { xmlns: NS_CORRECTION, id: 'original' }), xml('body', {}, 'Edited text'), xml('thread', {}, token)))
    const update = h.emit.mock.calls.find(([event]) => event === 'room:message-updated')?.[1] as
      { updates: Partial<RoomMessage>; onCorrectionMissing: () => void }
    expect(update.updates).toMatchObject({ body: 'Edited text', isEdited: true })
    expect(update.updates).not.toHaveProperty('threadId')
    update.onCorrectionMissing()
    const fallback = h.emit.mock.calls.find(([event]) => event === 'room:message')?.[1] as { message: RoomMessage }
    expect(fallback.message).toMatchObject({ id: 'original', body: 'Edited text', isEdited: true })
    expect(fallback.message).not.toHaveProperty('threadId')
  })

  it('uses the selected room stanza ID verbatim for both adding and clearing a reaction', async () => {
    const h = harness()
    const row: RoomMessage = {
      id: 'client-id', stanzaId: 'room-id', originId: undefined, occupantId: undefined,
      roomJid, type: 'groupchat', from: `${roomJid}/Bob`, nick: 'Bob',
      body: 'A thread reply', threadId: token, isOutgoing: false, timestamp: new Date(),
    }
    const readCurrent = vi.fn((): RoomMessage | undefined => row)
    for (const emojis of [['👍'], []]) {
      await h.chat.sendReaction(roomJid, 'room-id', emojis, { readCurrent })
      const stanza = parse(h.send.mock.lastCall![0].toString())
      expect(stanza.attrs).toMatchObject({ to: roomJid, type: 'groupchat' })
      expect(stanza.getChild('reactions', 'urn:xmpp:reactions:0')?.attrs.id).toBe('room-id')
      expect(stanza.getChild('reactions')?.getChildren('reaction').map(node => node.getText())).toEqual(emojis)
      expect(stanza.getChild('thread')).toBeUndefined()
      expect(stanza.getChild('body')).toBeUndefined()
    }
    expect(h.deps.stores?.room.getMessage).not.toHaveBeenCalled()
    const before = h.send.mock.calls.length
    readCurrent.mockReturnValue(undefined)
    await expect(h.chat.sendReaction(roomJid, 'room-id', ['👍'], { readCurrent })).rejects.toThrow('Room reaction target')
    expect(h.send).toHaveBeenCalledTimes(before)
  })
  it('uses the wire archive ID for optimistic public reactions in an archived room', async () => {
    const h = harness({ supportsMAM: true })
    vi.mocked(h.deps.stores!.room.getMessage).mockReturnValue(roomQuote('client-id', 'archive-id', 'Source'))
    await h.chat.sendReaction(roomJid, 'client-id', ['👍'])
    expect(h.send.mock.lastCall?.[0].getChild('reactions')?.attrs.id).toBe('archive-id')
    expect(h.emit).toHaveBeenCalledWith('room:reactions', expect.objectContaining({ messageId: 'archive-id' }))
  })

  it.each([
    { access: 'public (disco fails)', preJoin: null, isPrivate: false },
    { access: 'hidden (partial disco)', preJoin: partialDiscovery('muc_hidden', 'muc_open'), isPrivate: true },
    { access: 'members-only (partial disco)', preJoin: partialDiscovery('muc_membersonly', 'muc_passwordprotected'), isPrivate: true },
  ])('sends the exact token and awaits the echo in a $access room', async ({ preJoin, isPrivate }) => {
    const h = harness({ joined: false, isBookmarked: true, selfOccupant: undefined })
    const iq = vi.mocked(h.deps.sendIQ).mockRejectedValue(new Error('no disco result'))
    if (preJoin) iq.mockResolvedValueOnce(preJoin)
    await h.muc.joinRoom(roomJid, 'Alice')
    expect(getRoomThreadSendBlockReason(h.room, undefined)).toBe('joining')
    h.muc.handle(selfPresence())
    await flushDiscovery()
    expect(h.room).toMatchObject({ joined: true, isPrivate, selfOccupant: { role: 'participant' } })
    // Only failed pre-join disco needs ordinary capability recovery in these fixtures.
    const expectedDiscoCount = preJoin ? 1 : 2
    expect(iq).toHaveBeenCalledTimes(expectedDiscoCount)
    for (const [stanza] of iq.mock.calls) expect(stanza.attrs).toMatchObject({ type: 'get', to: roomJid })
    h.send.mockClear()
    const accepted = vi.fn()
    const pending = h.chat.sendMessage(roomJid, 'New text', { threadId: token }).then(accepted)
    await Promise.resolve()
    expect(accepted).not.toHaveBeenCalled()
    expect(h.send).toHaveBeenCalledTimes(1)
    const sent = h.send.mock.calls[0][0]
    const stanza = parse(sent.toString())
    const id = sent.attrs.id
    expect(stanza.attrs).toMatchObject({ to: roomJid, type: 'groupchat', id })
    expect(stanza.getChildText('thread')).toBe(token)
    expect(stanza.getChild('thread')?.attrs).toEqual({})
    expect(stanza.getChildText('body')).toBe('New text')
    for (const child of ['reply', 'fallback', 'replace']) expect(stanza.getChild(child)).toBeUndefined()

    const echo = (nick: string, wireId: string, occupantId?: string) => xml('message',
      { from: roomJid + '/' + nick, to: 'alice@example.org/web', id: wireId, type: 'groupchat' },
      ...sent.children, ...(occupantId ? [xml('occupant-id', { xmlns: NS_OCCUPANT_ID, id: occupantId })] : []))
    h.chat.handle(echo('Bob', id))
    h.chat.handle(echo('Alice', id, 'other-session'))
    await Promise.resolve()
    expect(accepted).not.toHaveBeenCalled()
    h.chat.handle(echo('Alice', 'rewritten-id', 'self-session'))
    await pending
    expect(accepted).toHaveBeenCalledExactlyOnceWith(id)
    expect(iq).toHaveBeenCalledTimes(expectedDiscoCount) // sending did not issue a discovery IQ
    h.muc.cleanup()
    expect(h.emit).toHaveBeenCalledWith('room:message', expect.objectContaining({
      roomJid, message: expect.objectContaining({ id: 'rewritten-id', originId: id, threadId: token, body: 'New text', isOutgoing: true }),
    }))
  })

  it('rejects only a correlated bare-room error and does not wait for the write to resolve', async () => {
    const h = harness()
    h.send.mockImplementation((_stanza, beforeWrite) => { beforeWrite?.(); return new Promise(() => {}) })
    const pending = h.chat.sendMessage(roomJid, 'Keep the draft', { threadId: token })
    const rejected = expect(pending).rejects.toThrow('Room rejected the thread message')
    const id = h.send.mock.calls[0][0].attrs.id
    const error = (from: string, errorId: string) => xml('message', { from, id: errorId, type: 'error' },
      xml('error', { type: 'auth' }, xml('forbidden', { xmlns: 'urn:ietf:params:xml:ns:xmpp-stanzas' })))
    const settled = vi.fn()
    void pending.catch(settled)
    h.chat.handle(error(roomJid + '/Bob', id))
    h.chat.handle(error(roomJid, 'different-id'))
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()
    h.chat.handle(error(roomJid, id))
    await rejected
  })

  it.each(['timeout', 'disconnect'])('reports uncertain acceptance on %s without resending', async (reason) => {
    vi.useFakeTimers()
    const h = harness()
    const pending = expect(h.chat.sendMessage(roomJid, 'Keep the draft', { threadId: token })).rejects.toBeInstanceOf(RoomThreadSendUnconfirmedError)
    if (reason === 'disconnect') h.chat.interruptRoomThreadSends()
    else await vi.advanceTimersByTimeAsync(20_000)
    await pending
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it('cancels a not-yet-written thread when the room is left during preflight', async () => {
    const h = harness()
    const wire = vi.fn()
    h.send.mockImplementation(async (stanza, beforeWrite) => {
      await Promise.resolve()
      beforeWrite?.()
      wire(stanza)
    })
    const rejected = expect(h.chat.sendMessage(roomJid, 'Keep the draft', { threadId: token })).rejects.toThrow('joined MUC')
    h.room.joined = false
    h.chat.interruptRoomThreadSends(roomJid)
    // Rejoining before preflight finishes must not let the prior send through.
    h.room.joined = true
    await rejected
    expect(wire).not.toHaveBeenCalled()
  })

  it('rechecks policy at the write boundary after asynchronous transport preflight', async () => {
    const h = harness()
    const wire = vi.fn()
    h.send.mockImplementation(async (stanza, beforeWrite) => {
      await Promise.resolve()
      beforeWrite?.()
      wire(stanza)
    })
    const pending = h.chat.sendMessage(roomJid, 'No leak', { threadId: token })
    h.chat.handle(xml('message', { type: 'groupchat', from: roomJid + '/Bob' },
      xml('encryption', { xmlns: NS_EME, namespace: 'urn:xmpp:omemo:2' })))
    expect(h.room.hasEncryptedRoomTraffic).toBe(true)
    expect(h.emit).not.toHaveBeenCalledWith('room:message', expect.anything())
    await expect(pending).rejects.toThrow('joined MUC')
    expect(wire).not.toHaveBeenCalled()
    await h.chat.sendMessage(roomJid, 'Ordinary still works')
    expect(wire).toHaveBeenCalledTimes(1)
  })

  it.each(['strict', 'MUC pin'])('blocks only room thread sends under %s, including at the write boundary', async requirement => {
    const h = harness({ isPrivate: true })
    let required = false
    const getPinnedStrategy = vi.fn(() => required && requirement === 'MUC pin' ? 'not-registered' : null)
    const manager = { getSendPolicy: () => required && requirement === 'strict' ? 'strict' : 'opportunistic', getPinnedStrategy }
    h.deps.getE2EEManager = () => manager as unknown as E2EEManager
    const wire = vi.fn()
    h.send.mockImplementation(async (stanza, beforeWrite) => {
      await Promise.resolve()
      required = true
      beforeWrite?.()
      wire(stanza)
    })
    const sendThread = () => h.chat.sendMessage(roomJid, 'Do not send', { threadId: token })
    expect(getRoomThreadSendBlockReason(h.room, h.deps.getE2EEManager())).toBeNull()
    await expect(sendThread()).rejects.toThrow('joined MUC')
    expect(wire).not.toHaveBeenCalled()
    expect(getRoomThreadSendBlockReason(h.room, h.deps.getE2EEManager())).toBe(
      requirement === 'strict' ? 'strictEncryption' : 'roomEncryptionPinned',
    )
    h.send.mockClear()
    await expect(sendThread()).rejects.toThrow('joined MUC')
    expect(h.send).not.toHaveBeenCalled()
    if (requirement === 'MUC pin') expect(getPinnedStrategy).toHaveBeenCalledWith({ kind: 'muc', room: roomJid, participants: [] })
    await h.chat.sendMessage(roomJid, 'Ordinary still works')
    expect(wire).toHaveBeenCalledTimes(1)
    expect(wire.mock.calls[0][0].getChild('thread')).toBeUndefined()
  })

  it.each(['chat', 'groupchat'])('admits only groupchat room archive encryption evidence (%s)', async type => {
    const h = harness({ isPrivate: true })
    let receive!: (stanza: ReturnType<typeof xml>) => void
    let complete!: (stanza: ReturnType<typeof xml>) => void
    let queryId!: string
    h.deps.registerMAMCollector = (id, onStanza) => { queryId = id; receive = onStanza; return () => {} }
    vi.mocked(h.deps.sendIQ).mockImplementation(() => new Promise(resolve => { complete = resolve }))
    const query = h.mam.searchRoomArchive({ roomJid, query: 'history' })
    const item = (from: string, messageType: string) => xml('message', { from }, xml('result', { xmlns: NS_MAM, queryid: queryId, id: `archive-${messageType}` },
      xml('forwarded', { xmlns: NS_FORWARD }, xml('message', { type: messageType, from: roomJid + '/Bob' },
        xml('encryption', { xmlns: NS_EME, namespace: 'urn:xmpp:omemo:2' }),
        xml('encrypted', { xmlns: 'urn:xmpp:omemo:2' })))))
    receive(item('not-the-room@example.org', 'groupchat'))
    expect(h.room.hasEncryptedRoomTraffic).toBeUndefined()
    receive(item(roomJid, type))
    const groupchat = type === 'groupchat'
    expect(h.room.hasEncryptedRoomTraffic).toBe(groupchat ? true : undefined)
    if (groupchat) {
      await expect(h.chat.sendMessage(roomJid, 'New thread reply', { threadId: token })).rejects.toThrow('joined MUC')
      expect(h.send).not.toHaveBeenCalled()
    }
    complete(xml('iq', { type: 'result', from: roomJid }, xml('fin', { xmlns: NS_MAM, complete: 'true' })))
    expect((await query).messages).toHaveLength(groupchat ? 1 : 0)
    expect(h.room.hasEncryptedRoomTraffic).toBe(groupchat ? true : undefined)
  })

  it('does not re-query ordinary capabilities when pre-join discovery already established support', async () => {
    const h = harness({ joined: false, isBookmarked: true })
    const iq = vi.mocked(h.deps.sendIQ).mockResolvedValue(discovery('muc_public', 'muc_nonanonymous'))
    await h.muc.joinRoom(roomJid, 'Alice')
    h.muc.handle(selfPresence())
    expect(h.room.supportsReactions).toBe(true)
    expect(iq).toHaveBeenCalledTimes(1)
    await h.muc.submitRoomConfig(roomJid, {})
    expect(iq).toHaveBeenCalledTimes(2) // pre-join disco and the config set, nothing else
    expect(iq.mock.calls[1][0].attrs.type).toBe('set')
    expect(getRoomThreadSendBlockReason(h.room, undefined)).toBeNull()
    h.muc.cleanup()
  })

  it.each(['same membership', 'self leave and rejoin', 'connection replacement'])('keeps ordinary post-join capability recovery scoped to the %s', async boundary => {
    const h = harness({ joined: false, isBookmarked: true })
    const iq = vi.mocked(h.deps.sendIQ)
    iq.mockResolvedValueOnce(partialDiscovery('muc_open', 'muc_semianonymous'))
    await h.muc.joinRoom(roomJid, 'Alice')
    expect(h.room.supportsReactions).toBe(false)
    let answer!: (value: ReturnType<typeof xml>) => void
    iq.mockImplementationOnce(() => new Promise(resolve => { answer = resolve })).mockResolvedValue(partialDiscovery('muc_open', 'muc_semianonymous'))
    h.muc.handle(selfPresence())
    if (boundary === 'self leave and rejoin') {
      h.muc.handle(selfPresence('unavailable'))
      await h.muc.joinRoom(roomJid, 'Alice')
      h.muc.handle(selfPresence())
    } else if (boundary === 'connection replacement') h.deps.getCurrentJid = () => 'alice@example.org/new-resource'
    answer(discovery('muc_hidden', 'muc_nonanonymous', NS_MAM, NS_HATS))
    await flushDiscovery()
    const unchangedMembership = boundary === 'same membership'
    expect(h.room).toMatchObject({ supportsMAM: unchangedMembership, supportsReactions: unchangedMembership,
      supportsHats: unchangedMembership, isNonAnonymous: unchangedMembership, isPrivate: unchangedMembership })
    h.muc.cleanup()
  })

  it('sends a thread reply to a known IRC gateway without enabling reactions', async () => {
    const h = harness({ joined: false, isBookmarked: true })
    const gateway = xml('iq', { type: 'result', from: roomJid }, xml('query', { xmlns: NS_DISCO_INFO },
      xml('identity', { category: 'conference', type: 'irc' }), xml('feature', { var: 'muc_nonanonymous' })))
    const iq = vi.mocked(h.deps.sendIQ).mockResolvedValue(gateway)
    await h.muc.joinRoom(roomJid, 'Alice')
    h.muc.handle(selfPresence())
    await flushDiscovery()
    expect(h.room).toMatchObject({ isIrcGateway: true, supportsReactions: false })
    h.send.mockClear()
    const pending = h.chat.sendMessage(roomJid, 'Thread reply', { threadId: token })
    const [sent] = h.send.mock.calls[0]
    expect(sent.attrs).toMatchObject({ to: roomJid, type: 'groupchat' })
    expect(sent.getChildText('thread')).toBe(token)
    h.chat.handle(xml('message', { from: roomJid + '/Alice', type: 'groupchat', id: sent.attrs.id }, ...sent.children))
    await expect(pending).resolves.toBe(sent.attrs.id)
    expect(iq).toHaveBeenCalledTimes(2) // ordinary pre-join and capability recovery only
    h.muc.cleanup()
  })

  it('serializes mention references and the room-wide marker in a plain thread reply', async () => {
    const h = harness()
    const pending = h.chat.sendMessage(roomJid, '🙂 @Bob @all', { threadId: token, references: [
      { type: 'mention', begin: 3, end: 7, uri: `xmpp:${roomJid}/Bob` },
      { type: 'mention', begin: 8, end: 12, uri: `xmpp:${roomJid}` },
    ] })
    const sent = h.send.mock.calls[0][0]
    const stanza = parse(sent.toString())
    expect(stanza.getChildText('thread')).toBe(token)
    expect(stanza.getChild('reply', NS_REPLY)).toBeUndefined()
    expect(stanza.getChild('mention-all', NS_MENTION_ALL)).toBeDefined()
    expect(stanza.getChildren('reference').filter(child => child.attrs.xmlns === NS_REFERENCE).map(child => child.attrs)).toEqual([
      { xmlns: NS_REFERENCE, begin: '2', end: '6', type: 'mention', uri: `xmpp:${roomJid}/Bob` },
      { xmlns: NS_REFERENCE, begin: '7', end: '11', type: 'mention', uri: `xmpp:${roomJid}` },
    ])
    h.chat.handle(xml('message', { from: `${roomJid}/Alice`, type: 'groupchat', id: sent.attrs.id }, ...sent.children))
    await expect(pending).resolves.toBe(sent.attrs.id)
  })

  it('sends a quoted mention with the exact thread token and room-assigned reply ID, awaiting the matching self-echo', async () => {
    const h = harness()
    const accepted = vi.fn()
    const to = `${roomJid}/Bob`
    const validateRoomThreadQuoteBeforeWrite = vi.fn(() => true)
    const body = '🙂 @Bob'
    const prefix = '> Bob wrote:\n> Quoted 🙂 text\n'
    const pending = h.chat.sendMessage(roomJid, body, {
      threadId: token, replyTo: { message: roomQuote('sender-id', 'Room & Reply ID', 'Quoted 🙂 text') },
      references: [{ type: 'mention', begin: 3, end: 7, uri: `xmpp:${roomJid}/Bob` }],
      validateRoomThreadQuoteBeforeWrite,
    }).then(accepted)
    await Promise.resolve()
    expect(validateRoomThreadQuoteBeforeWrite).toHaveBeenCalledTimes(1)
    const sent = h.send.mock.calls[0][0]
    const stanza = parse(sent.toString())
    expect(stanza.attrs).toMatchObject({ to: roomJid, type: 'groupchat' })
    expect(stanza.getChildText('thread')).toBe(token)
    expect(stanza.getChild('reply', NS_REPLY)?.attrs).toEqual({ xmlns: NS_REPLY, id: 'Room & Reply ID', to })
    const fallback = stanza.getChild('fallback', NS_FALLBACK)
    const prefixLength = [...prefix].length
    expect(fallback?.attrs.for).toBe(NS_REPLY)
    expect(fallback?.getChild('body')?.attrs).toEqual({ start: '0', end: String(prefixLength) })
    expect(stanza.getChildText('body')).toBe(prefix + body)
    expect(stanza.getChild('reference', NS_REFERENCE)?.attrs).toEqual({
      xmlns: NS_REFERENCE, begin: String(prefixLength + 2), end: String(prefixLength + 6), type: 'mention', uri: `xmpp:${roomJid}/Bob`,
    })
    expect(accepted).not.toHaveBeenCalled()
    const echo = (threadId: string, room = roomJid) => xml('message', { from: `${room}/Alice`, type: 'groupchat', id: sent.attrs.id },
      ...sent.children.filter(child => typeof child !== 'string' && child.name !== 'thread'), xml('thread', {}, threadId))
    h.chat.handle(echo(token.trim()))
    h.chat.handle(echo(token, 'other@conference.example.org'))
    await Promise.resolve()
    expect(accepted).not.toHaveBeenCalled()
    h.chat.handle(echo(token))
    await pending
    expect(accepted).toHaveBeenCalledExactlyOnceWith(sent.attrs.id)
    expect(h.emit).toHaveBeenCalledWith('room:message', expect.objectContaining({ roomJid, message: expect.objectContaining({
      threadId: token, body, replyTo: expect.objectContaining({ id: 'Room & Reply ID', to }),
    }) }))
  })

  it('does not write or wait for echo when the quote validator fails after delayed preflight', async () => {
    const h = harness()
    const wire = vi.fn()
    let release!: () => void
    const preflight = new Promise<void>(resolve => { release = resolve })
    h.send.mockImplementation(async (stanza, beforeWrite) => {
      await preflight
      beforeWrite?.()
      wire(stanza)
    })
    let quoteStillLoaded = true
    const validateRoomThreadQuoteBeforeWrite = vi.fn(() => quoteStillLoaded)
    const pending = h.chat.sendMessage(roomJid, 'Keep the draft', {
      threadId: token,
      replyTo: { message: roomQuote('source-id', 'source-room-id', 'Hello') },
      validateRoomThreadQuoteBeforeWrite,
    })
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(validateRoomThreadQuoteBeforeWrite).not.toHaveBeenCalled()
    quoteStillLoaded = false
    release()
    await expect(pending).rejects.toThrow('joined MUC')
    expect(validateRoomThreadQuoteBeforeWrite).toHaveBeenCalledTimes(1)
    expect(wire).not.toHaveBeenCalled()
    h.muc.cleanup()
  })

  it('does not write a quoted thread reply if ordinary room voice is revoked during transport preflight', async () => {
    const h = harness()
    const wire = vi.fn()
    h.send.mockImplementation(async (stanza, beforeWrite) => {
      await Promise.resolve()
      h.room.selfOccupant = { nick: 'Alice', affiliation: 'member', role: 'visitor' }
      beforeWrite?.()
      wire(stanza)
    })
    await expect(h.chat.sendMessage(roomJid, 'Do not write', {
      threadId: token, replyTo: { id: 'sender-id', stanzaId: 'room-id', to: `${roomJid}/Bob` },
    })).rejects.toThrow('joined MUC')
    expect(wire).not.toHaveBeenCalled()
  })

  it('leaves ordinary room reply and its fallback unchanged', async () => {
    const h = harness()
    await h.chat.sendMessage(roomJid, 'Ordinary reply', {
      replyTo: { message: roomQuote('client-id', 'room-id', 'Old text') },
    })
    const stanza = h.send.mock.calls[0][0]
    expect(stanza.getChild('thread')).toBeUndefined()
    expect(stanza.getChild('reply', NS_REPLY)?.attrs).toMatchObject({ id: 'room-id', to: `${roomJid}/Bob` })
    expect(stanza.getChild('fallback', NS_FALLBACK)?.attrs.for).toBe(NS_REPLY)
    expect(stanza.getChildText('body')).toBe('> Bob wrote:\n> Old text\nOrdinary reply')
  })

  it('rejects a whisper quote on the public room thread route', async () => {
    const h = harness()
    await expect(h.chat.sendMessage(roomJid, 'Public text', {
      threadId: token,
      replyTo: { message: { ...roomQuote('source-id', 'source-room-id', 'Private text'), isPrivate: true } },
    })).rejects.toThrow('marked as public')
    expect(h.send).not.toHaveBeenCalled()
  })

  it('does not send a threaded stanza to a room occupant', async () => {
    const h = harness()
    await expect(h.chat.sendMessage(`${roomJid}/Bob`, 'New text', { threadId: token })).rejects.toThrow()
    expect(h.send).not.toHaveBeenCalled()
  })

  it.each([
    ['notJoined', { joined: false }],
    ['joining', { joined: false, isJoining: true }],
    ['joining', { isJoining: true }],
    ['encryptedTraffic', { hasEncryptedRoomTraffic: true }],
    ['roleCannotSend', { selfOccupant: { nick: 'Alice', role: 'visitor', affiliation: 'member' } }],
    ['roleCannotSend', { selfOccupant: undefined, occupants: new Map([['Alice', { nick: 'Alice', role: 'visitor', affiliation: 'member' }]]) }],
  ] satisfies [RoomThreadSendBlockReason, Partial<Room>][])('reports %s and never writes (%j)', async (reason, fields) => {
    const h = harness(fields)
    expect(getRoomThreadSendBlockReason(h.room, undefined)).toBe(reason)
    expect(canSendRoomThread(h.room, undefined)).toBe(false)
    await expect(h.chat.sendMessage(roomJid, 'New text', { threadId: token })).rejects.toThrow('joined MUC')
    expect(h.send).not.toHaveBeenCalled()
    expect(h.deps.sendIQ).not.toHaveBeenCalled()
  })

  it('requires a room but delegates voice to the server unless the ordinary room state says visitor', () => {
    expect(getRoomThreadSendBlockReason(undefined, null)).toBe('notJoined')
    expect(canSendRoomThread(undefined, null)).toBe(false)
    for (const role of ['participant', 'moderator', 'none', undefined] as const) {
      const { room } = harness({ selfOccupant: role && { nick: 'Alice', role, affiliation: 'member' } })
      expect(getRoomThreadSendBlockReason(room, null)).toBeNull()
      expect(canSendRoomThread(room, null)).toBe(true)
    }
  })
})

describe('direct chat threads', () => {
  const peer = 'bob@example.org'
  const options = { threadId: token, threadProtection: 'cleartext' } as const

  it('requires an explicit valid protection mode only for direct thread sends', async () => {
    const h = harness()
    await expect(h.chat.sendMessage(peer, 'New text', { threadId: token })).rejects.toThrow('explicit protection mode')
    const invalidMode = 'unknown' as typeof options.threadProtection
    await expect(h.chat.sendMessage(peer, 'New text', { threadId: token, threadProtection: invalidMode })).rejects.toThrow('explicit protection mode')
    await expect(h.chat.sendMessage(peer, 'New text', { threadProtection: 'cleartext' })).rejects.toThrow('only be supplied for a direct thread')
    await expect(h.chat.sendMessage(roomJid, 'New text', options)).rejects.toThrow('only be supplied for a direct thread')
    await expect(h.chat.resendMessage(peer, 'New text', 'old-id', undefined, undefined, undefined, undefined, token)).rejects.toThrow('explicit protection mode')
    expect(h.send).not.toHaveBeenCalled()
  })

  it.each(['cleartext', 'encrypted'] as const)('rejects a quote in a %s DM thread before writing', async threadProtection => {
    const h = harness()
    await expect(h.chat.sendMessage(peer, 'New text', {
      threadId: token, threadProtection, replyTo: { message: {
        ...directQuote(peer, 'source-id', 'Quoted text'), securityContext: { protocolId: 'openpgp', trust: 'verified' },
      } },
    })).rejects.toThrow('must contain only new text')
    expect(h.send).not.toHaveBeenCalled()
    expect(h.emit).not.toHaveBeenCalledWith('chat:message', expect.anything())
  })

  it('writes the exact new text and token, optimistic on local write without any echo', async () => {
    const h = harness()
    const text = '  Exact text with <&>\nno quote  '
    const id = await h.chat.sendMessage(peer, text, options)
    const stanza = parse(h.send.mock.calls[0][0].toString())
    expect(stanza.attrs).toMatchObject({ to: peer, type: 'chat', id })
    expect(stanza.getChildText('thread')).toBe(token)
    expect(stanza.getChildText('body')).toBe(text)
    for (const child of ['reply', 'fallback', 'replace']) expect(stanza.getChild(child)).toBeUndefined()
    expect(h.emit).toHaveBeenCalledWith('chat:message', { isLiveArrival: true, message: expect.objectContaining({ id, threadId: token, body: text, conversationId: peer, isOutgoing: true }) })
  })

  it('keeps an ordinary reply as standalone XEP-0461', async () => {
    const h = harness()
    await h.chat.sendMessage(peer, 'New text', { replyTo: { message: directQuote(peer, 'client-id', 'Old text') } })
    const stanza = h.send.mock.calls[0][0]
    expect(stanza.getChildText('body')).toBe(`> ${peer} wrote:\n> Old text\nNew text`)
    expect(stanza.getChild('reply', NS_REPLY)?.attrs.id).toBe('client-id')
    expect(stanza.getChild('thread')).toBeUndefined()
  })

  it('preserves the thread token on an ordinary delivery retry', async () => {
    const h = harness()
    await h.chat.resendMessage(peer, 'Thread reply', 'old-id', undefined, undefined, undefined, false, token)
    expect(h.send.mock.calls[0][0].attrs.id).toBe('old-id')
    expect(h.send.mock.calls[0][0].getChildText('thread')).toBe(token)
  })

  it('does not fall back to plaintext on a protected thread without encryption', async () => {
    const h = harness()
    await expect(h.chat.sendMessage(peer, 'Private', { ...options, threadProtection: 'encrypted' })).rejects.toThrow()
    await expect(h.chat.resendMessage(peer, 'Private', 'old-id', undefined, undefined, undefined, true, token)).rejects.toThrow()
    expect(h.send).not.toHaveBeenCalled()
  })

  it('rejects drafts for local requests, rooms and full-JID routing', async () => {
    const h = harness()
    vi.mocked(h.deps.stores!.roster.hasContact).mockReturnValueOnce(false)
    await expect(h.chat.sendMessage(peer, 'Request', options)).rejects.toThrow()
    await expect(h.chat.sendMessage(roomJid, 'Not a DM', options)).rejects.toThrow()
    await expect(h.chat.sendMessage(`${peer}/resource`, 'Not a bare JID', options)).rejects.toThrow()
    expect(h.send).not.toHaveBeenCalled()
  })

  it('rechecks the contact block at the write boundary', async () => {
    const h = harness()
    h.send.mockImplementation(async (_stanza, beforeWrite) => {
      vi.mocked(h.deps.stores!.blocking.isBlocked).mockReturnValue(true)
      beforeWrite?.()
    })
    await expect(h.chat.sendMessage(peer, 'Do not write', options)).rejects.toThrow('unblocked roster contact')
    expect(h.emit).not.toHaveBeenCalledWith('chat:message', expect.anything())
  })

  it('reports a rejected started write as uncertain without generating an optimistic row', async () => {
    const h = harness()
    h.send.mockImplementation(async (_stanza, beforeWrite) => {
      beforeWrite?.()
      throw new Error('Lost the connection')
    })
    await expect(h.chat.sendMessage(peer, 'Keep draft', options)).rejects.toBeInstanceOf(DirectThreadWriteUncertainError)
    expect(h.emit).not.toHaveBeenCalledWith('chat:message', expect.anything())
  })
})
