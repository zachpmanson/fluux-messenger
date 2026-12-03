import { createStore } from 'zustand/vanilla'
import { DirectThreadWriteUncertainError, RoomThreadSendUnconfirmedError } from '@fluux/sdk'
import type { ThreadSelection } from './xmppThread'

interface Draft {
  text: string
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
    if (draft?.text) next.set(key, draft)
    else next.delete(key)
    return next
  }, true)
  return {
    store,
    edit(key: string, text: string) {
      const current = store.getState().get(key)
      if (current?.status !== 'pending') update(key, { text, status: current?.status === 'uncertain' ? 'uncertain' : 'editing' })
    },
    async submit(key: string, send: (body: string) => Promise<string>, exactText = false) {
      const current = store.getState().get(key)
      const body = exactText ? current?.text : current?.text.trim()
      if (!body?.trim() || !current || current.status === 'pending') return false
      update(key, { text: current.text, status: 'pending' })
      try {
        // Direct sends resolve on the write; room sends resolve on their matching echo.
        await send(body)
        update(key)
        return true
      } catch (error) {
        update(key, { text: current.text, status: error instanceof RoomThreadSendUnconfirmedError || error instanceof DirectThreadWriteUncertainError ? 'uncertain' : 'failed' })
        return false
      }
    },
  }
}

export type RoomThreadDrafts = ReturnType<typeof createRoomThreadDrafts>
