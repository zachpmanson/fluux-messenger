import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { jid, xml, type Element } from '@xmpp/client'
import { XMPPClient } from './XMPPClient'
import { createMockRoom, createMockXmppClient } from './test-utils'
import { NS_DISCO_INFO, NS_MUC, NS_MUC_USER, NS_PING } from './namespaces'
import { connectionStore } from '../stores/connectionStore'
import { roomStore } from '../stores/roomStore'

const transport = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@xmpp/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xmpp/client')>()
  return { ...actual, client: () => transport.current }
})

const account = 'alice@example.test'
const boundJid = `${account}/web`
const roomJid = 'team@conference.example.test'
const occupantJid = `${roomJid}/Alice`
const smId = 'room-thread-sm-session'
const smNS = 'urn:xmpp:sm:3'

function newSocket(address: string, beforeIQ?: (iq: Element) => Promise<Element> | undefined) {
  const socket = Object.assign(createMockXmppClient(), { jid: jid(address) })
  const fallback = socket.iqCaller.request.getMockImplementation()!
  socket.iqCaller.request.mockImplementation((iq: Element) => {
    const response = beforeIQ?.(iq)
    if (response) return response
    if (iq.attrs.to === roomJid && iq.getChild('query', NS_DISCO_INFO)) {
      return Promise.resolve(xml('iq', { type: 'result', from: roomJid, to: boundJid, id: iq.attrs.id },
        xml('query', { xmlns: NS_DISCO_INFO },
          xml('feature', { var: 'muc_nonanonymous' }))))
    }
    return fallback(iq)
  })
  transport.current = socket
  return socket
}

function selfPresence(state: 'online' | 'away' | 'unavailable') {
  const unavailable = state === 'unavailable'
  return xml('presence', { from: occupantJid, to: boundJid, ...(unavailable && { type: 'unavailable' }) },
    state === 'away' ? xml('show', {}, 'away') : undefined,
    xml('x', { xmlns: NS_MUC_USER },
      xml('item', { affiliation: 'owner', role: unavailable ? 'none' : 'moderator' }), xml('status', { code: '110' })))
}

const isRoomJoin = (stanza: Element) => stanza.is('presence') && stanza.attrs.to === occupantJid && !!stanza.getChild('x', NS_MUC)
const isRoomDisco = (iq: Element) => iq.attrs.to === roomJid && !!iq.getChild('query', NS_DISCO_INFO)

let client: XMPPClient
beforeEach(() => {
  vi.useFakeTimers()
  roomStore.getState().reset()
  client = new XMPPClient({ debug: false }) // Default SDK bindings, including the real room and connection stores.
})
afterEach(async () => {
  try {
    await client.disconnect()
  } finally {
    client.destroy()
    transport.current = null
    vi.useRealTimers()
    roomStore.getState().reset()
  }
})

const blocker = () => client.getRoomThreadSendBlockReason(roomStore.getState().getRoom(roomJid))
const threadWrites = (socket: ReturnType<typeof newSocket>) => socket.send.mock.calls.map(([stanza]) => stanza)
  .filter(stanza => stanza.is('message') && stanza.attrs.to === roomJid)

async function connectAndJoin(loginAccount = account) {
  const original = newSocket(boundJid)
  const login = client.connect({
    jid: loginAccount, password: 'fixture-only', server: 'wss://example.test/ws', resource: 'web', skipDiscovery: true,
  })
  original._emit('online')
  await login
  Object.assign(original.streamManagement, { id: smId, enabled: true })
  original._emit('nonza', xml('enabled', { xmlns: smNS, id: smId, resume: 'true' }))
  expect(client.getStreamManagementState()).toMatchObject({ id: smId, boundJid })
  await client.rooms.joinRoom(roomJid, 'Alice')
  expect(original.send.mock.calls.some(([stanza]) => isRoomJoin(stanza))).toBe(true)
  expect(blocker()).toBe('joining')
  original._emit('stanza', selfPresence('online'))
  await vi.advanceTimersByTimeAsync(100)
  expect(blocker()).toBeNull()
  expect(original.iqCaller.request.mock.calls.filter(([iq]) => isRoomDisco(iq))).toHaveLength(1)
  return original
}

const sendThread = () => client.messages.sendMessage(roomJid, 'Thread reply', { threadId: 'example-thread' })

function gatedPing(shouldAnswer: boolean) {
  let answer: (() => void) | undefined
  return {
    beforeIQ: (iq: Element) => iq.getChild('ping', NS_PING) ? new Promise<Element>(resolve => {
      if (shouldAnswer) answer = () => resolve(xml('iq', { type: 'result', id: iq.attrs.id }))
    }) : undefined,
    answer: () => answer?.(),
  }
}

it.each([true, false])('blocks a retained role before resume replay and after its outcome (positive: %s)', async positive => {
  const original = await connectAndJoin()
  original._emit('disconnect', { clean: false })
  expect(connectionStore.getState().status).toBe('reconnecting')

  const ping = gatedPing(positive)
  const resumed = newSocket(account, ping.beforeIQ)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(resumed.streamManagement.id).toBe(smId)
  resumed.streamManagement.enabled = true
  resumed._emit('nonza', xml('resumed', { xmlns: smNS, previd: smId, h: '0' }))
  await vi.advanceTimersByTimeAsync(100)
  expect(connectionStore.getState().status).toBe('online')
  expect(resumed.iqCaller.request.mock.calls.some(([iq]) => iq.getChild('ping', NS_PING))).toBe(true)
  expect(roomStore.getState().getRoom(roomJid)).toMatchObject({ joined: true, selfOccupant: { role: 'moderator' } })
  expect(blocker()).toBe('roleUnconfirmed')
  await expect(sendThread()).rejects.toThrow('joined MUC')

  resumed._emit('stanza', selfPresence('away'))
  expect(roomStore.getState().getRoom(roomJid)?.selfOccupant?.show).toBe('away')
  ping.answer()
  await vi.advanceTimersByTimeAsync(positive ? 0 : 10_000)
  expect(blocker()).toBe('roleUnconfirmed')
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(resumed.iqCaller.request.mock.calls.filter(([iq]) => isRoomDisco(iq))).toHaveLength(0)
  expect(threadWrites(resumed)).toHaveLength(0)

  // Only a subsequent confirmed join, not another self status, can restore thread writes.
  resumed._emit('stanza', selfPresence('unavailable'))
  await client.rooms.joinRoom(roomJid, 'Alice')
  resumed._emit('stanza', selfPresence('online'))
  expect(blocker()).toBe(positive ? null : 'roleUnconfirmed')
  if (positive) {
    const accepted = sendThread()
    const [sent] = threadWrites(resumed)
    resumed._emit('stanza', xml('message', { type: 'groupchat', from: occupantJid, id: sent.attrs.id }, ...sent.children))
    await expect(accepted).resolves.toBe(sent.attrs.id)
  } else {
    await expect(sendThread()).rejects.toThrow('joined MUC')
    expect(threadWrites(resumed)).toHaveLength(0)
  }
})

it('ignores a cached self role on a cold resume', async () => {
  const resumed = newSocket(account)
  const login = client.connect({ jid: account, password: 'fixture-only', server: 'wss://example.test/ws', skipDiscovery: true,
    smState: { id: smId, boundJid, inbound: 0, outbound: 0, timestamp: Date.now() } })
  await vi.advanceTimersByTimeAsync(0)
  roomStore.getState().addRoom(createMockRoom(roomJid, { joined: true, nickname: 'Alice',
    selfOccupant: { nick: 'Alice', role: 'moderator', affiliation: 'owner' } }))
  resumed.streamManagement.enabled = true
  resumed._emit('nonza', xml('resumed', { xmlns: smNS, previd: smId, h: '0' }))
  await login
  expect(roomStore.getState().getRoom(roomJid)).toMatchObject({ joined: true, selfOccupant: { role: 'moderator' } })
  expect(blocker()).toBe('roleUnconfirmed')
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(resumed)).toHaveLength(0)
})

it('blocks new thread writes immediately while an ordinary leave write is pending', async () => {
  const original = await connectAndJoin()
  let finishLeave!: () => void
  original.send.mockImplementation((stanza: Element) => stanza.is('presence') && stanza.attrs.type === 'unavailable'
    ? new Promise<void>(resolve => { finishLeave = resolve }) : Promise.resolve())
  const leaving = client.rooms.leaveRoom(roomJid)
  expect(original.send).toHaveBeenCalledWith(expect.objectContaining({ attrs: { to: occupantJid, type: 'unavailable' } }))
  expect(roomStore.getState().getRoom(roomJid)).toMatchObject({ joined: true, selfOccupant: { role: 'moderator' } })
  original._emit('stanza', selfPresence('away'))
  expect(blocker()).toBe('roleUnconfirmed')
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(original)).toHaveLength(0)
  finishLeave()
  await leaving
  expect(blocker()).toBe('notJoined')
  expect(roomStore.getState().getRoom(roomJid)?.selfOccupant?.role).toBe('moderator')
})

it('confirms membership when the bound account canonicalizes login case', async () => {
  await connectAndJoin('Alice@Example.Test')
})

it('keeps the new join pending when the previous leave echo arrives after the new join write', async () => {
  const socket = await connectAndJoin()
  await client.rooms.leaveRoom(roomJid)
  await client.rooms.joinRoom(roomJid, 'Alice')
  expect(socket.send.mock.calls.filter(([stanza]) => isRoomJoin(stanza))).toHaveLength(2)

  socket._emit('stanza', selfPresence('unavailable'))
  expect(blocker()).not.toBeNull()
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(socket)).toHaveLength(0)

  socket._emit('stanza', selfPresence('online'))
  expect(blocker()).toBeNull()
  const sent = sendThread()
  const [wire] = threadWrites(socket)
  socket._emit('stanza', xml('message', { type: 'groupchat', from: occupantJid, id: wire.attrs.id }, ...wire.children))
  await expect(sent).resolves.toBe(wire.attrs.id)
})

it('does not reuse the prior self role while a fresh stream retains joined rows for rejoin', async () => {
  const original = await connectAndJoin()
  original._emit('disconnect', { clean: false })
  let finishRoster!: () => void
  const roster = new Promise<Element>(resolve => {
    finishRoster = () => resolve(xml('iq', { type: 'result' }, xml('query', { xmlns: 'jabber:iq:roster' })))
  })
  const fresh = newSocket(boundJid, iq => iq.getChild('query', 'jabber:iq:roster') ? roster : undefined)
  await vi.advanceTimersByTimeAsync(1_000)
  fresh._emit('online') // The attempted SM resume fell back to a new stream.
  await vi.advanceTimersByTimeAsync(100)
  expect(connectionStore.getState().status).toBe('online')
  expect(roomStore.getState().getRoom(roomJid)?.joined).toBe(true)
  expect(roomStore.getState().getRoom(roomJid)?.selfOccupant?.role).toBe('moderator')
  expect(blocker()).toBe('roleUnconfirmed')
  await expect(client.messages.sendMessage(roomJid, 'No stale membership write', { threadId: 'example-thread' }))
    .rejects.toThrow('joined MUC')
  expect(threadWrites(fresh)).toHaveLength(0)
  finishRoster()
  await vi.advanceTimersByTimeAsync(100)
})
