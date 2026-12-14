import { createStore } from 'zustand/vanilla'
import { DirectThreadWriteUncertainError, RoomThreadSendUnconfirmedError, type MentionReference } from '@fluux/sdk'
import { reconcileReferences } from '../composer/reconcileReferences'
import type { RoomThreadReplyTarget, ThreadSelection } from './xmppThread'

interface Draft {
  text: string
  references?: MentionReference[]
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
  const edit = (key: string, text: string, references?: MentionReference[]) => {
    const current = store.getState().get(key)
    if (current?.status === 'pending' || (current?.text === text && references === undefined)) return
    // External rewrites (e.g. emoji completion) do not carry editor metadata.
    const edited = references ?? (current?.references && reconcileReferences(current.text, text, current.references))
    const next: Draft = { ...current, text, status: current?.status === 'uncertain' ? 'uncertain' : 'editing' }
    if (edited?.length) next.references = edited
    else delete next.references
    update(key, next)
  }
  return {
    store,
    edit,
    insertMention(key: string, text: string, reference: MentionReference) {
      const current = store.getState().get(key)
      edit(key, text, [...reconcileReferences(current?.text ?? '', text, current?.references ?? []), reference])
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
    async submit(key: string, send: (body: string, reply?: RoomThreadReplyTarget, references?: MentionReference[]) => Promise<string>, exactText = false) {
      const current = store.getState().get(key)
      const body = exactText ? current?.text : current?.text.trim()
      if (!body?.trim() || !current || current.status === 'pending') return false
      // Draft/editor offsets are UTF-16. Translate from the untrimmed draft to
      // the submitted body; the SDK adds any quote prefix and converts to code points.
      const trimStart = current.text.length - current.text.trimStart().length
      const references = exactText ? undefined : current.references?.map(ref => ({
        ...ref, begin: ref.begin - trimStart, end: ref.end - trimStart,
      })).filter(ref => ref.begin >= 0 && ref.begin < ref.end && ref.end <= body.length)
      update(key, { ...current, status: 'pending' })
      try {
        // Direct sends resolve on the write; room sends resolve on their matching echo.
        if (references?.length) await send(body, current.reply, references)
        else await send(body, current.reply)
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
