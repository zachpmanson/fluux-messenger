import type { Element } from '@xmpp/client'
import type { E2EEManager } from './e2ee/E2EEManager'
import type { Room, RoomMessage } from './types'

/** Whether the joined room permits the SDK's plaintext-only thread composer. */
export function canSendRoomThread(
  room: Room | undefined,
  manager: Pick<E2EEManager, 'getSendPolicy' | 'getPinnedStrategy'> | null | undefined,
): boolean {
  const role = room?.selfOccupant?.role
  return !!room?.joined && !room.isJoining && room.threadMucConfirmed === true &&
    !room.isIrcGateway && !room.hasEncryptedRoomTraffic &&
    (role === 'participant' || role === 'moderator') &&
    (!manager || (manager.getSendPolicy() !== 'strict' &&
      manager.getPinnedStrategy({ kind: 'muc', room: room.jid, participants: [] }) === null))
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
