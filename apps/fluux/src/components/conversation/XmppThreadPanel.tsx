import { createContext, useContext, useLayoutEffect, useRef, type ComponentProps, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { MentionReference, Room, RoomMessage, RoomThreadSendBlockReason } from '@fluux/sdk'
import { useStore } from 'zustand'
import { emptyRoomThreadDraft, type RoomThreadDrafts } from './roomThreadDrafts'
import { MessagesSquare, X } from 'lucide-react'
import { MessageComposer, type ComposerInputElement, type MessageComposerHandle } from '../MessageComposer'
import { RoomComposer } from '../composer/RoomComposer'
import { ConversationBody } from './ConversationColumn'
import { Avatar } from '../Avatar'
import { Tooltip } from '../Tooltip'
import { findRoomOccupant } from './roomSenderResolution'
import { directThreadKey, type indexDirectThreads, type indexRoomThreads, type RoomThreadReplyTarget, type ThreadMessage, type ThreadProtection, type ThreadSelection } from './xmppThread'

export const OpenXmppThreadContext = createContext<{
  open: (thread: ThreadSelection, opener: HTMLElement | null, rowId: string | undefined) => void
  room?: ReturnType<typeof indexRoomThreads> & { jid: string }
  direct?: ReturnType<typeof indexDirectThreads> & { sendProtection?: ThreadProtection }
} | null>(null)

export type ThreadParticipantAvatar = { name: string; identifier: string; avatarUrl?: string }

// Keep presentation separate so occupant/avatar updates don't invalidate every message bubble.
type ThreadBadgeAvatars = { room?: Room; self?: ThreadParticipantAvatar; peer?: ThreadParticipantAvatar }
type ThreadBadgeAuthor = 'self' | 'peer' | { nick: string; occupantId?: string }
export const XmppThreadAvatarsContext = createContext<ThreadBadgeAvatars>({})
// Read-position changes should update indicators, not every message bubble.
export const XmppThreadUnreadContext = createContext<ReadonlySet<string> | undefined>(undefined)

function participantAvatar(author: ThreadBadgeAuthor, avatars: ThreadBadgeAvatars, conversationId: string): ThreadParticipantAvatar | undefined {
  if (typeof author === 'string') return avatars[author]
  const room = avatars.room?.jid === conversationId ? avatars.room : undefined
  // Require a stable room identity to reuse an existing photo; nicks can be recycled.
  const occupant = room?.joined && author.occupantId ? findRoomOccupant(author, room) : undefined
  return { name: occupant?.nick ?? author.nick, identifier: author.occupantId ?? author.nick, avatarUrl: occupant?.avatar }
}

// Resolve the complete names list only when Tooltip mounts it, not for each badge render.
function ThreadParticipantNames({ authors, conversationId }: { authors: ReadonlyMap<string, ThreadBadgeAuthor>; conversationId: string }) {
  const avatars = useContext(XmppThreadAvatarsContext)
  const { i18n } = useTranslation()
  const names = Array.from(authors.values(), author => participantAvatar(author, avatars, conversationId)?.name).filter((name): name is string => !!name)
  return <span dir="auto" className="wrap-anywhere">{new Intl.ListFormat(i18n?.language).format(names)}</span>
}

function localAvatarUrl(url: string | undefined) {
  // Avatar decodes animated images with fetch(). Only pass already-local image data.
  return url && /^(?:blob:|data:image\/(?:png|jpeg|gif|webp|apng);base64,)/i.test(url) ? url : undefined
}

export function XmppThreadIndicator({ selection, keyboardSelected }: { selection: ThreadSelection; keyboardSelected: boolean }) {
  const context = useContext(OpenXmppThreadContext)
  const avatars = useContext(XmppThreadAvatarsContext)
  const unreadThreads = useContext(XmppThreadUnreadContext)
  const { t, i18n } = useTranslation()
  if (!context) return null

  const open = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    context.open(selection, event.currentTarget, undefined)
  }
  // The message focus zone otherwise handles Enter as a row action.
  const stopActivationKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
  }
  const label = t('chat.xmppThread.open')
  const threadKey = selection.type === 'groupchat' ? selection.threadId : directThreadKey(selection)
  const index = selection.type === 'groupchat' ? context.room : context.direct
  if (index?.jid !== selection.conversationId) return null
  const unread = unreadThreads?.has(threadKey)
  const count = index.count(threadKey)
  const participants = selection.type === 'groupchat'
    ? context.room?.participants(threadKey) : context.direct?.participants(threadKey)
  const preview = participants?.preview.flatMap(({ key, author }) => {
    const presentation = participantAvatar(author, avatars, selection.conversationId)
    return presentation ? [{ key, ...presentation }] : []
  }) ?? []
  const participantCount = participants?.count ?? 0
  const overflow = participantCount - preview.length
  const language = i18n?.language
  const formattedCount = count ? count.toLocaleString(language) : undefined
  const participantNames = preview.length
    ? new Intl.ListFormat(language).format(preview.map(({ name }) => name)) : undefined
  const description = [
    formattedCount && `${t('chat.xmppThread.messages')}: ${formattedCount}`,
    participantCount > 0 && `${t('rooms.participants')}: ${participantCount.toLocaleString(language)}`,
    participantNames && `${participantNames}${overflow > 0 ? '…' : ''}`,
    count && t('chat.xmppThread.loadedOnly'),
    unread && t('chat.newMessages'),
  ].filter(Boolean).join(' · ') || undefined
  const badge = (
    <button
      type="button"
      data-xmpp-thread-trigger
      tabIndex={keyboardSelected ? 0 : -1}
      aria-label={label}
      aria-description={description}
      onClick={open}
      onKeyDown={stopActivationKey}
      className="inline-flex h-6 min-w-7 items-center justify-center gap-1 rounded border border-fluux-border px-1.5 text-fluux-muted hover:bg-fluux-hover hover:text-fluux-text cursor-pointer"
    >
      <MessagesSquare size={14} aria-hidden="true" />
      {unread && <span className="size-1.5 shrink-0 rounded-full bg-fluux-badge-strong" data-xmpp-thread-unread aria-hidden="true" />}
      {formattedCount && <span className="text-xs tabular-nums" data-xmpp-thread-count aria-hidden="true">{formattedCount}</span>}
      {participantCount > 0 && (
        <span key={JSON.stringify([selection.conversationId, threadKey])} className="inline-flex items-center gap-0.5 pointer-events-none" data-xmpp-thread-participants aria-hidden="true">
          {preview.map(({ key, identifier, name, avatarUrl }) => (
            <Avatar key={key} as="span" size="2xs" identifier={identifier} name={name} avatarUrl={localAvatarUrl(avatarUrl)} />
          ))}
          {overflow > 0 && <span className="ms-0.5 text-xs tabular-nums">+{overflow.toLocaleString(language)}</span>}
        </span>
      )}
    </button>
  )
  if (!participants || !preview.length) return badge
  return <Tooltip content={<ThreadParticipantNames authors={participants.authors} conversationId={selection.conversationId} />}>{badge}</Tooltip>
}

type RoomSendBlockReason = RoomThreadSendBlockReason | 'offline' | 'noLoadedMessages'

const roomSendReasonText: Record<RoomSendBlockReason, string> = {
  offline: 'Connect to send a thread reply.',
  joining: 'Joining the room…',
  notJoined: 'Join the room to send a thread reply.',
  encryptedTraffic: 'This room has encrypted messages. Room thread replies are unencrypted.',
  roleCannotSend: 'Your role in the room doesn’t allow sending thread replies.',
  strictEncryption: 'Your encryption policy doesn’t allow unencrypted thread replies.',
  roomEncryptionPinned: 'An encryption method is set for this room. Room thread replies are unencrypted.',
  noLoadedMessages: 'Load a message from this thread to reply.',
}

interface ComposerProps {
  draftKey: string
  drafts: RoomThreadDrafts
  roomSendBlockReason?: RoomSendBlockReason
  send?: (body: string, target?: RoomThreadReplyTarget, references?: MentionReference[]) => Promise<string>
  roomReply?: {
    targetFor: (message: ThreadMessage) => RoomThreadReplyTarget | undefined
    resolve: (target: RoomThreadReplyTarget) => RoomMessage | undefined
  }
}

const RoomThreadReplyContext = createContext<{
  targetFor: NonNullable<ComposerProps['roomReply']>['targetFor']
  select: (target: RoomThreadReplyTarget) => void
  pending: boolean
} | null>(null)

export function useRoomThreadReply(message: ThreadMessage | undefined) {
  const action = useContext(RoomThreadReplyContext)
  const target = message && action?.targetFor(message)
  return action && target ? {
    pending: action.pending,
    select: () => action.select(target),
  } : undefined
}

function RoomThreadReplyActions({ draftKey, drafts, send, roomReply, input, children }: Pick<ComposerProps, 'draftKey' | 'drafts' | 'send'> & {
  roomReply: NonNullable<ComposerProps['roomReply']>
  input: RefObject<ComposerInputElement | null>
  children: ReactNode
}) {
  const pending = useStore(drafts.store, state => state.get(draftKey)?.status === 'pending')
  return <RoomThreadReplyContext.Provider value={send ? { targetFor: roomReply.targetFor, pending, select: target => {
    if (roomReply.resolve(target) && drafts.setReply(draftKey, target)) input.current?.focus({ preventScroll: true })
  } } : null}>{children}</RoomThreadReplyContext.Provider>
}

export function XmppThreadPanel({ selection, children, onClose, composer }: {
  selection: ThreadSelection
  children: ReactNode
  onClose: () => void
  composer?: ComposerProps
}) {
  const { t } = useTranslation()
  const closeRef = useRef<HTMLButtonElement>(null)
  const input = useRef<ComposerInputElement>(null)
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
      <p className="px-4 pt-2 text-xs text-fluux-muted">{t('chat.xmppThread.loadedOnly')}</p>
      <ConversationBody
        list={<div className="min-h-0 flex-1 flex flex-col px-1">
          {isRoom && composer?.roomReply ? (
            <RoomThreadReplyActions {...composer} roomReply={composer.roomReply} input={input}>
              {children}
            </RoomThreadReplyActions>
          ) : children}
        </div>}
        composer={composer && <ThreadComposer {...composer} selection={selection} input={input} />}
      />
    </aside>
  )
}

const NO_REFERENCES: readonly MentionReference[] = []

function ThreadComposer({ draftKey, drafts, roomSendBlockReason, roomReply, send, selection, input }: ComposerProps & {
  selection: ThreadSelection
  input: RefObject<ComposerInputElement | null>
}) {
  const { t, i18n } = useTranslation()
  const { text, references, reply, status } = useStore(drafts.store, state => state.get(draftKey) ?? emptyRoomThreadDraft)
  const sending = status === 'pending'
  const direct = selection.type === 'chat'
  const composerRef = useRef<MessageComposerHandle>(null)
  const target = reply && roomReply?.resolve(reply)
  const cancelReply = reply && !sending ? () => drafts.cancelReply(draftKey, reply) : undefined
  if (direct && !send && !text) {
    return <p className="px-4 py-2 text-xs text-fluux-muted" role="status">{t('chat.xmppThread.unavailable')}</p>
  }
  const sendBlockLabel = () => {
    if (roomSendBlockReason) {
      const key = `chat.xmppThread.roomSendBlocked.${roomSendBlockReason}`
      if (i18n.language?.split('-')[0] === 'en') {
        return t(key, { defaultValue: roomSendReasonText[roomSendBlockReason] })
      }
      // The normal English i18next fallback does not count as a translation of the reason.
      if (i18n.exists(key, { fallbackLng: false })) return t(key, { fallbackLng: false })
    }
    return t('chat.xmppThread.unavailable')
  }
  const composerProps = {
    textareaRef: input,
    inputLabel: t('chat.xmppThread.write'),
    placeholder: t('chat.xmppThread.write'),
    value: text,
    onValueChange: (value: string) => drafts.edit(draftKey, value),
    readOnly: !send || sending,
    sendDisabled: !!reply && !target,
    replyingTo: target && reply ? { id: reply.stanzaId, from: target.from, senderName: target.nick, body: target.body } : null,
    onCancelReply: cancelReply,
    retainSubmittedText: true,
    refocusAfterSend: false,
    hideAttachmentControls: true,
    commandsEnabled: false,
    onSend: async () => {
      if (!send) return false
      input.current?.focus({ preventScroll: true })
      return drafts.submit(draftKey, send, direct)
    },
  } satisfies ComponentProps<typeof MessageComposer>
  return (
    <div data-xmpp-thread-composer>
      <div className="px-4 py-1 text-xs">
        {status === 'uncertain' && <p className="text-fluux-error" role="alert">{direct ? t('chat.xmppThread.directUncertain', { defaultValue: 'Could not confirm the write. Check the conversation before sending again.' }) : t('chat.xmppThread.uncertain')}</p>}
        {status === 'failed' && <p className="text-fluux-error" role="alert">{t('chat.xmppThread.failed')}</p>}
        {sending && <p className="text-fluux-muted" role="status">{t('chat.xmppThread.sending')}</p>}
        {!send && !sending && <p className="text-fluux-muted" role="status">{sendBlockLabel()}</p>}
        {reply && !target && !sending && <p className="text-fluux-muted" role="status">
          {t('chat.xmppThread.unavailable')}{' '}
          <button type="button" className="underline" onClick={cancelReply}>{t('common.cancel')}</button>
        </p>}
      </div>
      {direct ? <MessageComposer {...composerProps} /> : <RoomComposer
        {...composerProps}
        roomJid={selection.conversationId}
        threadId={selection.threadId}
        references={references ?? NO_REFERENCES}
        composerRef={composerRef}
        onEditorEdit={(value, edited) => drafts.edit(draftKey, value, edited)}
        onInsertMention={(value, reference) => drafts.insertMention(draftKey, value, reference)}
      />}
    </div>
  )
}
