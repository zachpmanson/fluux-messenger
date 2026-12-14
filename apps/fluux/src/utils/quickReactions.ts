export type QuickReactions = readonly [string, string, string]
export type QuickReactionSlot = 0 | 1 | 2
export const QUICK_REACTION_SLOTS = [0, 1, 2] as const
export const DEFAULT_QUICK_REACTIONS: QuickReactions = ['👍', '❤️', '😂']

// The picker supplies native emoji. Validate stored values as well so malformed
// preferences cannot create arbitrary labels or duplicate React keys.
const pictograph = String.raw`\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?`
const emoji = new RegExp(String.raw`^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\u{1F3F4}[\u{E0061}-\u{E007A}]+\u{E007F}|${pictograph}(?:\u200D${pictograph})*)$`, 'u')

export function isQuickReaction(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && emoji.test(value)
}

export function isQuickReactions(value: unknown): value is QuickReactions {
  return Array.isArray(value) && value.length === 3 && value.every(isQuickReaction) && new Set(value).size === 3
}
