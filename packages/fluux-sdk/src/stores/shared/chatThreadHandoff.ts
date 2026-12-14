import type { Message } from '../../core/types/chat'
import { CHAT_SCOPE, canonicalKey, chatArchivePair, identityKeys, sameChatMessage, type IdentityFields } from '../../utils/messageIdentity'
import { buildMessageIdentityIndex, findMessagesSharingIdentity, nextPositionSharingIdentity } from './messageArrayUtils'

type ThreadIdentity = Pick<IdentityFields, 'from' | 'id' | 'stanzaId' | 'originId' | 'occupantId'> &
  Pick<Message, 'conversationId' | 'ownArchiveBy' | 'ownArchiveId'>

/** Local to DM history/handoff; legacy aliases elsewhere keep their spelling and scope. */
export function chatThreadHistoryKeys(row: ThreadIdentity): string[] {
  const keys = identityKeys(CHAT_SCOPE, row)
  const archive = chatArchivePair(row)
  if (archive) keys.unshift(`archive\u0000${JSON.stringify([row.conversationId, row.from, archive.by, archive.id])}`)
  return keys
}

/** Two complete pairs decide the match; otherwise the caller's legacy rules still apply. */
export function verifiedChatThreadArchiveMatch(a: ThreadIdentity, b: ThreadIdentity): boolean | undefined {
  const pairA = chatArchivePair(a)
  const pairB = chatArchivePair(b)
  return pairA && pairB ? a.conversationId === b.conversationId && a.from === b.from &&
    pairA.id === pairB.id && pairA.by === pairB.by : undefined
}

export function sameChatThreadOccurrence(a: ThreadIdentity, b: ThreadIdentity): boolean {
  if (a.conversationId !== b.conversationId || a.from !== b.from) return false
  // The account archive pair, when known on both copies, decides before legacy aliases.
  return verifiedChatThreadArchiveMatch(a, b) ?? (sameChatMessage(a, b) &&
    !(a.ownArchiveId && b.ownArchiveId && a.ownArchiveId !== b.ownArchiveId))
}

function snapshotIdentity({ id, from, conversationId, stanzaId, originId, occupantId, ownArchiveId, ownArchiveBy }: ThreadIdentity): ThreadIdentity {
  return { id, from, conversationId, stanzaId, originId, occupantId, ownArchiveId, ownArchiveBy }
}

// History reconciliation can borrow an archive alias (or a refusal) while
// resolving content. Neither the borrowed alias nor an unproven refusal may
// authorize a handoff. Keep this evidence local, off the message/cache schema.
const historyEvidence = new WeakMap<Message, {
  original: ThreadIdentity
  witnesses: readonly ThreadIdentity[] | null
  rejectedProjection: boolean
}>()

/** An empty witness list means the refusal arrived already marked. */
export function recordChatThreadHistoryEvidence(
  row: Message, original: ThreadIdentity, witnesses: readonly ThreadIdentity[] | null, rejectedProjection: boolean,
): void {
  historyEvidence.set(row, { original: snapshotIdentity(original), witnesses: witnesses?.map(snapshotIdentity) ?? null, rejectedProjection })
}

export function rejectedChatThreadProjection(row: Message): boolean {
  return historyEvidence.get(row)?.rejectedProjection === true
}

/** Require the original canonical archive occurrence, never a fallback-only candidate. */
export function sameCanonicalChatThreadOccurrence(original: ThreadIdentity, candidate: ThreadIdentity): boolean {
  if (!sameChatThreadOccurrence(original, candidate)) return false
  return verifiedChatThreadArchiveMatch(original, candidate) ?? (
    !!(original.stanzaId || original.originId) && canonicalKey(CHAT_SCOPE, original) === canonicalKey(CHAT_SCOPE, candidate)
  )
}

export function matchesChatThreadHistoryBoundary(row: Message, candidate: ThreadIdentity): boolean {
  const evidence = historyEvidence.get(row)
  return !evidence?.rejectedProjection || sameCanonicalChatThreadOccurrence(evidence.original, candidate)
}

export function retainChatThreadHistoryEvidence(from: Message, to: Message): void {
  const evidence = historyEvidence.get(from)
  if (evidence && from !== to) historyEvidence.set(to, evidence)
}

/** Keep explicit refusal only, independently of which copy supplies the body or archive ID. */
export function reconcileChatThreadRefusals<T extends Message>(resident: T[], incoming: readonly T[]): T[] {
  if (resident.length === 0 || !incoming.some(row => row.threadMetadataDiscarded)) return resident
  const residentIndex = buildMessageIdentityIndex(resident, chatThreadHistoryKeys)
  const originals = incoming.map(row => historyEvidence.get(row)?.original ?? row)
  const incomingIndex = buildMessageIdentityIndex(originals, chatThreadHistoryKeys)
  const refused = new Set<T>()

  for (const [i, row] of incoming.entries()) {
    const witnesses = historyEvidence.get(row)?.witnesses
    if (!row.threadMetadataDiscarded || witnesses === null) continue
    const donor = originals[i]
    const keys = chatThreadHistoryKeys(donor)
    let held: T | undefined
    for (let at = nextPositionSharingIdentity(residentIndex, keys, -1); at !== -1;
      at = nextPositionSharingIdentity(residentIndex, keys, at)) {
      const candidate = resident[at]
      if (!sameChatThreadOccurrence(candidate, donor)) continue
      if (held) { held = undefined; break }
      held = candidate
    }
    if (!held) continue
    if (witnesses?.some(witness => !sameChatThreadOccurrence(held, witness))) continue
    if (held.threadMetadataDiscarded && held.threadId === undefined && held.threadIsProtected === undefined) continue
    // An ID-less resident may also match a different occurrence in this page.
    if (findMessagesSharingIdentity(originals, held, chatThreadHistoryKeys, incomingIndex)
      .some(row => sameChatThreadOccurrence(held, row) && !sameChatThreadOccurrence(donor, row))) continue
    refused.add(held)
  }

  return refused.size === 0 ? resident : resident.map<T>(row => refused.has(row)
    ? { ...row, threadId: undefined, threadIsProtected: undefined, threadMetadataDiscarded: true }
    : row)
}
