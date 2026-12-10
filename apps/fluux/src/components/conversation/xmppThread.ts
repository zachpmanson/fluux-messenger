import { directThreadHeadId, getResource, getRoomModerationId, type Message, type RoomMessage } from '@fluux/sdk'
import { isSpamModerated } from '@/utils/spamModeration'
import { messageRowKey } from './messageRowIdentity'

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

export function loadedThreadMessages(messages: readonly ThreadMessage[], selection: ThreadSelection, head?: ThreadMessage | null) {
  const thread = messages.filter(message => {
    const candidate = explicitThreadSelection(message)
    return candidate?.type === selection.type && candidate.threadId === selection.threadId &&
      candidate.conversationId === selection.conversationId &&
      (candidate.type !== 'chat' || (selection.type === 'chat' && candidate.protection === selection.protection))
  })
  return head ? [head, ...thread] : thread
}
