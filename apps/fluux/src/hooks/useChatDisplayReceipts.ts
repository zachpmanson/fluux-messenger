import { useCallback } from 'react'
import { chatStore, connectionStore, getBareJid, getStorageScopeJid, roomStore, type Message } from '@fluux/sdk'
import type { XMPPClient } from '@fluux/sdk/core'
import { useSettingsStore } from '@/stores/settingsStore'

type MarkerClient = Pick<XMPPClient, 'getJid'> & { messages: Pick<XMPPClient['messages'], 'sendChatMarker'> }
export type ChatDisplayEvidence = (rows: readonly Message[], isCurrent: () => boolean) => void

const lastSentMarker = new Map<string, string>()

/** Peer receipts consume focused row evidence, never local read state or message ingress. */
export function useChatDisplayReceipts(client: MarkerClient, conversationId?: string): ChatDisplayEvidence | undefined {
  const enabled = useSettingsStore((s) => s.sendReadReceipts)
  const account = getStorageScopeJid()

  const onViewed = useCallback<ChatDisplayEvidence>((rows, isCurrent) => {
    if (!enabled || !conversationId || !account || account === conversationId ||
        !client?.messages?.sendChatMarker || account !== getStorageScopeJid() ||
        account !== getBareJid(client.getJid?.() ?? '') || !isCurrent() ||
        !useSettingsStore.getState().sendReadReceipts || !connectionStore.getState().windowVisible) return

    const chat = chatStore.getState()
    if (chat.activeConversationId !== conversationId || roomStore.getState().getRoom(conversationId)) return

    // Keep the newest-inbound-only policy, but require evidence for that exact
    // resident row. A synced landing can have newer rows below it or folded away.
    const messages = chat.messages.get(conversationId)
    if (!messages) return
    let newestInbound: Message | undefined
    for (let i = messages.length - 1; i >= 0; i--) {
      if (!messages[i].isOutgoing) {
        newestInbound = messages[i]
        break
      }
    }
    if (!newestInbound || !rows.includes(newestInbound) || newestInbound.type !== 'chat' ||
        newestInbound.conversationId !== conversationId || getBareJid(newestInbound.from) !== conversationId ||
        !newestInbound.id || /^stable-[0-9a-f]{8}-[0-9a-f]{8}$/.test(newestInbound.id)) return

    // Echo the peer's message id, not an archive stanza id or a synthesized id.
    const key = `${account}\0${conversationId}`
    if (lastSentMarker.get(key) === newestInbound.id) return
    lastSentMarker.set(key, newestInbound.id)
    try {
      void client.messages.sendChatMarker(conversationId, newestInbound.id, 'displayed').catch(() => {})
    } catch {
      // Markers are best effort.
    }
  }, [account, client, conversationId, enabled])

  return enabled && conversationId && account ? onViewed : undefined
}
