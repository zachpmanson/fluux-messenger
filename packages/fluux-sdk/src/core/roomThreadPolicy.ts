import type { Element } from '@xmpp/client'
import type { Room, RoomMessage } from './types'

/** Whether the joined room permits the SDK's plaintext-only thread composer. */
export function canSendRoomThread(room: Room | undefined): boolean {
  const role = room?.selfOccupant?.role
  return !!room?.joined && !room.isJoining && room.threadPublicConfirmed === true &&
    !room.isPrivate && !room.isIrcGateway && !room.hasEncryptedRoomTraffic &&
    (role === 'participant' || role === 'moderator')
}

export function isEncryptedPublicRoomRow(row: Partial<RoomMessage>): boolean {
  return !row.isPrivate && !!(row.securityContext || row.encryptedPayload || row.unsupportedEncryption || row.contentAvailability)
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
