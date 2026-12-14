export interface ReactionEvent {
  conversationId: string
  messageId: string
  reactorName: string
  emojis: string[]
  isLive: boolean
}

export interface ReactionContext {
  activeConversationId: string | null
  isOwnOutgoing: boolean
}

export type ReactionDecision = { kind: 'none' } | { kind: 'toast' } | { kind: 'active-toast' }

/**
 * Pure decision function: given a reaction event and current UI context,
 * determine how (if at all) to notify the user.
 *
 * Rules:
 * - none  if !isLive (MAM replay), no emojis, or not our own outgoing message
 * - active-toast if the conversation is open (honors the open-chat preference)
 * - toast otherwise
 */
export function decideReactionNotification(ev: ReactionEvent, ctx: ReactionContext): ReactionDecision {
  if (!ev.isLive || ev.emojis.length === 0 || !ctx.isOwnOutgoing) return { kind: 'none' }

  return { kind: ev.conversationId === ctx.activeConversationId ? 'active-toast' : 'toast' }
}
