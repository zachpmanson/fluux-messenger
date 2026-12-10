import { directThreadHeadId, findMessageRowIndex, getResource, getRoomModerationId, makeReadPointer, matchesMessageRowAlias, pointerRowRef, type Message, type MessageRowRef, type ReadPointer, type RoomMessage } from '@fluux/sdk'
import { gapMarkerPositions } from './gapMarkerPositions'
import { isSpamModerated } from '@/utils/spamModeration'
import { messageRowId, messageRowKey, messageRowRefFromRowId } from './messageRowIdentity'

export type ThreadMessage = Message | RoomMessage
export type ThreadProtection = 'cleartext' | 'encrypted'
export type ThreadSelection = { conversationId: string; threadId: string } & (
  { type: 'chat'; protection: ThreadProtection } | { type: 'groupchat' }
)
export type RoomThreadSelection = Extract<ThreadSelection, { type: 'groupchat' }>
export type RoomThreadReplyTarget = { stanzaId: string; from: string }

function directProtection(message: Message): ThreadProtection | undefined {
  if (message.threadMetadataDiscarded || message.threadIsProtected === false || message.unsupportedEncryption ||
      message.contentAvailability?.state === 'waiting' || message.contentAvailability?.state === 'failed' ||
      message.contentAvailability?.state === 'verification') return undefined
  if (!message.securityContext) return message.encryptedPayload || message.threadIsProtected ? undefined : 'cleartext'
  const { trust, authenticatedDevice, failureReason } = message.securityContext
  return !failureReason && trust !== 'rejected' && (trust !== 'untrusted' || authenticatedDevice) ? 'encrypted' : undefined
}

export function directThreadHead(message: ThreadMessage, jid: string): Extract<ThreadSelection, { type: 'chat' }> | undefined {
  if (message.type !== 'chat' || message.conversationId !== jid || message.deliveryError) return undefined
  const protection = directProtection(message)
  const threadId = protection && directThreadHeadId(message)
  return protection && threadId ? { type: 'chat', protection, conversationId: jid, threadId } : undefined
}

export function directThreadKey(selection: Extract<ThreadSelection, { type: 'chat' }>): string {
  return JSON.stringify([selection.protection, selection.threadId])
}

// Count the same distinct rows as the panel, including its inferred head when present.
function threadRowCounter() {
  const rows = new Map<string, Set<string | symbol>>()
  return {
    add(thread: string, row: ThreadMessage) {
      let keys = rows.get(thread)
      if (!keys) rows.set(thread, keys = new Set())
      keys.add(row.id ? messageRowKey(row) ?? row.id : Symbol())
    },
    count(thread: string) { return rows.get(thread)?.size ?? 0 },
  }
}

export function indexDirectThreads(messages: readonly ThreadMessage[], jid: string) {
  const heads = new Map<string, Message | null>()
  const tokens = new Set<string>()
  const rows = threadRowCounter()
  for (const message of messages) {
    if (message.type !== 'chat' || message.conversationId !== jid) continue
    const head = directThreadHead(message, jid)
    if (head) {
      const key = directThreadKey(head)
      heads.set(key, heads.has(key) ? null : message)
    }
    const explicit = explicitThreadSelection(message)
    if (explicit?.type === 'chat') {
      const key = directThreadKey(explicit)
      tokens.add(key)
      rows.add(key, message)
    }
  }
  for (const [key, head] of heads) if (head && tokens.has(key)) rows.add(key, head)
  return { jid, heads, tokens, count: rows.count }
}

function isGroupchatThreadRow(message: RoomMessage) {
  // Corrected room content can change independently of its thread metadata.
  return !message.isPrivate && !message.isEdited && !message.isRetracted
}

export function explicitThreadSelection(message: ThreadMessage): ThreadSelection | undefined {
  if (!message.threadId || message.isRetracted || (message.type === 'groupchat' && !isGroupchatThreadRow(message))) return undefined
  if (message.type === 'groupchat') return { type: 'groupchat', conversationId: message.roomJid, threadId: message.threadId }
  const protection = directProtection(message)
  if (!protection || (protection === 'encrypted' && !message.threadIsProtected)) return undefined
  return { type: 'chat', protection, conversationId: message.conversationId, threadId: message.threadId }
}

export function roomThreadHeadId(message: ThreadMessage, roomJid: string, suppressDelayedHeads: boolean): string | undefined {
  if (message.type !== 'groupchat' || message.roomJid !== roomJid || !isGroupchatThreadRow(message) || message.threadId) return undefined
  // Older MAM rows are delayed, but their room ID and stanza ID don't prove
  // the original stanza was groupchat. In private rooms, don't infer those heads.
  if (suppressDelayedHeads && message.isDelayed) return undefined
  return getRoomModerationId(message)
}

/** Only quote readable room text with a room-assigned wire ID, never a client-ID alias. */
export function roomThreadReplyTarget(message: ThreadMessage, selection: RoomThreadSelection, suppressDelayedHeads: boolean): RoomThreadReplyTarget | undefined {
  if (message.type !== 'groupchat' || message.roomJid !== selection.conversationId || !isGroupchatThreadRow(message) ||
      message.systemEvent || message.deliveryError || isSpamModerated(message) || !message.body.trim() ||
      message.securityContext || message.encryptedPayload || message.unsupportedEncryption ||
      (message.contentAvailability && message.contentAvailability.state !== 'ready') || !getResource(message.from)) return undefined
  const stanzaId = getRoomModerationId(message)
  if (!stanzaId || (message.threadId ?? roomThreadHeadId(message, selection.conversationId, suppressDelayedHeads)) !== selection.threadId) return undefined
  return { stanzaId, from: message.from }
}

export function resolveRoomThreadReply(messages: readonly RoomMessage[], selection: RoomThreadSelection, target: RoomThreadReplyTarget, suppressDelayedHeads: boolean): RoomMessage | undefined {
  let match: RoomMessage | undefined
  for (const message of messages) {
    if (message.roomJid !== selection.conversationId || getRoomModerationId(message) !== target.stanzaId) continue
    // Reject ambiguity even if one of the colliding rows isn't displayed in the thread.
    if (match) return undefined
    match = message
  }
  return match?.from === target.from && roomThreadReplyTarget(match, selection, suppressDelayedHeads) ? match : undefined
}

/** Index the visible timeline, never mutating a head or reaching outside the loaded room. */
export function indexRoomThreads(messages: readonly ThreadMessage[], roomJid: string, suppressDelayedHeads: boolean) {
  const heads = new Map<string, RoomMessage | null>()
  const tokens = new Set<string>()
  const rows = threadRowCounter()
  for (const message of messages) {
    if (message.type !== 'groupchat' || message.roomJid !== roomJid) continue
    const headId = roomThreadHeadId(message, roomJid, suppressDelayedHeads)
    if (headId) heads.set(headId, heads.has(headId) ? null : message)
    const explicit = explicitThreadSelection(message)
    if (explicit) {
      tokens.add(explicit.threadId)
      rows.add(explicit.threadId, message)
    }
  }
  for (const [key, head] of heads) if (head && tokens.has(key)) rows.add(key, head)
  return { heads, tokens, count: rows.count, suppressDelayedHeads }
}

export interface CollapsedThreadTimeline {
  canonicalRows: readonly ThreadMessage[]
  /** Before folding but after ordinary room visibility policy. */
  eligibleRows: readonly ThreadMessage[]
  gapHosts: ReadonlyMap<ThreadMessage, number>
  hiddenRowsKey: string | undefined
  /** Eligible, unprojected tail — arrival detection must not react to folding. */
  arrival: { count: number; rowId: string | undefined; outgoing: boolean }
  /** A canonical handle and exact pane scope, never an alias to the head. */
  hiddenTarget(ref: MessageRowRef, allowWireAlias?: boolean): { selection: ThreadSelection; rowId: string } | undefined
  /** A geometry-only fallback for a saved position whose row is resident but hidden. */
  savedAnchor(rowId: string): string | undefined
}

function eligibleForCollapse(row: ThreadMessage) {
  return !row.isRetracted && !row.deliveryError && !row.unsupportedEncryption &&
    (!row.contentAvailability || row.contentAvailability.state === 'ready') &&
    (row.type === 'chat' || (!row.systemEvent && !isSpamModerated(row)))
}

/** SDK row-lookup ranks, but refuse tied candidates rather than taking the first. */
function uniqueRow<T extends ThreadMessage>(messages: readonly T[], ref: MessageRowRef, allowWireAlias = false): T | undefined {
  const occupantOf = (row: ThreadMessage) => row.type === 'groupchat' ? row.occupantId : undefined
  const direct = messages.filter(row => row.id === ref.id &&
    (!ref.stanzaId || row.stanzaId === ref.stanzaId) && (!ref.originId || row.originId === ref.originId) &&
    (!ref.occupantId || !occupantOf(row) || occupantOf(row) === ref.occupantId))
  const exact = ref.occupantId ? direct.filter(row => occupantOf(row) === ref.occupantId) : []
  const candidates = exact.length ? exact : direct.length ? direct : messages.filter(row => matchesMessageRowAlias(row.localRowRef, ref))
  if (candidates.length) return candidates.length === 1 ? candidates[0] : undefined
  if (!allowWireAlias || ref.occupantId || ref.stanzaId || ref.originId || ref.unconfirmed !== undefined) return undefined
  const wire = messages.filter(row => row.stanzaId === ref.id || row.originId === ref.id)
  return wire.length === 1 ? wire[0] : undefined
}

/** At a shared millisecond only the uniquely named, exact frontier row is safe to fold. */
function exactReadRow<T extends ThreadMessage>(rows: readonly T[], pointer: ReadPointer | undefined): T | undefined {
  if (pointer?.order.role !== 'exact') return undefined
  const row = uniqueRow(rows, pointerRowRef(pointer))
  if (!row || row.timestamp.getTime() !== pointer.order.timestamp) return undefined
  const { tiebreak: saved } = pointer.order
  const current = makeReadPointer(row, row.type === 'chat' ? 'chat' : 'room').order
  if (current.role !== 'exact' || current.tiebreak.id !== saved.id) return undefined
  const key = current.tiebreak
  return (key.kind === 'chat' ? saved.kind === 'chat' : saved.kind === 'room' &&
    key.from === saved.from && key.occupantId === saved.occupantId && key.row === saved.row) ? row : undefined
}

/** Project only already-read replies with a unique, eligible and addressable loaded head. */
export function collapseThreadReplies<T extends ThreadMessage>(
  messages: T[],
  scope: { type: 'groupchat'; jid: string; suppressDelayedHeads: boolean } | { type: 'chat'; jid: string },
  { canonicalRows = messages, readPointer, firstNewRow, gaps }: {
    canonicalRows?: readonly T[]
    readPointer?: ReadPointer
    firstNewRow?: MessageRowRef
    gaps?: readonly { start: number; end?: number }[]
  },
): CollapsedThreadTimeline & { messages: T[] } {
  const heads = scope.type === 'groupchat'
    ? indexRoomThreads(messages, scope.jid, scope.suppressDelayedHeads).heads
    : indexDirectThreads(messages, scope.jid).heads
  const byHandle = new Map<string, T | null>()
  const clientCounts = new Map<string, number>()
  for (const message of messages) {
    const id = messageRowId(message)
    if (id) byHandle.set(id, byHandle.has(id) ? null : message)
    if (message.id) clientCounts.set(message.id, (clientCounts.get(message.id) ?? 0) + 1)
  }
  const readAt = readPointer?.order.timestamp
  const displayOccurrence = (canonical: T | undefined) => {
    const handle = canonical && messageRowId(canonical)
    const row = handle ? byHandle.get(handle) : undefined
    // Ordinary room visibility filtering may clone a row to remove reactions.
    return row && row.from === canonical?.from && row.timestamp.getTime() === canonical.timestamp.getTime() ? row : undefined
  }
  const exactRead = displayOccurrence(exactReadRow(canonicalRows, readPointer))
  const divider = firstNewRow && displayOccurrence(canonicalRows[findMessageRowIndex(canonicalRows, firstNewRow)])
  // Preserve each actionable gap's host even when it is the only row above the gap.
  const gapHosts = gapMarkerPositions([
    { messages: gaps?.length ? [...messages].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime()) : [] },
  ], gaps)
  const hidden = new Map<ThreadMessage, { selection: ThreadSelection; rowId: string }>()
  const timeline = messages.filter(message => {
    if (message === divider || gapHosts.has(message) ||
        (message !== exactRead && !(readAt !== undefined && message.timestamp.getTime() < readAt))) return true
    const selection = explicitThreadSelection(message)
    // The static pane does not offer poll voting or closing. Keep the interactive poll in the live list.
    if (!selection || selection.type !== scope.type || selection.conversationId !== scope.jid ||
        message.poll || !eligibleForCollapse(message)) return true
    const head = heads.get(selection.type === 'chat' ? directThreadKey(selection) : selection.threadId)
    const rowId = messageRowId(message)
    const headId = head && messageRowId(head)
    if (!rowId || byHandle.get(rowId) !== message || !head || !headId || byHandle.get(headId) !== head ||
        !eligibleForCollapse(head)) return true
    const ref = messageRowRefFromRowId(rowId)
    if (!ref.occupantId && !ref.stanzaId && !ref.originId && clientCounts.get(ref.id) !== 1) return true
    hidden.set(message, { selection, rowId })
    return false
  })
  const tail = messages.at(-1)
  return {
    canonicalRows,
    eligibleRows: messages,
    gapHosts,
    hiddenRowsKey: hidden.size ? JSON.stringify([...hidden.values()].map(entry => entry.rowId)) : undefined,
    arrival: { count: messages.length, rowId: tail && messageRowId(tail), outgoing: tail?.isOutgoing ?? false },
    messages: hidden.size ? timeline : messages,
    hiddenTarget(ref, allowWireAlias) {
      const row = hidden.size ? displayOccurrence(uniqueRow(canonicalRows, ref, allowWireAlias)) : undefined
      return row && hidden.get(row)
    },
    savedAnchor(rowId) {
      const row = hidden.size ? displayOccurrence(uniqueRow(canonicalRows, messageRowRefFromRowId(rowId))) : undefined
      if (!row || !hidden.has(row)) return undefined
      const index = messages.indexOf(row)
      // Pick the closest surviving predecessor (or the first survivor), never a thread-head alias.
      for (let i = index - 1; i >= 0; i--) {
        if (!hidden.has(messages[i])) return messageRowId(messages[i])
      }
      return timeline[0] && messageRowId(timeline[0])
    },
  }
}

export function loadedThreadMessages(messages: readonly ThreadMessage[], selection: ThreadSelection, head?: ThreadMessage | null) {
  const thread = messages.filter(message => {
    const candidate = explicitThreadSelection(message)
    return candidate?.type === selection.type && candidate.threadId === selection.threadId &&
      candidate.conversationId === selection.conversationId &&
      (candidate.type !== 'chat' || (selection.type === 'chat' && candidate.protection === selection.protection))
  })
  return head ? [head, ...thread] : thread
}
