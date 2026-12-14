import { describe, it, expect } from 'vitest'
import { decideReactionNotification } from './reactionNotificationDecision'

const ev = (over: Record<string, unknown> = {}) => ({
  conversationId: 'c1',
  messageId: 'm1',
  reactorName: 'Marie',
  emojis: ['❤️'],
  isLive: true,
  ...over,
})

describe('decideReactionNotification', () => {
  it('ignores non-live reactions (MAM replay)', () => {
    expect(
      decideReactionNotification(ev({ isLive: false }), {
        activeConversationId: 'c1',
        isOwnOutgoing: true,
      }).kind,
    ).toBe('none')
  })

  it('ignores reactions on messages that are not our own outgoing', () => {
    expect(
      decideReactionNotification(ev(), {
        activeConversationId: null,
        isOwnOutgoing: false,
      }).kind,
    ).toBe('none')
  })

  it('shows a toast when the conversation is not active', () => {
    expect(
      decideReactionNotification(ev(), {
        activeConversationId: 'other',
        isOwnOutgoing: true,
      }).kind,
    ).toBe('toast')
  })

  it('selects the preference-controlled toast when the chat is open', () => {
    expect(
      decideReactionNotification(ev(), {
        activeConversationId: 'c1',
        isOwnOutgoing: true,
      }).kind,
    ).toBe('active-toast')
  })

  it('ignores reactions with no emojis', () => {
    expect(
      decideReactionNotification(ev({ emojis: [] }), {
        activeConversationId: 'other',
        isOwnOutgoing: true,
      }).kind,
    ).toBe('none')
  })

  it('shows toast when active conversation is null (no active conversation)', () => {
    expect(
      decideReactionNotification(ev(), {
        activeConversationId: null,
        isOwnOutgoing: true,
      }).kind,
    ).toBe('toast')
  })
})
