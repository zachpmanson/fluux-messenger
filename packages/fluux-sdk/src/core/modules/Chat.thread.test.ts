import { describe, expect, it, vi } from 'vitest'
import { parse } from 'ltx'
import { Chat } from './Chat'
import { MAM } from './MAM'
import type { ModuleDependencies } from './BaseModule'
import { createMockPresenceReader, createMockRoom, createMockStores } from '../test-utils'
import { NS_FALLBACK, NS_REPLY } from '../namespaces'
import type { Room } from '../types'

const roomJid = 'team@conference.example.org'

function harness(fields: Partial<Room> = {}) {
  const stores = createMockStores()
  const room = { ...createMockRoom(roomJid, { joined: true, nickname: 'Alice' }), ...fields }
  stores.room.getRoom = vi.fn(jid => jid === roomJid ? room : undefined)
  const deps: ModuleDependencies = {
    stores, presence: createMockPresenceReader(),
    getCurrentJid: () => 'alice@example.org/web', getXmpp: () => null,
    sendStanza: vi.fn(), sendIQ: vi.fn(), emit: vi.fn(), emitSDK: vi.fn(),
  }
  return { chat: new Chat(deps, new MAM(deps)), send: vi.mocked(deps.sendStanza), emit: vi.mocked(deps.emitSDK) }
}

const token = ' Head&Room <ID> '

describe('public groupchat threads', () => {
  it('puts the exact token on a new groupchat message without reply/fallback and reads its own echo', async () => {
    const h = harness()
    const id = await h.chat.sendMessage(roomJid, 'New text', { threadId: token })
    expect(h.send).toHaveBeenCalledTimes(1)
    const stanza = parse(h.send.mock.calls[0][0].toString())
    expect(stanza.attrs).toMatchObject({ to: roomJid, type: 'groupchat', id })
    expect(stanza.getChildText('thread')).toBe(token)
    expect(stanza.getChild('thread')?.attrs).toEqual({})
    expect(stanza.getChildText('body')).toBe('New text')
    for (const child of ['reply', 'fallback', 'replace']) expect(stanza.getChild(child)).toBeUndefined()

    stanza.attrs.from = `${roomJid}/Alice`
    stanza.attrs.to = 'alice@example.org/web'
    h.chat.handle(stanza)
    expect(h.emit).toHaveBeenCalledWith('room:message', expect.objectContaining({
      roomJid, message: expect.objectContaining({ id, threadId: token, body: 'New text', isOutgoing: true }),
    }))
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

  it.each([{ joined: false }, { isPrivate: true }, { isIrcGateway: true }])('does not send in unsupported rooms (%j)', async fields => {
    const h = harness(fields)
    await expect(h.chat.sendMessage(roomJid, 'New text', { threadId: token })).rejects.toThrow()
    expect(h.send).not.toHaveBeenCalled()
  })
})
