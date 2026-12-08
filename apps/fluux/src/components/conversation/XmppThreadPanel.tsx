import { createContext, useContext, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { RoomThreadSendBlockReason } from '@fluux/sdk'
import { useStore } from 'zustand'
import { emptyRoomThreadDraft, type RoomThreadDrafts } from './roomThreadDrafts'
import { MessagesSquare, X } from 'lucide-react'
import { MessageComposer, type ComposerInputElement } from '../MessageComposer'
import { ConversationBody } from './ConversationColumn'
import type { indexDirectThreads, indexRoomThreads, ThreadProtection, ThreadSelection } from './xmppThread'

export const OpenXmppThreadContext = createContext<{
  open: (thread: ThreadSelection, opener: HTMLElement | null) => void
  room?: ReturnType<typeof indexRoomThreads> & { jid: string }
  direct?: ReturnType<typeof indexDirectThreads> & { sendProtection?: ThreadProtection }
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
export function ThreadDraftOpeners({ type, account, jid, drafts, open }: {
  type: ThreadSelection['type']
  account: string
  jid: string
  drafts: RoomThreadDrafts
  open: (selection: ThreadSelection, opener: HTMLElement) => void
}) {
  const { t } = useTranslation()
  const entries = useStore(drafts.store)
  const selections: [string, ThreadSelection][] = []
  for (const key of entries.keys()) {
    const [owner, conversationId, threadId, protection] = JSON.parse(key) as [string, string, string, ThreadProtection?]
    if (owner === account && conversationId === jid && (protection ? 'chat' : 'groupchat') === type) {
      selections.push([key, protection ? { type: 'chat', conversationId, threadId, protection } : { type: 'groupchat', conversationId, threadId }])
    }
  }
  if (!selections.length) return null
  const label = `${t('chat.xmppThread.open')} — ${t('conversations.draft')}`
  return (
    <div className="flex shrink-0 gap-2 overflow-x-auto px-3 py-1">
      {selections.map(([key, selection], index) => (
        <button key={key} type="button" data-xmpp-thread-draft-stop
          className="shrink-0 rounded border border-fluux-border px-2 py-1 text-xs text-fluux-muted hover:bg-fluux-hover hover:text-fluux-text"
          onClick={event => open(selection, event.currentTarget)}>
          {selections.length === 1 ? label : `${label} (${index + 1})`}
        </button>
      ))}
    </div>
  )
}

type RoomSendBlockReason = RoomThreadSendBlockReason | 'offline' | 'noLoadedMessages'

const roomSendReasonText: Record<RoomSendBlockReason, string> = {
  offline: 'Connect to send a thread reply.',
  joining: 'Joining the room…',
  notJoined: 'Join the room to send a thread reply.',
  ircGateway: 'Thread replies aren’t supported in IRC gateway rooms.',
  mucUnconfirmed: 'Room discovery hasn’t confirmed this as a supported group chat.',
  encryptedTraffic: 'This room has encrypted messages. Room thread replies are unencrypted.',
  roleUnconfirmed: 'Your role in the room isn’t confirmed.',
  roleCannotSend: 'Your role in the room doesn’t allow sending thread replies.',
  strictEncryption: 'Your encryption policy doesn’t allow unencrypted thread replies.',
  roomEncryptionPinned: 'An encryption method is set for this room. Room thread replies are unencrypted.',
  noLoadedMessages: 'Load a message from this thread to reply.',
}

interface ComposerProps {
  draftKey: string
  drafts: RoomThreadDrafts
  restoreOnly?: boolean
  roomSendBlockReason?: RoomSendBlockReason
  send?: (body: string) => Promise<string>
}

export function XmppThreadPanel({ selection, children, onClose, onOpenMembers, composer }: {
  selection: ThreadSelection
  children: ReactNode
  onClose: () => void
  onOpenMembers?: () => void
  composer?: ComposerProps
}) {
  const { t } = useTranslation()
  const closeRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { closeRef.current?.focus({ preventScroll: true }) }, [selection])
  const title = t('chat.xmppThread.title')
  const isRoom = selection.type === 'groupchat'

  return (
    <aside
      aria-label={title}
      data-xmpp-thread-panel
      onKeyDown={event => {
        // Leave native scroll keys local to the focused thread scroller.
        if (event.key === 'Home' || event.key === 'End' ||
          ((event.ctrlKey || event.metaKey) && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))) {
          event.stopPropagation()
          return
        }
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node) || (event.target as Element).closest('[data-modal="true"]')) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      // The enclosing room's drop zone belongs to its main composer, never to this pane.
      onDragEnter={event => event.stopPropagation()}
      onDragOver={event => { event.preventDefault(); event.stopPropagation() }}
      onDragLeave={event => event.stopPropagation()}
      onDrop={event => { event.preventDefault(); event.stopPropagation() }}
      className={isRoom
        ? 'flex w-full min-h-0 min-w-0 flex-col bg-fluux-chat md:border-s md:border-fluux-bg'
        : 'flex w-full min-h-0 min-w-0 flex-col bg-fluux-chat xl:border-s xl:border-fluux-border'}
    >
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-fluux-bg ps-4 pe-2">
        <h2 className="type-view-title min-w-0 truncate text-fluux-text">{title}</h2>
        <div className="flex shrink-0 items-center gap-1">
          <button
            ref={closeRef}
            data-xmpp-thread-panel-stop
            type="button"
            aria-label={t('common.close')}
            onClick={onClose}
            className="grid size-9 place-items-center rounded text-fluux-muted hover:bg-fluux-hover hover:text-fluux-text cursor-pointer"
          >
            <X size={18} aria-hidden="true" />
          </button>
          {onOpenMembers && <button type="button" data-xmpp-thread-panel-stop onClick={onOpenMembers}
            className="min-h-9 rounded px-2 text-xs text-fluux-muted hover:bg-fluux-hover hover:text-fluux-text">
            {t('rooms.members')}
          </button>}
        </div>
      </header>
      <p className="px-4 pt-2 text-xs text-fluux-muted">{t('chat.xmppThread.loadedOnly')}</p>
      <ConversationBody
        list={<div className="min-h-0 flex-1 flex flex-col px-1">
          {children}
        </div>}
        composer={composer && <ThreadComposer {...composer} direct={!isRoom} />}
      />
    </aside>
  )
}

function ThreadComposer({ draftKey, drafts, restoreOnly, roomSendBlockReason, send, direct }: ComposerProps & { direct: boolean }) {
  const { t } = useTranslation()
  const { text, status } = useStore(drafts.store, state => state.get(draftKey) ?? emptyRoomThreadDraft)
  const input = useRef<ComposerInputElement>(null)
  const sending = status === 'pending'
  if (restoreOnly && !text) return null
  if (direct && !send && !text) {
    return <p className="px-4 py-2 text-xs text-fluux-muted" role="status">{t('chat.xmppThread.unavailable')}</p>
  }
  return (
    <div data-xmpp-thread-composer>
      <div className="px-4 py-1 text-xs">
        {status === 'uncertain' && <p className="text-fluux-error" role="alert">{direct ? t('chat.xmppThread.directUncertain', { defaultValue: 'Could not confirm the write. Check the conversation before sending again.' }) : t('chat.xmppThread.uncertain')}</p>}
        {status === 'failed' && <p className="text-fluux-error" role="alert">{t('chat.xmppThread.failed')}</p>}
        {sending && <p className="text-fluux-muted" role="status">{t('chat.xmppThread.sending')}</p>}
        {!send && !sending && <p className="text-fluux-muted" role="status">{roomSendBlockReason
          ? t(`chat.xmppThread.roomSendBlocked.${roomSendBlockReason}`, { defaultValue: roomSendReasonText[roomSendBlockReason] })
          : t('chat.xmppThread.unavailable')}</p>}
      </div>
      <MessageComposer
        textareaRef={input}
        inputLabel={t('chat.xmppThread.write')}
        placeholder={t('chat.xmppThread.write')}
        value={text}
        onValueChange={value => drafts.edit(draftKey, value)}
        readOnly={!send || sending}
        retainSubmittedText
        refocusAfterSend={false}
        hideAttachmentControls
        commandsEnabled={false}
        onSend={async () => {
          if (!send) return false
          input.current?.focus({ preventScroll: true })
          return drafts.submit(draftKey, send, direct)
        }}
      />
    </div>
  )
}
