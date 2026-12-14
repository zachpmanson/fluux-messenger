import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'ltx'
import { xml } from '@xmpp/client'
import { MUC } from './MUC'
import { canSendRoomThread, getRoomThreadSendBlockReason, RoomThreadSendUnconfirmedError, type RoomThreadSendBlockReason } from '../roomThreadPolicy'
import { Chat } from './Chat'
import { DirectThreadWriteUncertainError } from '../errors'
import type { E2EEManager } from '../e2ee/E2EEManager'
import { MAM } from './MAM'
import type { ModuleDependencies } from './BaseModule'
import { createMockPresenceReader, createMockRoom, createMockStores } from '../test-utils'
import { NS_DISCO_INFO, NS_EME, NS_FALLBACK, NS_FORWARD, NS_HATS, NS_MAM, NS_MUC, NS_MUC_USER, NS_OCCUPANT_ID, NS_REPLY } from '../namespaces'
import type { Room } from '../types'

const roomJid = 'team@conference.example.org'

function harness(fields: Partial<Room> = {}) {
  const stores = createMockStores()
  const room: Room = { ...createMockRoom(roomJid, { joined: true, nickname: 'Alice' }), threadMucConfirmed: true,
    selfOccupant: { nick: 'Alice', role: 'participant' as const, affiliation: 'member' as const, occupantId: 'self-session' }, ...fields }
  stores.room.getRoom = vi.fn(jid => jid === roomJid ? room : undefined)
  const deps: ModuleDependencies = {
    stores, presence: createMockPresenceReader(),
    getCurrentJid: () => 'alice@example.org/web', getXmpp: () => null,
    sendStanza: vi.fn(async (_stanza, beforeWrite) => beforeWrite?.()), sendIQ: vi.fn(), emit: vi.fn(),
    emitSDK: vi.fn((event, payload) => {
      if (event === 'room:updated') Object.assign(room, (payload as { updates: Partial<Room> }).updates)
      if (event === 'room:self-occupant') room.selfOccupant = (payload as { occupant: Room['selfOccupant'] }).occupant
      if (event === 'room:joined') {
        room.joined = (payload as { joined: boolean }).joined
        room.isJoining = false
        if (!room.joined) room.threadMucConfirmed = undefined
      }
    }),
  }
  const mam = new MAM(deps)
  return { chat: new Chat(deps, mam), mam, muc: new MUC(deps, mam), room, deps, send: vi.mocked(deps.sendStanza), emit: vi.mocked(deps.emitSDK) }
}

const token = ' Head&Room <ID> '
const selfPresence = (type?: 'unavailable') => xml('presence', { from: roomJid + '/Alice', ...(type && { type }) }, xml('x', { xmlns: NS_MUC_USER },
  xml('item', { role: 'participant', affiliation: 'member' }), xml('status', { code: '110' })),
  xml('occupant-id', { xmlns: NS_OCCUPANT_ID, id: 'self-session' }))
const discovery = (...features: string[]) => xml('iq', { type: 'result', from: roomJid },
  xml('query', { xmlns: NS_DISCO_INFO }, xml('identity', { category: 'conference', type: 'text' }),
    ...[NS_MUC, ...features].map(feature => xml('feature', { var: feature }))))
const lackingMucFeature = () => xml('iq', { type: 'result', from: roomJid },
  xml('query', { xmlns: NS_DISCO_INFO }, xml('identity', { category: 'conference', type: 'text' }),
    xml('feature', { var: 'muc_public' })))
const configNotice = () => xml('message', { from: roomJid, type: 'groupchat' },
  xml('x', { xmlns: NS_MUC_USER }, xml('status', { code: '104' })))
const flushDiscovery = async () => { await Promise.resolve(); await Promise.resolve() }

describe('groupchat threads', () => {
  afterEach(() => { vi.useRealTimers() })
  it.each([
    { access: 'public', features: ['muc_public', 'muc_open'], isPrivate: false },
    { access: 'hidden', features: ['muc_hidden', 'muc_open'], isPrivate: true },
    // Synthetic Slackjaw-like members-only room, with no public-room flag.
    { access: 'members-only', features: ['muc_hidden', 'muc_membersonly', 'muc_passwordprotected'], isPrivate: true },
  ])('sends the exact token without a reply/fallback and awaits the echo in a $access MUC', async ({ access, features, isPrivate }) => {
    const h = harness({ joined: false, threadMucConfirmed: undefined, isBookmarked: true })
    const iq = vi.mocked(h.deps.sendIQ).mockResolvedValue(discovery(...features, 'muc_nonanonymous'))
    if (access === 'members-only') iq.mockRejectedValueOnce(new Error('no pre-join disco'))
    await h.muc.joinRoom(roomJid, 'Alice')
    expect(h.room.threadMucConfirmed).toBeUndefined()
    h.muc.handle(selfPresence())
    await flushDiscovery()
    expect(iq.mock.calls.map(([stanza]) => stanza.attrs)).toEqual([
      expect.objectContaining({ type: 'get', to: roomJid }),
      expect.objectContaining({ type: 'get', to: roomJid }),
    ])
    expect(h.room).toMatchObject({ isPrivate, threadMucConfirmed: true })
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

  it('keeps failed disco unknown while preserving isPrivate metadata semantics', async () => {
    const h = harness({ joined: false, threadMucConfirmed: undefined })
    vi.mocked(h.deps.sendIQ).mockRejectedValue(new Error('no result'))
    await h.muc.joinRoom(roomJid, 'Alice')
    expect(h.room.isPrivate).toBe(false)
    expect(h.room.threadMucConfirmed).toBeUndefined()
    h.muc.handle(selfPresence())
    await expect(h.chat.sendMessage(roomJid, 'No leak', { threadId: token })).rejects.toThrow('joined MUC')
    expect(h.send.mock.calls.every(([stanza]) => stanza.name !== 'message')).toBe(true)
    h.muc.cleanup()
  })

  it.each(['service', 'occupant', 'non-text', 'IRC', 'no MUC feature'])('does not use %s disco as room thread proof', async shape => {
    const h = harness({ joined: false, threadMucConfirmed: undefined, isBookmarked: true })
    const iq = vi.mocked(h.deps.sendIQ).mockResolvedValueOnce(discovery('muc_public'))
    await h.muc.joinRoom(roomJid, 'Alice')
    const response = shape === 'no MUC feature' ? lackingMucFeature()
      : shape === 'IRC' ? xml('iq', { type: 'result', from: roomJid },
        xml('query', { xmlns: NS_DISCO_INFO }, xml('identity', { category: 'conference', type: 'text' }),
          xml('identity', { category: 'conference', type: 'irc' }), xml('feature', { var: NS_MUC })))
      : discovery('muc_public')
    if (shape === 'service') response.attrs.from = 'conference.example.org'
    if (shape === 'occupant') response.attrs.from = `${roomJid}/Alice`
    if (shape === 'non-text') response.getChild('query', NS_DISCO_INFO)!.getChild('identity')!.attrs.type = 'service'
    iq.mockResolvedValueOnce(response)
    h.muc.handle(selfPresence())
    await flushDiscovery()
    expect(h.room.threadMucConfirmed).toBeUndefined()
    await expect(h.chat.sendMessage(roomJid, 'No thread', { threadId: token })).rejects.toThrow('joined MUC')
    expect(h.send.mock.calls.every(([stanza]) => stanza.name !== 'message')).toBe(true)
    h.muc.cleanup()
  })

  it.each(['join disco', 'known features'])('waits for self-join discovery instead of using %s', async source => {
    const h = harness({ joined: false, threadMucConfirmed: undefined, isBookmarked: true })
    const iq = vi.mocked(h.deps.sendIQ)
    iq.mockResolvedValueOnce(discovery('muc_public', 'muc_nonanonymous'))
    const features = source === 'known features' ? await h.muc.queryRoomFeatures(roomJid) : undefined
    await h.muc.joinRoom(roomJid, 'Alice', { knownFeatures: features })
    expect(iq).toHaveBeenCalledTimes(1)
    expect(h.room.threadMucConfirmed).toBeUndefined()

    let answer!: (value: ReturnType<typeof xml>) => void
    iq.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    h.muc.handle(selfPresence())
    expect(iq).toHaveBeenCalledTimes(2)
    await expect(h.chat.sendMessage(roomJid, 'No leak', { threadId: token })).rejects.toThrow('joined MUC')
    answer(discovery('muc_public', 'muc_nonanonymous'))
    await flushDiscovery()
    expect(h.room.threadMucConfirmed).toBe(true)

    let refreshed!: (value: ReturnType<typeof xml>) => void
    iq.mockImplementationOnce(() => new Promise(resolve => { refreshed = resolve }))
    h.muc.observe(configNotice())
    await expect(h.chat.sendMessage(roomJid, 'Wait for new proof', { threadId: token })).rejects.toThrow('joined MUC')
    expect(h.room.threadMucConfirmed).toBeUndefined()
    refreshed(discovery('muc_hidden', 'muc_membersonly'))
    await flushDiscovery()
    expect(h.room.threadMucConfirmed).toBe(true)
    h.muc.cleanup()
  })

  it.each(['config notice', 'self leave and rejoin', 'connection replacement'])('rejects late thread discovery across %s', async boundary => {
    const h = harness({ joined: false, threadMucConfirmed: undefined, isBookmarked: true })
    const iq = vi.mocked(h.deps.sendIQ)
    iq.mockResolvedValueOnce(discovery('muc_open', 'muc_semianonymous'))
    await h.muc.joinRoom(roomJid, 'Alice')
    expect(h.room.supportsReactions).toBe(false)
    let answer!: (value: ReturnType<typeof xml>) => void
    iq.mockImplementationOnce(() => new Promise(resolve => { answer = resolve })).mockResolvedValue(lackingMucFeature())
    h.muc.handle(selfPresence())
    if (boundary === 'config notice') h.muc.observe(configNotice())
    else if (boundary === 'self leave and rejoin') {
      h.muc.handle(selfPresence('unavailable'))
      await h.muc.joinRoom(roomJid, 'Alice')
      h.muc.handle(selfPresence())
    } else h.deps.getCurrentJid = () => 'alice@example.org/new-resource'
    answer(discovery('muc_public', 'muc_nonanonymous', NS_MAM, NS_HATS))
    await flushDiscovery()
    expect(h.room.threadMucConfirmed).toBeUndefined()
    if (boundary === 'config notice') {
      expect(h.room).toMatchObject({ supportsMAM: true, supportsReactions: true, supportsHats: true, isNonAnonymous: true })
    }
    h.muc.cleanup()
  })

  it('leaves ordinary room reply and its fallback unchanged', async () => {
    const h = harness()
    await h.chat.sendMessage(roomJid, 'Ordinary reply', {
      replyTo: { id: 'client-id', stanzaId: 'room-id', to: `${roomJid}/Bob`, fallback: { author: 'Bob', body: 'Old text' } },
    })
    const stanza = h.send.mock.calls[0][0]
    expect(stanza.getChild('thread')).toBeUndefined()
    expect(stanza.getChild('reply', NS_REPLY)?.attrs).toMatchObject({ id: 'room-id', to: `${roomJid}/Bob` })
    expect(stanza.getChild('fallback', NS_FALLBACK)?.attrs.for).toBe(NS_REPLY)
    expect(stanza.getChildText('body')).toBe('> Bob wrote:\n> Old text\nOrdinary reply')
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
    ['ircGateway', { isIrcGateway: true }],
    ['ircGateway', { isIrcGateway: true, threadMucConfirmed: undefined }],
    ['mucUnconfirmed', { threadMucConfirmed: undefined }],
    ['mucUnconfirmed', { threadMucConfirmed: false }],
    ['encryptedTraffic', { hasEncryptedRoomTraffic: true }],
    ['roleUnconfirmed', { selfOccupant: undefined }],
    ['roleCannotSend', { selfOccupant: { nick: 'Alice', role: 'visitor', affiliation: 'member' } }],
    ['roleCannotSend', { selfOccupant: { nick: 'Alice', role: 'none', affiliation: 'member' } }],
  ] satisfies [RoomThreadSendBlockReason, Partial<Room>][])('reports %s and never writes (%j)', async (reason, fields) => {
    const h = harness(fields)
    expect(getRoomThreadSendBlockReason(h.room, undefined)).toBe(reason)
    expect(canSendRoomThread(h.room, undefined)).toBe(false)
    await expect(h.chat.sendMessage(roomJid, 'New text', { threadId: token })).rejects.toThrow('joined MUC')
    expect(h.send).not.toHaveBeenCalled()
    expect(h.deps.sendIQ).not.toHaveBeenCalled()
  })

  it('requires a room and allows participants and moderators in confirmed rooms', () => {
    expect(getRoomThreadSendBlockReason(undefined, null)).toBe('notJoined')
    expect(canSendRoomThread(undefined, null)).toBe(false)
    for (const role of ['participant', 'moderator'] as const) {
      const { room } = harness({ selfOccupant: { nick: 'Alice', role, affiliation: 'member' } })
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
    await h.chat.sendMessage(peer, 'New text', { replyTo: { id: 'client-id', fallback: { author: 'Bob', body: 'Old text' } } })
    const stanza = h.send.mock.calls[0][0]
    expect(stanza.getChildText('body')).toBe('> Bob wrote:\n> Old text\nNew text')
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
