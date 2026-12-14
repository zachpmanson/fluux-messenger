import { createStore } from 'zustand/vanilla'
import { DirectThreadWriteUncertainError, RoomThreadSendUnconfirmedError } from '@fluux/sdk'
import type { RoomThreadReplyTarget, ThreadSelection } from './xmppThread'

interface Draft {
  text: string
  reply?: RoomThreadReplyTarget
  status: 'editing' | 'pending' | 'failed' | 'uncertain'
}

export const emptyRoomThreadDraft: Draft = { text: '', status: 'editing' }

export function roomThreadDraftKey(account: string, roomJid: string, threadId: string): string {
  return JSON.stringify([account, roomJid, threadId])
}

export function threadDraftKey(account: string, selection: ThreadSelection): string {
  return selection.type === 'chat'
    ? JSON.stringify([account, selection.conversationId, selection.threadId, selection.protection])
    : roomThreadDraftKey(account, selection.conversationId, selection.threadId)
}

/** In-memory only, owned by the chat layout rather than an open panel or conversation view. */
export function createRoomThreadDrafts() {
  const store = createStore<ReadonlyMap<string, Draft>>(() => new Map())
  const update = (key: string, draft?: Draft) => store.setState(current => {
    const next = new Map(current)
    if (draft && (draft.text || draft.reply)) next.set(key, draft)
    else next.delete(key)
    return next
  }, true)
  return {
    store,
    edit(key: string, text: string) {
      const current = store.getState().get(key)
      if (current?.status !== 'pending') update(key, { ...current, text, status: current?.status === 'uncertain' ? 'uncertain' : 'editing' })
    },
    setReply(key: string, reply: RoomThreadReplyTarget) {
      const current = store.getState().get(key) ?? emptyRoomThreadDraft
      if (current.status === 'pending') return false
      update(key, { ...current, reply })
      return true
    },
    cancelReply(key: string, expected: RoomThreadReplyTarget) {
      const current = store.getState().get(key)
      if (current?.reply === expected && current.status !== 'pending') update(key, { ...current, reply: undefined })
    },
    async submit(key: string, send: (body: string, reply?: RoomThreadReplyTarget) => Promise<string>, exactText = false) {
      const current = store.getState().get(key)
      const body = exactText ? current?.text : current?.text.trim()
      if (!body?.trim() || !current || current.status === 'pending') return false
      update(key, { ...current, status: 'pending' })
      try {
        // Direct sends resolve on the write; room sends resolve on their matching echo.
        await send(body, current.reply)
        update(key)
        return true
      } catch (error) {
        update(key, { ...current, status: error instanceof RoomThreadSendUnconfirmedError || error instanceof DirectThreadWriteUncertainError ? 'uncertain' : 'failed' })
        return false
      }
    },
  }
}

export type RoomThreadDrafts = ReturnType<typeof createRoomThreadDrafts>
