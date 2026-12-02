import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'ltx'
import { xml } from '@xmpp/client'
import { MUC } from './MUC'
import { RoomThreadSendUnconfirmedError } from '../roomThreadPolicy'
import { Chat } from './Chat'
import { MAM } from './MAM'
import type { ModuleDependencies } from './BaseModule'
import { createMockPresenceReader, createMockRoom, createMockStores } from '../test-utils'
import { NS_DISCO_INFO, NS_EME, NS_FALLBACK, NS_FORWARD, NS_MAM, NS_MUC_USER, NS_OCCUPANT_ID, NS_REPLY } from '../namespaces'
import type { Room } from '../types'

const roomJid = 'team@conference.example.org'

function harness(fields: Partial<Room> = {}) {
  const stores = createMockStores()
  const room = { ...createMockRoom(roomJid, { joined: true, nickname: 'Alice' }), threadPublicConfirmed: true,
    selfOccupant: { nick: 'Alice', role: 'participant' as const, affiliation: 'member' as const, occupantId: 'self-session' }, ...fields }
  stores.room.getRoom = vi.fn(jid => jid === roomJid ? room : undefined)
  const deps: ModuleDependencies = {
    stores, presence: createMockPresenceReader(),
    getCurrentJid: () => 'alice@example.org/web', getXmpp: () => null,
    sendStanza: vi.fn(async (_stanza, beforeWrite) => beforeWrite?.()), sendIQ: vi.fn(), emit: vi.fn(),
    emitSDK: vi.fn((event, payload) => {
      if (event === 'room:updated') Object.assign(room, (payload as { updates: Partial<Room> }).updates)
    }),
  }
  const mam = new MAM(deps)
  return { chat: new Chat(deps, mam), mam, muc: new MUC(deps, mam), room, deps, send: vi.mocked(deps.sendStanza), emit: vi.mocked(deps.emitSDK) }
}

const token = ' Head&Room <ID> '

describe('public groupchat threads', () => {
  afterEach(() => { vi.useRealTimers() })
  it('puts the exact token on a new groupchat message without reply/fallback and reads its own echo', async () => {
    const h = harness()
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
    await expect(pending).rejects.toThrow('joined public room')
    expect(wire).not.toHaveBeenCalled()
    await h.chat.sendMessage(roomJid, 'Ordinary still works')
    expect(wire).toHaveBeenCalledTimes(1)
  })

  it('blocks on room archive encryption evidence before the async page drain', async () => {
    const h = harness()
    let receive!: (stanza: ReturnType<typeof xml>) => void
    let complete!: (stanza: ReturnType<typeof xml>) => void
    let queryId!: string
    h.deps.registerMAMCollector = (id, onStanza) => { queryId = id; receive = onStanza; return () => {} }
    vi.mocked(h.deps.sendIQ).mockImplementation(() => new Promise(resolve => { complete = resolve }))
    const query = h.mam.searchRoomArchive({ roomJid, query: 'history' })
    const item = (from: string) => xml('message', { from }, xml('result', { xmlns: NS_MAM, queryid: queryId, id: 'archive-id' },
      xml('forwarded', { xmlns: NS_FORWARD }, xml('message', { type: 'groupchat', from: roomJid + '/Bob' },
        xml('encrypted', { xmlns: 'urn:xmpp:omemo:2' })))))
    receive(item('not-the-room@example.org'))
    expect(h.room.hasEncryptedRoomTraffic).toBeUndefined()
    receive(item(roomJid))
    expect(h.room.hasEncryptedRoomTraffic).toBe(true)
    await expect(h.chat.sendMessage(roomJid, 'No leak', { threadId: token })).rejects.toThrow('joined public room')
    expect(h.send).not.toHaveBeenCalled()
    complete(xml('iq', { type: 'result', from: roomJid }, xml('fin', { xmlns: NS_MAM, complete: 'true' })))
    await query
  })

  it('keeps failed disco unknown while preserving isPrivate metadata semantics', async () => {
    const h = harness({ joined: false, threadPublicConfirmed: undefined })
    vi.mocked(h.deps.sendIQ).mockRejectedValue(new Error('no result'))
    await h.muc.joinRoom(roomJid, 'Alice')
    expect(h.room.isPrivate).toBe(false)
    expect(h.room.threadPublicConfirmed).toBeUndefined()
    h.muc.handle(xml('presence', { from: roomJid + '/Alice' }, xml('x', { xmlns: NS_MUC_USER },
      xml('item', { role: 'participant', affiliation: 'member' }), xml('status', { code: '110' }))))
    h.room.joined = true
    h.room.isJoining = false
    await expect(h.chat.sendMessage(roomJid, 'No leak', { threadId: token })).rejects.toThrow('joined public room')
    expect(h.send.mock.calls.every(([stanza]) => stanza.name !== 'message')).toBe(true)
    h.muc.cleanup()
  })

  it('accepts positive room disco and revokes it before a configuration rediscovery resolves', async () => {
    const h = harness({ joined: false, threadPublicConfirmed: undefined })
    const discovery = (feature: string) => xml('iq', { type: 'result', from: roomJid },
      xml('query', { xmlns: NS_DISCO_INFO }, xml('identity', { category: 'conference', type: 'text' }),
        xml('feature', { var: feature })))
    vi.mocked(h.deps.sendIQ).mockResolvedValueOnce(discovery('muc_public'))
    await h.muc.joinRoom(roomJid, 'Alice')
    expect(h.room.threadPublicConfirmed).toBe(true)
    h.room.joined = true
    h.room.isJoining = false
    vi.mocked(h.deps.sendIQ).mockResolvedValueOnce(discovery('muc_hidden'))
    h.muc.observe(xml('message', { from: roomJid, type: 'groupchat' },
      xml('x', { xmlns: NS_MUC_USER }, xml('status', { code: '104' }))))
    await expect(h.chat.sendMessage(roomJid, 'No leak', { threadId: token })).rejects.toThrow('joined public room')
    expect(h.room.threadPublicConfirmed).toBeUndefined()
    h.muc.cleanup()
  })

  it('does not reuse known features confirmed by discovery on a prior session', async () => {
    const h = harness({ joined: false, threadPublicConfirmed: undefined })
    vi.mocked(h.deps.sendIQ).mockResolvedValue(xml('iq', { type: 'result', from: roomJid },
      xml('query', { xmlns: NS_DISCO_INFO }, xml('identity', { category: 'conference', type: 'text' }),
        xml('feature', { var: 'muc_public' }))))
    const features = await h.muc.queryRoomFeatures(roomJid)
    h.muc.resetThreadDiscovery()
    await h.muc.joinRoom(roomJid, 'Alice', { knownFeatures: features })
    expect(h.room.threadPublicConfirmed).toBeUndefined()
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

  it.each(['bob@example.org', `${roomJid}/Bob`])('does not send a threaded stanza to %s', async recipient => {
    const h = harness()
    await expect(h.chat.sendMessage(recipient, 'New text', { threadId: token })).rejects.toThrow()
    expect(h.send).not.toHaveBeenCalled()
  })

  it.each([{ joined: false }, { isPrivate: true }, { isIrcGateway: true }, { threadPublicConfirmed: undefined }, { selfOccupant: undefined }])('does not send in unsupported rooms (%j)', async fields => {
    const h = harness(fields)
    await expect(h.chat.sendMessage(roomJid, 'New text', { threadId: token })).rejects.toThrow()
    expect(h.send).not.toHaveBeenCalled()
  })
})
