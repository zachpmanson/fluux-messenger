import type { Message } from '../../core/types/chat'
import { CHAT_SCOPE, identityKeys, sameChatMessage } from '../../utils/messageIdentity'
import { buildMessageIdentityIndex, findMessagesSharingIdentity } from './messageArrayUtils'

const getKeys = (row: Message) => identityKeys(CHAT_SCOPE, row)

function sameOccurrence(a: Message, b: Message): boolean {
  return a.conversationId === b.conversationId && a.from === b.from && sameChatMessage(a, b) &&
    !(a.ownArchiveBy && a.ownArchiveBy === b.ownArchiveBy && a.ownArchiveId && b.ownArchiveId && a.ownArchiveId !== b.ownArchiveId)
}

/** Keep explicit refusal only, independently of which copy supplies the body or archive ID. */
export function reconcileChatThreadRefusals<T extends Message>(resident: T[], incoming: readonly T[]): T[] {
  if (resident.length === 0 || !incoming.some(row => row.threadMetadataDiscarded)) return resident
  const residentIndex = buildMessageIdentityIndex(resident, getKeys)
  const incomingIndex = buildMessageIdentityIndex(incoming, getKeys)
  const refused = new Set<T>()

  for (const donor of incoming) {
    if (!donor.threadMetadataDiscarded) continue
    // Use the original identity on both sides: a backfill must not make a
    // reused client ID look unambiguous after the fact.
    const matches = findMessagesSharingIdentity<T>(resident, donor, getKeys, residentIndex)
      .filter(row => sameOccurrence(row, donor))
    if (matches.length !== 1) continue
    const held = matches[0]
    if (held.threadMetadataDiscarded && held.threadId === undefined && held.threadIsProtected === undefined) continue
    // An ID-less resident may also match a different occurrence in this page.
    if (findMessagesSharingIdentity(incoming, held, getKeys, incomingIndex)
      .some(row => sameOccurrence(held, row) && !sameOccurrence(donor, row))) continue
    refused.add(held)
  }

  return refused.size === 0 ? resident : resident.map<T>(row => refused.has(row)
    ? { ...row, threadId: undefined, threadIsProtected: undefined, threadMetadataDiscarded: true }
    : row)
}
