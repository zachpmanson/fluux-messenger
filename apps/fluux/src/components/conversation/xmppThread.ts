import { getRoomModerationId, type Message, type RoomMessage } from '@fluux/sdk'

export type ThreadMessage = Message | RoomMessage
export type ThreadSelection = { type: ThreadMessage['type']; conversationId: string; threadId: string }

function isPublicThreadRow(message: RoomMessage) {
  // Corrected room content can change independently of its thread metadata.
  return !message.isPrivate && !message.isEdited && !message.isRetracted
}

export function explicitThreadSelection(message: ThreadMessage): ThreadSelection | undefined {
  if (!message.threadId || message.isRetracted || (message.type === 'groupchat' && !isPublicThreadRow(message))) return undefined
  return { type: message.type, conversationId: message.type === 'chat' ? message.conversationId : message.roomJid, threadId: message.threadId }
}

export function roomThreadHeadId(message: ThreadMessage, roomJid: string): string | undefined {
  if (message.type !== 'groupchat' || message.roomJid !== roomJid || !isPublicThreadRow(message) || message.threadId) return undefined
  return getRoomModerationId(message)
}

/** Index the visible timeline, never mutating a head or reaching outside the loaded room. */
export function indexRoomThreads(messages: readonly ThreadMessage[], roomJid: string) {
  const heads = new Map<string, RoomMessage | null>()
  const tokens = new Set<string>()
  for (const message of messages) {
    if (message.type !== 'groupchat' || message.roomJid !== roomJid) continue
    const headId = roomThreadHeadId(message, roomJid)
    if (headId) heads.set(headId, heads.has(headId) ? null : message)
    const explicit = explicitThreadSelection(message)
    if (explicit) tokens.add(explicit.threadId)
  }
  return { heads, tokens }
}

export function loadedThreadMessages(messages: readonly ThreadMessage[], selection: ThreadSelection, head?: RoomMessage | null) {
  const thread = messages.filter(message => {
    const candidate = explicitThreadSelection(message)
    return candidate?.type === selection.type && candidate.threadId === selection.threadId &&
      candidate.conversationId === selection.conversationId
  })
  return head ? [head, ...thread] : thread
}
