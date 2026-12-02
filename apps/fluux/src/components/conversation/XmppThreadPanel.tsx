import { createContext, useContext, useId, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { emptyRoomThreadDraft, type RoomThreadDrafts } from './roomThreadDrafts'
import { MessagesSquare, X } from 'lucide-react'
import { useTimeFormat } from '@/hooks/useTimeFormat'
import { formatLocalizedPreview } from '@/utils/messagePreviewText'
import { formatLocalizedDate } from '@/utils/dateFormat'
import { NickText } from '../NickText'
import { messageRowKey } from './messageRowIdentity'
import type { indexRoomThreads, ThreadMessage, ThreadSelection } from './xmppThread'

export const OpenXmppThreadContext = createContext<{
  open: (thread: ThreadSelection, opener: HTMLElement | null) => void
  room?: ReturnType<typeof indexRoomThreads> & { jid: string }
} | null>(null)

export function XmppThreadIndicator({ selection, keyboardSelected }: { selection: ThreadSelection; keyboardSelected: boolean }) {
  const context = useContext(OpenXmppThreadContext)
  const { t } = useTranslation()
  if (!context) return null

  const open = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    context.open(selection, event.currentTarget)
  }
  // The message focus zone otherwise handles Enter as a row action.
  const stopActivationKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
  }
  const label = t('chat.xmppThread.open')
  return (
    <button
      type="button"
      data-xmpp-thread-trigger
      tabIndex={keyboardSelected ? 0 : -1}
      aria-label={label}
      title={label}
      onClick={open}
      onKeyDown={stopActivationKey}
      className="inline-flex h-6 min-w-7 items-center justify-center rounded border border-fluux-border text-fluux-muted hover:bg-fluux-hover hover:text-fluux-text cursor-pointer"
    >
      <MessagesSquare size={14} aria-hidden="true" />
    </button>
  )
}

/** Keep drafts reachable even when neither the head nor its replies are loaded. */
export function RoomThreadDraftOpeners({ account, roomJid, drafts, open }: {
  account: string
  roomJid: string
  drafts: RoomThreadDrafts
  open: (selection: ThreadSelection, opener: HTMLElement) => void
}) {
  const { t } = useTranslation()
  const entries = useStore(drafts.store)
  const tokens: string[] = []
  for (const key of entries.keys()) {
    const [owner, room, token] = JSON.parse(key) as [string, string, string]
    if (owner === account && room === roomJid) tokens.push(token)
  }
  if (!tokens.length) return null
  const label = `${t('chat.xmppThread.open')} — ${t('conversations.draft')}`
  return (
    <div className="flex shrink-0 gap-2 overflow-x-auto px-3 py-1">
      {tokens.map((threadId, index) => (
        <button key={threadId} type="button" data-xmpp-thread-draft-stop
          className="shrink-0 rounded border border-fluux-border px-2 py-1 text-xs text-fluux-muted hover:bg-fluux-hover hover:text-fluux-text"
          onClick={event => open({ type: 'groupchat', conversationId: roomJid, threadId }, event.currentTarget)}>
          {tokens.length === 1 ? label : `${label} (${index + 1})`}
        </button>
      ))}
    </div>
  )
}

interface ComposerProps {
  draftKey: string
  drafts: RoomThreadDrafts
  restoreOnly?: boolean
  send?: (body: string) => Promise<string>
}

export function XmppThreadPanel({ selection, messages, onClose, composer }: {
  selection: ThreadSelection
  messages: readonly ThreadMessage[]
  onClose: () => void
  composer?: ComposerProps
}) {
  const { t, i18n } = useTranslation()
  const { formatTime } = useTimeFormat()
  const closeRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { closeRef.current?.focus({ preventScroll: true }) }, [selection])
  const title = t('chat.xmppThread.title')

  return (
    <aside
      aria-label={title}
      data-xmpp-thread-panel
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      className="absolute inset-0 z-20 flex min-h-0 min-w-0 flex-col bg-fluux-chat xl:static xl:w-80 xl:shrink-0 xl:border-s xl:border-fluux-border"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-fluux-border px-4 py-2">
        <h2 className="font-semibold">{title}</h2>
        <button
          ref={closeRef}
          data-xmpp-thread-panel-stop
          type="button"
          aria-label={t('common.close')}
          onClick={onClose}
          className="grid size-9 shrink-0 place-items-center rounded text-fluux-muted hover:bg-fluux-hover hover:text-fluux-text cursor-pointer"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <p className="px-4 py-2 text-xs text-fluux-muted">{t('chat.xmppThread.loadedOnly')}</p>
      <div data-xmpp-thread-panel-stop className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4" tabIndex={0} role="region" aria-label={t('chat.xmppThread.messages')}>
        {messages.length > 0 ? (
          <ol className="divide-y divide-fluux-border">
            {messages.map((message, index) => (
              <li key={`${messageRowKey(message) ?? ''}:${index}`} className="py-2 text-sm [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">
                    <NickText nick={message.type === 'groupchat' ? message.nick : message.isOutgoing ? t('chat.you') : message.from} />
                  </span>
                  {Number.isFinite(+message.timestamp) && (
                    <time className="text-xs text-fluux-muted" dateTime={message.timestamp.toISOString()}>
                      {formatLocalizedDate(message.timestamp, i18n.language)} {formatTime(message.timestamp)}
                    </time>
                  )}
                </div>
                <p className="whitespace-pre-wrap" dir="auto">{formatLocalizedPreview(message, t)}</p>
              </li>
            ))}
          </ol>
        ) : <p className="py-2 text-sm text-fluux-muted">{t('chat.xmppThread.empty')}</p>}
      </div>
      {composer && <ThreadComposer {...composer} />}
    </aside>
  )
}

function ThreadComposer({ draftKey, drafts, restoreOnly, send }: ComposerProps) {
  const { t } = useTranslation()
  const inputId = useId()
  const { text, status } = useStore(drafts.store, state => state.get(draftKey) ?? emptyRoomThreadDraft)
  const sending = status === 'pending'
  const input = useRef<HTMLTextAreaElement>(null)
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!send || !text.trim() || sending) return
    // Focus stays on the editor even when the send button becomes disabled.
    input.current?.focus({ preventScroll: true })
    void drafts.submit(draftKey, send)
  }
  if (restoreOnly && !text) return null
  return (
    <form className="shrink-0 space-y-2 border-t border-fluux-border p-3" onSubmit={submit}>
      <label className="sr-only" htmlFor={inputId}>{t('chat.xmppThread.write')}</label>
      <textarea
        id={inputId}
        ref={input}
        data-xmpp-thread-panel-stop
        rows={2}
        dir="auto"
        placeholder={t('chat.xmppThread.write')}
        value={text}
        readOnly={!send || sending}
        onChange={event => drafts.edit(draftKey, event.target.value)}
        className="block w-full resize-none rounded-md border border-fluux-border bg-fluux-bg p-2 text-sm"
      />
      <div className="flex items-center justify-end gap-2">
        {status === 'uncertain' && <p className="me-auto text-xs text-red-400" role="alert">{t('chat.xmppThread.uncertain')}</p>}
        {status === 'failed' && <p className="me-auto text-xs text-red-400" role="alert">{t('chat.xmppThread.failed')}</p>}
        {!send && <p className="me-auto text-xs text-fluux-muted" role="status">{t('chat.xmppThread.unavailable')}</p>}
        <button type="submit" data-xmpp-thread-panel-stop disabled={!send || sending || !text.trim()}
          className="rounded-md bg-fluux-brand px-3 py-2 text-sm text-white disabled:opacity-50">
          {t(sending ? 'chat.xmppThread.sending' : 'chat.xmppThread.send')}
        </button>
      </div>
    </form>
  )
}
