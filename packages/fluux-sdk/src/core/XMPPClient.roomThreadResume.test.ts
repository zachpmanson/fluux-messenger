import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { jid, xml, type Element } from '@xmpp/client'
import { XMPPClient } from './XMPPClient'
import { RoomThreadSendUnconfirmedError } from './roomThreadPolicy'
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
    localStorage.removeItem(`fluux:cache-marker:${account}`)
    vi.useRealTimers()
    roomStore.getState().reset()
  }
})

const blocker = () => client.getRoomThreadSendBlockReason(roomStore.getState().getRoom(roomJid))
const threadWrites = (socket: ReturnType<typeof newSocket>) => socket.send.mock.calls.map(([stanza]) => stanza)
  .filter(stanza => stanza.is('message') && !!stanza.getChild('thread'))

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

async function coldResume(joined: boolean, configure?: (client: XMPPClient) => void) {
  const self = { nick: 'Alice', role: 'moderator', affiliation: 'owner', occupantId: 'alice-in-team' }
  const getRooms = vi.fn(async () => [{ ...createMockRoom(roomJid, { joined, nickname: 'Alice' }),
    occupants: [['Alice', self]], selfOccupant: self, messages: [] }])
  client.destroy()
  client = new XMPPClient({ debug: false, storageAdapter: {
    getRooms, getSessionState: async () => null, setSessionState: async () => {}, clearSessionState: async () => {},
  } })
  configure?.(client)
  localStorage.setItem(`fluux:cache-marker:${account}`, '1')
  const resumed = newSocket(account, iq => iq.getChild('ping', NS_PING) ? new Promise<Element>(() => {}) : undefined)
  const login = client.connect({ jid: account, password: 'fixture-only', server: 'wss://example.test/ws', skipDiscovery: true,
    smState: { id: smId, boundJid, inbound: 0, outbound: 0, timestamp: Date.now() } })
  await vi.advanceTimersByTimeAsync(0)
  expect(getRooms).toHaveBeenCalledExactlyOnceWith(account)
  expect(roomStore.getState().getRoom(roomJid)).toMatchObject({ joined, nickname: 'Alice', selfOccupant: self })
  expect(connectionStore.getState().status).not.toBe('online')
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(resumed)).toHaveLength(0)
  resumed.streamManagement.enabled = true
  resumed._emit('nonza', xml('resumed', { xmlns: smNS, previd: smId, h: '0' }))
  await login
  await vi.advanceTimersByTimeAsync(100)
  expect(connectionStore.getState().status).toBe('online')
  expect(resumed.iqCaller.request.mock.calls.some(([iq]) => iq.getChild('ping', NS_PING))).toBe(true)
  return resumed
}

it('writes a thread on a cold SM resume using restored room state while replay ping is unanswered', async () => {
  const resumed = await coldResume(true)
  expect(blocker()).toBeNull()
  const iqCount = resumed.iqCaller.request.mock.calls.length
  const onAccepted = vi.fn()
  const accepted = sendThread().then(onAccepted)
  const [wire] = threadWrites(resumed)
  expect(threadWrites(resumed)).toHaveLength(1)
  expect(wire.attrs).toMatchObject({ to: roomJid, type: 'groupchat' })
  expect(wire.getChildText('thread')).toBe('example-thread')
  expect(wire.getChildText('body')).toBe('Thread reply')
  expect(resumed.iqCaller.request.mock.calls).toHaveLength(iqCount)
  expect(resumed.iqCaller.request.mock.calls.some(([iq]) => isRoomDisco(iq))).toBe(false)
  expect(resumed.send.mock.calls.some(([stanza]) => isRoomJoin(stanza))).toBe(false)
  const echo = (from: string) => xml('message', { type: 'groupchat', from, id: wire.attrs.id }, ...wire.children)
  resumed._emit('stanza', echo(`${roomJid}/Bob`))
  await Promise.resolve()
  expect(onAccepted).not.toHaveBeenCalled()
  resumed._emit('stanza', echo(occupantJid))
  await accepted
  expect(onAccepted).toHaveBeenCalledExactlyOnceWith(wire.attrs.id)

  const denied = expect(sendThread()).rejects.toThrow('Room rejected the thread message')
  const [, second] = threadWrites(resumed)
  resumed._emit('stanza', xml('message', { type: 'error', from: roomJid, id: second.attrs.id },
    xml('error', { type: 'auth' }, xml('forbidden', { xmlns: 'urn:ietf:params:xml:ns:xmpp-stanzas' }))))
  await denied
  expect(threadWrites(resumed)).toHaveLength(2)
})

it('does not write from the first resumed online callback before strict policy is installed', async () => {
  let early: Promise<unknown> | undefined
  const resumed = await coldResume(true, current => {
    current.subscribe('connection:status', ({ status }) => {
      if (status === 'online' && !early) early = expect(sendThread()).rejects.toThrow('joined MUC')
    })
    current.subscribe('e2ee:manager-ready', () => { current.e2ee?.setSendPolicy('strict') })
  })
  expect(early).toBeDefined()
  await early
  expect(blocker()).toBe('strictEncryption')
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(resumed)).toHaveLength(0)
})

it('does not send on resume when the restored room is not joined', async () => {
  const resumed = await coldResume(false)
  expect(blocker()).toBe('notJoined')
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(resumed)).toHaveLength(0)
})

it('blocks new thread writes immediately while an ordinary leave write is pending', async () => {
  const original = await connectAndJoin()
  let finishLeave!: () => void
  original.send.mockImplementation((stanza: Element) => stanza.is('presence') && stanza.attrs.type === 'unavailable'
    ? new Promise<void>(resolve => { finishLeave = resolve }) : Promise.resolve())
  const inFlight = expect(sendThread()).rejects.toBeInstanceOf(RoomThreadSendUnconfirmedError)
  const [oldWire] = threadWrites(original)
  const leaving = client.rooms.leaveRoom(roomJid)
  expect(original.send).toHaveBeenCalledWith(expect.objectContaining({ attrs: { to: occupantJid, type: 'unavailable' } }))
  expect(roomStore.getState().getRoom(roomJid)).toMatchObject({ joined: true, selfOccupant: { role: 'moderator' } })
  original._emit('stanza', selfPresence('away'))
  original._emit('stanza', xml('message', { type: 'groupchat', from: occupantJid, id: oldWire.attrs.id }, ...oldWire.children))
  await inFlight
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(original)).toHaveLength(1)
  finishLeave()
  await leaving
  expect(blocker()).toBe('notJoined')
  expect(roomStore.getState().getRoom(roomJid)?.selfOccupant?.role).toBe('moderator')
})

it('keeps normal membership and can send again after a definite leave-write refusal', async () => {
  const socket = await connectAndJoin()
  socket.send.mockImplementationOnce(() => Promise.reject(new Error('Leave not written')))
  await expect(client.rooms.leaveRoom(roomJid)).rejects.toThrow('Leave not written')
  expect(roomStore.getState().getRoom(roomJid)?.joined).toBe(true)
  expect(blocker()).toBeNull()
  const sent = sendThread()
  const [wire] = threadWrites(socket)
  socket._emit('stanza', xml('message', { type: 'groupchat', from: occupantJid, id: wire.attrs.id }, ...wire.children))
  await expect(sent).resolves.toBe(wire.attrs.id)
})

it('sends when the bound account canonicalizes login case', async () => {
  const socket = await connectAndJoin('Alice@Example.Test')
  const sent = sendThread()
  const [wire] = threadWrites(socket)
  socket._emit('stanza', xml('message', { type: 'groupchat', from: occupantJid, id: wire.attrs.id }, ...wire.children))
  await expect(sent).resolves.toBe(wire.attrs.id)
})

it('interrupts an in-flight send and makes no new write after transport loss', async () => {
  const socket = await connectAndJoin()
  const pending = expect(sendThread()).rejects.toBeInstanceOf(RoomThreadSendUnconfirmedError)
  socket._emit('disconnect', { clean: false })
  await pending
  expect(connectionStore.getState().status).toBe('reconnecting')
  expect(roomStore.getState().getRoom(roomJid)?.joined).toBe(true)
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(socket)).toHaveLength(1)
})

it('keeps the new join pending when the previous leave echo arrives after the new join write', async () => {
  const socket = await connectAndJoin()
  await client.rooms.leaveRoom(roomJid)
  await client.rooms.joinRoom(roomJid, 'Alice')
  expect(socket.send.mock.calls.filter(([stanza]) => isRoomJoin(stanza))).toHaveLength(2)

  socket._emit('stanza', selfPresence('unavailable'))
  expect(blocker()).toBe('joining')
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(socket)).toHaveLength(0)

  socket._emit('stanza', selfPresence('online'))
  expect(blocker()).toBeNull()
  const sent = sendThread()
  const [wire] = threadWrites(socket)
  socket._emit('stanza', xml('message', { type: 'groupchat', from: occupantJid, id: wire.attrs.id }, ...wire.children))
  await expect(sent).resolves.toBe(wire.attrs.id)
})

it('does not send when the authenticated transport belongs to another account', async () => {
  const socket = await connectAndJoin()
  socket.jid = jid('other@example.test/web')
  await expect(sendThread()).rejects.toThrow('joined MUC')
  expect(threadWrites(socket)).toHaveLength(0)
})
