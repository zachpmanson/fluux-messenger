import { directThreadHeadId, getBareJid, getResource, getRoomModerationId, hasFloorResolutionEvidence, isAfterBoundary, isAhead, makeReadPointer, matchesMessageRowAlias, pointerRowRef, type BaseMessage, type Message, type MessageRowRef, type PointerOrder, type ReadPointer, type RoomMessage } from '@fluux/sdk'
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

const participantPreviewLimit = 3
const footerThreadLimit = 5

// Index distinct loaded rows and authors together. Only the avatar preview is capped.
function threadRows<T extends ThreadMessage, P>(participantOf: (row: T) => { key: string; author: P } | undefined) {
  const threads = new Map<string, {
    rows: Set<string | symbol>
    authors: Map<string, P>
    preview: { key: string; author: P }[]
  }>()
  return {
    add(thread: string, row: T, head = false) {
      let entry = threads.get(thread)
      if (!entry) threads.set(thread, entry = { rows: new Set(), authors: new Map(), preview: [] })
      entry.rows.add(row.id ? messageRowKey(row) ?? row.id : Symbol())
      const participant = !row.deliveryError && !isSpamModerated(row) ? participantOf(row) : undefined
      if (!participant) return
      const { key, author } = participant
      const isNew = !entry.authors.has(key)
      if (isNew || head) entry.authors.set(key, author)
      if (head) {
        // Like the panel, lead with its inferred head if there is one.
        entry.preview = [participant, ...entry.preview.filter(item => item.key !== key)].slice(0, participantPreviewLimit)
      } else if (isNew && entry.preview.length < participantPreviewLimit) {
        entry.preview.push(participant)
      }
    },
    count(thread: string) { return threads.get(thread)?.rows.size ?? 0 },
    participants(thread: string) {
      const entry = threads.get(thread)
      return entry && {
        authors: entry.authors as ReadonlyMap<string, P>,
        count: entry.authors.size,
        preview: entry.preview as readonly { key: string; author: P }[],
      }
    },
  }
}

export function indexDirectThreads(messages: readonly ThreadMessage[], jid: string) {
  const heads = new Map<string, Message | null>()
  const tokens = new Set<string>()
  const rows = threadRows((message: Message) => {
    // Never resolve an arbitrary sender advertised on a row. A 1:1 has only these two sides.
    const author = message.isOutgoing ? 'self' : getBareJid(message.from) === jid ? 'peer' : undefined
    return author && { key: author, author } as const
  })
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
  for (const [key, head] of heads) if (head && tokens.has(key)) rows.add(key, head, true)
  return { jid, heads, tokens, count: rows.count, participants: rows.participants }
}

function isGroupchatThreadRow(message: RoomMessage) {
  return !message.isPrivate && !message.isRetracted
}

export function explicitThreadSelection(message: ThreadMessage): ThreadSelection | undefined {
  if (!message.threadId || message.isRetracted || (message.type === 'groupchat' && !isGroupchatThreadRow(message))) return undefined
  // Verified room corrections update the original row without supplying its thread token.
  if (message.type === 'groupchat') return { type: 'groupchat', conversationId: message.roomJid, threadId: message.threadId }
  const protection = directProtection(message)
  if (!protection || (protection === 'encrypted' && !message.threadIsProtected)) return undefined
  return { type: 'chat', protection, conversationId: message.conversationId, threadId: message.threadId }
}

export function roomThreadHeadId(message: ThreadMessage, roomJid: string, suppressDelayedHeads: boolean): string | undefined {
  if (message.type !== 'groupchat' || message.roomJid !== roomJid || !isGroupchatThreadRow(message) || message.isEdited || message.threadId) return undefined
  // Older MAM rows are delayed, but their room ID and stanza ID don't prove
  // the original stanza was groupchat. In private rooms, don't infer those heads.
  if (suppressDelayedHeads && message.isDelayed) return undefined
  return getRoomModerationId(message)
}

/** Only quote readable room text with a room-assigned wire ID, never a client-ID alias. */
export function roomThreadReplyTarget(message: ThreadMessage, selection: RoomThreadSelection, suppressDelayedHeads: boolean): RoomThreadReplyTarget | undefined {
  if (message.type !== 'groupchat' || message.roomJid !== selection.conversationId || !isGroupchatThreadRow(message) || message.isEdited ||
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
  const rows = threadRows((message: RoomMessage) => {
    if (message.systemEvent || !message.nick) return undefined
    const { nick, occupantId } = message
    // Prefer XEP-0421 even for apparent self messages: archived ownership can
    // be inferred from a recycled nickname. Never correlate with a real JID.
    const key = occupantId ? `id:${occupantId}` : `nick:${nick}`
    return { key, author: { nick, occupantId } }
  })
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
  for (const [key, head] of heads) if (head && tokens.has(key)) rows.add(key, head, true)
  return { heads, tokens, count: rows.count, participants: rows.participants, suppressDelayedHeads }
}

type ThreadReadState = { readPointer?: ReadPointer; historyFloor?: Date }

function readBoundary(readPointer: ReadPointer | undefined, historyFloor: Date | undefined): PointerOrder | undefined {
  // The SDK counts at-or-after a history watermark, but a real pointer takes precedence.
  return readPointer?.order ?? (historyFloor && { role: 'floor', timestamp: historyFloor.getTime() })
}

export interface CollapsedThreadTimeline {
  canonicalRows: readonly ThreadMessage[]
  /** Before folding but after ordinary room visibility policy. */
  eligibleRows: readonly ThreadMessage[]
  gapHosts: ReadonlyMap<BaseMessage, readonly number[]>
  trailingGaps: readonly number[]
  /** All folded threads, newest reply first. Apply the footer cap only after unread priority. */
  openers: ReadonlyMap<string, ThreadSelection>
  /** Don't advance a cumulative main-list read position across an unseen folded reply. */
  canReportSeen(ref: MessageRowRef, readState?: ThreadReadState, measuredTail?: boolean): boolean
  /** The furthest witnessed pane row that doesn't overtake any other unread row. */
  paneReadTarget(selection: ThreadSelection, visibleIds: readonly string[], readState?: ThreadReadState): string | undefined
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

/** One pass over visible resident rows, shared by all indicators in the conversation. */
export function unreadThreadKeys(
  messages: readonly ThreadMessage[] | undefined,
  scope: { type: ThreadSelection['type']; jid: string },
  readPosition: PointerOrder | Date | undefined,
): ReadonlySet<string> | undefined {
  const boundary = readPosition instanceof Date ? readBoundary(undefined, readPosition) : readPosition
  if (!messages || !boundary) return undefined
  const unread = new Set<string>()
  const kind = scope.type === 'chat' ? 'chat' : 'room'
  for (const row of messages) {
    // A root is not an explicit reply; ignored rows are already filtered by the view.
    if (!row.threadId || row.type !== scope.type || row.isOutgoing || !eligibleForCollapse(row)) continue
    if (row.type === 'chat' && getBareJid(row.from) !== scope.jid) continue
    const selection = explicitThreadSelection(row)
    if (!selection || selection.conversationId !== scope.jid) continue
    const key = selection.type === 'chat' ? directThreadKey(selection) : selection.threadId
    if (unread.has(key)) continue
    const order = makeReadPointer(row, kind).order
    if (order.role === 'exact' && isAfterBoundary(order, boundary)) unread.add(key)
  }
  return unread.size ? unread : undefined
}

/** The footer and folding share one definition of an eligible reply. */
export function threadOpeners<T extends ThreadMessage>(
  messages: readonly T[],
  scope: { type: ThreadSelection['type']; jid: string },
  onReply?: (message: T, selection: ThreadSelection) => void,
) {
  const latestReplies = new Map<string, { selection: ThreadSelection; timestamp: number }>()
  for (const message of messages) {
    const selection = explicitThreadSelection(message)
    if (!selection || selection.type !== scope.type || selection.conversationId !== scope.jid || !eligibleForCollapse(message)) continue
    const key = selection.type === 'chat' ? directThreadKey(selection) : selection.threadId
    const time = message.timestamp.getTime()
    const timestamp = Number.isFinite(time) ? time : -Infinity
    const latest = latestReplies.get(key)
    if (!latest || timestamp > latest.timestamp) latestReplies.set(key, { selection, timestamp })
    onReply?.(message, selection)
  }
  return new Map([...latestReplies]
    .sort(([aKey, a], [bKey, b]) => b.timestamp - a.timestamp || (aKey < bKey ? -1 : aKey > bKey ? 1 : 0))
    .map(([key, { selection }]) => [key, selection]))
}

/** Keep recency within both groups without changing the timeline when the read pointer moves. */
export function footerThreadOpeners(openers: ReadonlyMap<string, ThreadSelection>, unread?: ReadonlySet<string>) {
  const first: [string, ThreadSelection][] = []
  const rest: [string, ThreadSelection][] = []
  for (const entry of openers) {
    if (unread?.has(entry[0])) first.push(entry)
    else if (rest.length < footerThreadLimit) rest.push(entry)
    if (first.length === footerThreadLimit || (!unread?.size && rest.length === footerThreadLimit)) break
  }
  return first.concat(rest.slice(0, footerThreadLimit - first.length))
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

/** Fold explicit replies immediately; only a corroborated head keeps its body in the list. */
export function collapseThreadReplies<T extends ThreadMessage>(
  messages: T[],
  scope: { type: 'groupchat'; jid: string; suppressDelayedHeads: boolean } | { type: 'chat'; jid: string },
  { canonicalRows = messages, gaps }: {
    canonicalRows?: readonly T[]
    gaps?: readonly { start: number; end?: number }[]
  } = {},
): CollapsedThreadTimeline & { messages: T[] } {
  const byHandle = new Map<string, T | null>()
  const clientCounts = new Map<string, number>()
  for (const message of messages) {
    const id = messageRowId(message)
    if (id) byHandle.set(id, byHandle.has(id) ? null : message)
    if (message.id) clientCounts.set(message.id, (clientCounts.get(message.id) ?? 0) + 1)
  }
  const displayOccurrence = (canonical: T | undefined) => {
    const handle = canonical && messageRowId(canonical)
    const row = handle ? byHandle.get(handle) : undefined
    // Ordinary room visibility filtering may clone a row to remove reactions.
    return row && row.from === canonical?.from && row.timestamp.getTime() === canonical.timestamp.getTime() ? row : undefined
  }
  const hidden = new Map<T, { selection: ThreadSelection; rowId: string | undefined }>()
  const openers = threadOpeners(messages, scope, (message, selection) => {
    let rowId = messageRowId(message)
    if (rowId) {
      const ref = messageRowRefFromRowId(rowId)
      if (byHandle.get(rowId) !== message ||
          (!ref.occupantId && !ref.stanzaId && !ref.originId && clientCounts.get(ref.id) !== 1)) rowId = undefined
    }
    hidden.set(message, { selection, rowId })
  })
  const timeline = hidden.size ? messages.filter(message => !hidden.has(message)) : messages
  // Keep the unprojected window's gap actions, not the folded hosts' bodies.
  const gapHosts = new Map<T, readonly number[]>()
  let trailingGaps: number[] = []
  if (gaps?.length) {
    const ordered = [...messages].sort((a, b) => +a.timestamp - +b.timestamp)
    const canonicalHosts = gapMarkerPositions([{ messages: ordered }], gaps)
    for (const row of ordered) {
      const start = canonicalHosts.get(row)
      if (start !== undefined) trailingGaps.push(start)
      if (trailingGaps.length && !hidden.has(row)) {
        gapHosts.set(row, trailingGaps)
        trailingGaps = []
      }
    }
  }
  const hiddenIncoming = [...hidden.keys()].filter(row => !row.isOutgoing)
  const kind = scope.type === 'chat' ? 'chat' : 'room'
  // Use the SDK's counting boundary, not the pointer-advance comparator:
  // ambiguous occupant/archive order at a shared millisecond may still be unread.
  const isUnread = (row: T, boundary: PointerOrder | undefined) => {
    const order = makeReadPointer(row, kind).order
    return !boundary || order.role !== 'exact' || isAfterBoundary(order, boundary)
  }
  const tail = messages.at(-1)
  return {
    canonicalRows,
    eligibleRows: messages,
    gapHosts,
    trailingGaps,
    openers,
    hiddenRowsKey: hidden.size ? JSON.stringify([...hidden.keys()].map(row => messageRowId(row))) : undefined,
    canReportSeen(ref, { readPointer, historyFloor } = {}, measuredTail) {
      if (!hidden.size) return true
      const row = displayOccurrence(uniqueRow(canonicalRows, ref))
      if (!row || hidden.has(row)) return false
      if (!hiddenIncoming.length) return true
      const boundary = readBoundary(readPointer, historyFloor)
      const seen = makeReadPointer(row, kind).order
      return !hiddenIncoming.some(reply => isUnread(reply, boundary) && (measuredTail || !isUnread(reply, seen)))
    },
    paneReadTarget(selection, visibleIds, { readPointer, historyFloor } = {}) {
      if (!visibleIds.length || !hiddenIncoming.length) return undefined
      const visible = new Set(visibleIds)
      const witness = (displayed: T) => {
        const folded = hidden.get(displayed)
        if (!folded?.rowId || !visible.has(folded.rowId) ||
            folded.selection.type !== selection.type || folded.selection.conversationId !== selection.conversationId ||
            folded.selection.threadId !== selection.threadId ||
            (folded.selection.type === 'chat' && (selection.type !== 'chat' || folded.selection.protection !== selection.protection))) return undefined
        const row = uniqueRow(canonicalRows, messageRowRefFromRowId(folded.rowId))
        return row && displayOccurrence(row) === displayed ? { row, rowId: folded.rowId } : undefined
      }
      // Refining a floor at its own millisecond doesn't consume a new row.
      // Try that witness before treating same-ms predecessors as unread obstacles.
      if (readPointer?.order.role === 'floor') {
        const named = uniqueRow(canonicalRows, pointerRowRef(readPointer))
        const displayed = named && displayOccurrence(named)
        const proof = displayed && witness(displayed)
        if (proof && proof.row === named && +proof.row.timestamp === readPointer.order.timestamp &&
            hasFloorResolutionEvidence(readPointer, canonicalRows, canonicalRows.indexOf(proof.row), kind)) return proof.rowId
      }
      let last: string | undefined
      let boundary = readBoundary(readPointer, historyFloor)
      for (const displayed of messages) {
        if (displayed.isOutgoing || !isUnread(displayed, boundary)) continue
        // Respect ordinary ignore/spam filtering. The pane is still a sparse
        // view: it doesn't witness other eligible rows or an unviewed reply.
        const proof = witness(displayed)
        if (!proof) break
        const next = makeReadPointer(proof.row, kind)
        if (!isAhead(next, readPointer)) break
        last = proof.rowId
        readPointer = next
        boundary = next.order
      }
      return last
    },
    arrival: { count: messages.length, rowId: tail && messageRowId(tail), outgoing: tail?.isOutgoing ?? false },
    messages: timeline,
    hiddenTarget(ref, allowWireAlias) {
      const row = hidden.size ? displayOccurrence(uniqueRow(canonicalRows, ref, allowWireAlias)) : undefined
      const target = row && hidden.get(row)
      return target?.rowId ? { selection: target.selection, rowId: target.rowId } : undefined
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
