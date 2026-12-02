import { createContext, useContext, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { MessagesSquare, X } from 'lucide-react'
import type { BaseMessage, Message, RoomMessage } from '@fluux/sdk'
import { useTimeFormat } from '@/hooks/useTimeFormat'
import { formatLocalizedPreview } from '@/utils/messagePreviewText'
import { formatLocalizedDate } from '@/utils/dateFormat'
import { NickText } from '../NickText'
import { messageRowKey } from './messageRowIdentity'

type ThreadMessage = Message | RoomMessage

export type ThreadSelection = { type: ThreadMessage['type']; conversationId: string; threadId: string }

function threadSelection(message: BaseMessage): ThreadSelection | undefined {
  if (!message.threadId || message.isRetracted) return undefined
  const row = message as ThreadMessage
  // Room corrections can replace content independently of its thread metadata.
  if (row.type === 'groupchat' && (row.isPrivate || row.isEdited)) return undefined
  return { type: row.type, conversationId: row.type === 'chat' ? row.conversationId : row.roomJid, threadId: message.threadId }
}

export const OpenXmppThreadContext = createContext<((thread: ThreadSelection, opener: HTMLButtonElement) => void) | null>(null)

export function XmppThreadIndicator({ message, keyboardSelected }: { message: BaseMessage; keyboardSelected: boolean }) {
  const openThread = useContext(OpenXmppThreadContext)
  const { t } = useTranslation()
  const selection = threadSelection(message)
  if (!openThread || !selection) return null

  const open = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    openThread(selection, event.currentTarget)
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

export function XmppThreadPanel({ selection, messages, onClose }: {
  selection: ThreadSelection
  messages: readonly ThreadMessage[]
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const { formatTime } = useTimeFormat()
  const closeRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { closeRef.current?.focus({ preventScroll: true }) }, [selection])
  const title = t('chat.xmppThread.title')
  const thread = messages.filter(message => {
    const candidate = threadSelection(message)
    return candidate?.type === selection.type && candidate.threadId === selection.threadId &&
      candidate.conversationId === selection.conversationId
  })

  return (
    <aside
      aria-label={title}
      data-xmpp-thread-panel
      onKeyDown={event => {
        if (event.key !== 'Escape') return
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
        {thread.length > 0 ? (
          <ol className="divide-y divide-fluux-border">
            {thread.map((message, index) => (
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
    </aside>
  )
}
