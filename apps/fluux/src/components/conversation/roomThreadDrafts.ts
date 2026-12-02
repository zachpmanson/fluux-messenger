import { createStore } from 'zustand/vanilla'
import { RoomThreadSendUnconfirmedError } from '@fluux/sdk'

interface Draft {
  text: string
  status: 'editing' | 'pending' | 'failed' | 'uncertain'
}

export const emptyRoomThreadDraft: Draft = { text: '', status: 'editing' }

export function roomThreadDraftKey(account: string, roomJid: string, threadId: string): string {
  return JSON.stringify([account, roomJid, threadId])
}

/** In-memory only, owned by the chat layout rather than an open panel or room view. */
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
    async submit(key: string, send: (body: string) => Promise<string>) {
      const current = store.getState().get(key)
      const body = current?.text.trim()
      if (!body || !current || current.status === 'pending') return false
      update(key, { text: current.text, status: 'pending' })
      try {
        // The thread SDK promise resolves on a matching room echo, not on the write.
        await send(body)
        update(key)
        return true
      } catch (error) {
        update(key, { text: current.text, status: error instanceof RoomThreadSendUnconfirmedError ? 'uncertain' : 'failed' })
        return false
      }
    },
  }
}

export type RoomThreadDrafts = ReturnType<typeof createRoomThreadDrafts>
