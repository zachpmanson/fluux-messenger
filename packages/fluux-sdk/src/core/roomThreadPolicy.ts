import type { Element } from '@xmpp/client'
import type { E2EEManager } from './e2ee/E2EEManager'
import type { Room, RoomMessage, RoomRole } from './types'

export type RoomThreadSendBlockReason =
  | 'joining'
  | 'notJoined'
  | 'encryptedTraffic'
  | 'roleUnconfirmed'
  | 'roleCannotSend'
  | 'strictEncryption'
  | 'roomEncryptionPinned'

type SendPolicyReader = Pick<E2EEManager, 'getSendPolicy' | 'getPinnedStrategy'> | null | undefined

/** First blocker for a plaintext room thread send. Pass a confirmed self role, not the room's cached role. */
export function getRoomThreadSendBlockReason(room: Room | undefined, manager: SendPolicyReader, role?: RoomRole): RoomThreadSendBlockReason | null {
  if (room?.isJoining) return 'joining'
  if (!room?.joined) return 'notJoined'
  if (room.hasEncryptedRoomTraffic) return 'encryptedTraffic'
  if (!role) return 'roleUnconfirmed'
  if (role !== 'participant' && role !== 'moderator') return 'roleCannotSend'
  if (manager) {
    if (manager.getSendPolicy() === 'strict') return 'strictEncryption'
    if (manager.getPinnedStrategy({ kind: 'muc', room: room.jid, participants: [] }) !== null) return 'roomEncryptionPinned'
  }
  return null
}

/** Whether the joined room permits the SDK's plaintext-only thread composer. */
export function canSendRoomThread(room: Room | undefined, manager: SendPolicyReader, role?: RoomRole): boolean {
  return getRoomThreadSendBlockReason(room, manager, role) === null
}

export function isEncryptedGroupchatRow(row: RoomMessage): boolean {
  // The row's isPrivate denotes a whisper; the room's access flags do not.
  return row.type === 'groupchat' && !row.isPrivate &&
    !!(row.securityContext || row.encryptedPayload || row.unsupportedEncryption || row.contentAvailability)
}

// Recognize common wire envelopes even before their plugins are registered.
export function hasKnownRoomEncryptionEnvelope(stanza: Element): boolean {
  return !!(stanza.getChild('encrypted', 'urn:xmpp:omemo:2') || stanza.getChild('encrypted', 'urn:xmpp:omemo:1') ||
    stanza.getChild('encrypted', 'eu.siacs.conversations.axolotl') || stanza.getChild('openpgp', 'urn:xmpp:openpgp:0') ||
    stanza.getChild('x', 'jabber:x:encrypted'))
}

/** The write may have reached the room, but no matching acceptance was observed. */
export class RoomThreadSendUnconfirmedError extends Error {
  constructor() {
    super('Room thread send was not confirmed')
    this.name = 'RoomThreadSendUnconfirmedError'
  }
}
