import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { getStorageScopeJid, type MentionReference, type Message, type MessageRowRef, type Room, type RoomMessage, type RoomThreadSendBlockReason } from '@fluux/sdk'
import { chatStore, roomStore } from '@fluux/sdk/stores'
import { useTranslation } from 'react-i18next'
import { Upload } from 'lucide-react'
import { MediaAutoloadProvider } from '@/contexts'
import { tryFocusVisible } from '@/utils/focusRings'
import type { ConversationThreadLayout } from '@/hooks/useConversationThread'
import { ConversationBody, ConversationColumn } from './ConversationColumn'
import { FindOnPageBar } from './FindOnPageBar'
import { EasterEggMentions } from './EasterEggMentions'
import { EasterEggAnimation } from '../easter-eggs/EasterEggAnimation'
import { JumpToDateDialog } from './JumpToDateDialog'
import { focusConversationActions, isDatePillVisible, observeDatePillsCoveredByFind } from './datePillFocus'
import { threadDraftKey, type RoomThreadDrafts } from './roomThreadDrafts'
import { OpenXmppThreadContext, XmppThreadAvatarsContext, XmppThreadPanel, XmppThreadUnreadContext, type ThreadParticipantAvatar } from './XmppThreadPanel'
import { directThreadKey, indexDirectThreads, indexRoomThreads, loadedThreadMessages, roomThreadReplyTarget, threadOpeners, unreadThreadKeys, type CollapsedThreadTimeline, type RoomThreadReplyTarget, type RoomThreadSelection, type ThreadProtection, type ThreadSelection } from './xmppThread'
import { CollapsedThreadTimelineContext, FoldedThreadReadContext, ThreadUnderlayCoveredContext } from './threadUnderlayContext'
import { ResizableRightPanel } from './ResizableRightPanel'
import { messageTargetRowId } from './messageRowIdentity'
import type { StaticContextLanding } from './useStaticContextLanding'

function useThreadOverlay(open: boolean, room: boolean): boolean {
  const media = useMemo(() => open && typeof window !== 'undefined' && window.matchMedia
    // RoomView's accessory is a drawer below lg (including the dimmed md underlay).
    // The direct-message panel is an overlay below xl.
    ? window.matchMedia(room ? '(width < 64rem)' : '(width < 80rem)') : null, [open, room])
  const subscribe = useCallback((notify: () => void) => {
    media?.addEventListener('change', notify)
    return () => media?.removeEventListener('change', notify)
  }, [media])
  return useSyncExternalStore(subscribe, () => media?.matches ?? false, () => false)
}

interface ConversationThreadProps {
  /** `layout` from useConversationThread. */
  thread: ConversationThreadLayout
  mainContentRef?: RefObject<HTMLElement | null>
  mediaAutoLoad: ComponentProps<typeof MediaAutoloadProvider>['autoLoad']
  /** Classes of the root element, which also takes the drag handlers. */
  rootClassName: string
  /** Hides the whole view from focus and assistive technology while another pane covers it. */
  covered?: boolean
  /** When set, the column and `columnEnd` sit in a wrapper with these classes. */
  columnClassName?: string
  /** Slots a view fills with what is specific to its kind. */
  header: ReactNode
  /** Between the header and the list: banners and dialogs of the conversation. */
  aboveList?: ReactNode
  list: ReactNode
  collapsedTimeline?: CollapsedThreadTimeline
  onXmppMessageSeen?: (rowId: string) => void
  xmppReadRevision?: MessageRowRef
  /** The visible resident timeline, in its existing order. No thread-specific fetches. */
  xmppMessages?: readonly (Message | RoomMessage)[]
  /** Render the filtered window with the view’s own message renderer. */
  renderXmppList?: (messages: (Message | RoomMessage)[], listId: string, landOn: StaticContextLanding, selection: ThreadSelection, acceptedSendId?: string) => ReactNode
  /** Room thread index and composer; room access privacy is separate from whispers. */
  xmppRoom?: {
    room: Room; account: string | null; drafts: RoomThreadDrafts
    sendBlockReason: RoomThreadSendBlockReason | 'offline' | null
    send?: (body: string, selection: RoomThreadSelection, target?: RoomThreadReplyTarget, references?: MentionReference[]) => Promise<string>
    resolveReply?: (selection: RoomThreadSelection, target: RoomThreadReplyTarget) => RoomMessage | undefined
  }
  xmppDirect?: {
    jid: string; account: string | null; drafts: RoomThreadDrafts; sendProtection?: ThreadProtection
    send: (body: string, threadId: string, protection: ThreadProtection) => Promise<string>
    self: ThreadParticipantAvatar; peer: ThreadParticipantAvatar
  }
  composer: ReactNode
  /** Beside the column: dialogs the column opens. */
  columnEnd?: ReactNode
  /** Rooms place Threads and Members in the same accessory slot. */
  roomAccessory?: {
    membersOpen: boolean
    openMembers?: () => void
    closeMembers: () => void
    render: (thread: ReactNode, closeThread: () => void, docked: boolean) => ReactNode
  }
  /** Over the view: menus and modals. */
  overlays?: ReactNode
}

/** The layout of a conversation: header, list in its focus zone, mentions and composer. */
export function ConversationThread({
  thread, mainContentRef, mediaAutoLoad, rootClassName, covered, columnClassName,
  header, aboveList, list, collapsedTimeline, onXmppMessageSeen, xmppReadRevision, xmppMessages, renderXmppList, xmppRoom, xmppDirect, composer, columnEnd, roomAccessory, overlays,
}: ConversationThreadProps) {
  const { t } = useTranslation()
  const { id, find } = thread
  const rootRef = useRef<HTMLDivElement>(null)
  const draftScope = xmppRoom ?? xmppDirect
  const account = draftScope?.account
  const [opened, setOpened] = useState<{
    id: typeof id; account: typeof account; selection: ThreadSelection; opener: HTMLElement | null; rowId: string | undefined; highlight: boolean; returnToMembers: boolean
  } | null>(null)
  // An explicit switch to Members, or a change of view, discards the temporary thread.
  const selected = opened?.id === id && opened?.account === account && !covered && !roomAccessory?.membersOpen ? opened : null
  if (opened && !selected) setOpened(null)
  const activeOpening = useRef(selected)
  useLayoutEffect(() => { activeOpening.current = selected; return () => { activeOpening.current = null } }, [selected])
  const [acceptedSend, setAcceptedSend] = useState<{ opening: typeof selected; id: string }>()
  const acceptThreadSend = async (send: Promise<string>) => {
    const sentId = await send
    if (selected && activeOpening.current === selected) setAcceptedSend({ opening: selected, id: sentId })
    return sentId
  }
  const acceptedSendId = acceptedSend?.opening === selected ? acceptedSend?.id : undefined
  const restoreThreadFocus = useRef<{ opener: HTMLElement | null } | null>(null)
  const closeMembers = roomAccessory?.membersOpen ? roomAccessory.closeMembers : undefined
  const openXmppThread = useCallback((selection: ThreadSelection, opener: HTMLElement | null, rowId: string | undefined, highlight = false) => {
    closeMembers?.()
    setOpened(previous => ({
      id, account, selection, opener, rowId, highlight,
      returnToMembers: !!closeMembers || (!!previous && previous.id === id && previous.account === account && previous.returnToMembers),
    }))
  }, [id, account, closeMembers])
  const avatarRoom = xmppRoom?.room
  const xmppRoomJid = avatarRoom?.jid
  const suppressDelayedHeads = avatarRoom?.isPrivate === true
  const avatarSelf = xmppDirect?.self
  const avatarPeer = xmppDirect?.peer
  const participantAvatars = useMemo(() => ({ room: avatarRoom, self: avatarSelf, peer: avatarPeer }), [avatarRoom, avatarSelf, avatarPeer])
  const roomThreads = useMemo(() => xmppRoomJid && xmppMessages
    ? { jid: xmppRoomJid, ...indexRoomThreads(xmppMessages, xmppRoomJid, suppressDelayedHeads) }
    : undefined, [xmppRoomJid, xmppMessages, suppressDelayedHeads])
  const directJid = xmppDirect?.jid
  const storageScope = getStorageScopeJid()
  const hasThreadPane = !!renderXmppList
  const targetContext = useMemo(() => {
    if (!hasThreadPane || !id || (id !== directJid && id !== xmppRoomJid)) return null
    const readScope = () => {
      if (storageScope !== getStorageScopeJid()) return undefined
      if (id === directJid) {
        const chat = chatStore.getState()
        return chat.activeConversationId === id ? chat : undefined
      }
      const room = roomStore.getState()
      return room.activeRoomJid === id ? room : undefined
    }
    const targetOf = (state: ReturnType<typeof readScope>) =>
      state?.targetMessageId == null ? null : messageTargetRowId(state.targetMessageId)
    const readStateOf = (state: NonNullable<ReturnType<typeof readScope>>) =>
      'conversationMeta' in state ? state.conversationMeta.get(id) : state.roomMeta.get(id)
    return {
      projection: collapsedTimeline,
      openers: collapsedTimeline?.openers ?? threadOpeners(xmppMessages ?? [], {
        type: id === directJid ? 'chat' : 'groupchat', jid: id,
      }),
      canReportSeen: (row: MessageRowRef, measuredTail?: boolean) => {
        const state = readScope()
        return !!state && (collapsedTimeline?.canReportSeen(row, readStateOf(state), measuredTail) ?? true)
      },
      paneReadTarget: (selection: ThreadSelection, visibleIds: readonly string[]) => {
        const state = readScope()
        return state && collapsedTimeline?.paneReadTarget(selection, visibleIds, readStateOf(state))
      },
      // Around-load and user takeover can run before React commits a replacement target.
      storeTarget: {
        current: () => targetOf(readScope()),
        clear: (expected: string) => {
          const state = readScope()
          if (state && targetOf(state) === expected) state.setTargetMessageId(null)
        },
      },
      openTarget: (selection: ThreadSelection, rowId: string) => {
        if (covered || selection.conversationId !== id ||
            selection.conversationId !== (selection.type === 'chat' ? directJid : xmppRoomJid) || !readScope()) return false
        const opener = rootRef.current?.ownerDocument.activeElement
        openXmppThread(selection, opener instanceof HTMLElement && rootRef.current?.contains(opener) ? opener : null, rowId, true)
        return true
      },
    }
  }, [collapsedTimeline, xmppMessages, hasThreadPane, covered, id, storageScope, directJid, xmppRoomJid, openXmppThread])
  const sendProtection = xmppDirect?.sendProtection
  const directThreads = useMemo(() => directJid && xmppMessages
    ? { ...indexDirectThreads(xmppMessages, directJid), sendProtection } : undefined, [directJid, xmppMessages, sendProtection])
  const threadContext = useMemo(() => ({ open: openXmppThread, room: roomThreads, direct: directThreads }), [openXmppThread, roomThreads, directThreads])
  // Subscribe to the order itself: a pointer can refine without changing its named row.
  const readPosition = useSyncExternalStore(xmppRoomJid ? roomStore.subscribe : chatStore.subscribe, () => {
    if (storageScope !== getStorageScopeJid()) return undefined
    const meta = xmppRoomJid ? roomStore.getState().roomMeta.get(xmppRoomJid)
      : directJid ? chatStore.getState().conversationMeta.get(directJid) : undefined
    return meta?.readPointer?.order ?? meta?.historyFloor
  }, () => undefined)
  const unreadThreads = useMemo(() => xmppRoomJid
    ? unreadThreadKeys(xmppMessages, { type: 'groupchat', jid: xmppRoomJid }, readPosition)
    : directJid ? unreadThreadKeys(xmppMessages, { type: 'chat', jid: directJid }, readPosition) : undefined,
  [xmppMessages, xmppRoomJid, directJid, readPosition])
  const selection = selected?.selection
  const isRoomThread = selection?.type === 'groupchat' && selection.conversationId === xmppRoomJid
  const directSelection = selection?.type === 'chat' && selection.conversationId === directJid ? selection : undefined
  const head = isRoomThread ? roomThreads?.heads.get(selection.threadId)
    : directSelection ? directThreads?.heads.get(directThreadKey(directSelection)) : undefined
  const messages = useMemo(() => selection && xmppMessages
    ? loadedThreadMessages(xmppMessages, selection, head) : [], [selection, xmppMessages, head])
  const roomSendBlockReason = isRoomThread
    ? xmppRoom?.sendBlockReason ?? (messages.length === 0 ? 'noLoadedMessages' : null) : null
  const sendRoom = isRoomThread && roomSendBlockReason === null ? xmppRoom?.send : undefined
  const sendDirect = messages.length && directSelection && directSelection.protection === sendProtection ? xmppDirect?.send : undefined
  const closeXmppThread = () => {
    const reopenMembers = selected?.returnToMembers ? roomAccessory?.openMembers : undefined
    restoreThreadFocus.current = reopenMembers ? null : selected
    setOpened(null)
    reopenMembers?.()
  }
  useLayoutEffect(() => {
    const restore = restoreThreadFocus.current
    if (!restore || selected) return
    const { opener } = restore
    restoreThreadFocus.current = null
    const root = rootRef.current
    if (!root || covered || document.activeElement?.closest('[data-modal="true"]')) return
    if (opener && root.contains(opener) && tryFocusVisible(opener, { preventScroll: true })) return
    tryFocusVisible(root.querySelector<HTMLElement>('[data-date-focus-target]'), { preventScroll: true })
  }, [selected, covered])
  useLayoutEffect(() => {
    if (find.isOpen && rootRef.current) return observeDatePillsCoveredByFind(rootRef.current)
  }, [find.isOpen, id])
  const restoreDateFocus = useCallback((opener: HTMLElement | null, jumped: boolean) => {
    const root = rootRef.current
    // An old dialog's cleanup must not focus a conversation opened in the meantime.
    if (!root?.isConnected || root.dataset.conversationThread !== id || root.closest('[inert], [aria-hidden="true"]')) return
    // A foreground modal owns focus even if this lookup finishes behind it.
    const focusedModal = document.activeElement?.closest('[data-modal="true"]')
    if (focusedModal && !focusedModal.querySelector('#jump-to-date')) return
    if (jumped) root.querySelector<HTMLElement>('[data-date-focus-target]')?.focus({ preventScroll: true })
    else if (opener?.matches('[data-date-pill]') && root.contains(opener) && isDatePillVisible(opener)) opener.focus({ preventScroll: true })
    else focusConversationActions(root)
  }, [id])

  const listId = selection && JSON.stringify(['xmpp-thread', account, selection.type, selection.conversationId, selection.threadId,
    ...(selection.type === 'chat' ? [selection.protection] : []),
  ])
  const panel = selection && listId && renderXmppList ? (
    <XmppThreadPanel key={listId} selection={selection} onClose={closeXmppThread}
      composer={draftScope && account && (isRoomThread || directSelection) ? {
        draftKey: threadDraftKey(account, selection),
        drafts: draftScope.drafts,
        roomSendBlockReason: roomSendBlockReason ?? undefined,
        send: sendRoom && isRoomThread ? (body, target, references) => acceptThreadSend(sendRoom(body, selection, target, references))
          : sendDirect && directSelection ? body => acceptThreadSend(sendDirect(body, directSelection.threadId, directSelection.protection)) : undefined,
        roomReply: isRoomThread && xmppRoom?.resolveReply ? {
          targetFor: message => roomThreadReplyTarget(message, selection, suppressDelayedHeads),
          resolve: target => xmppRoom.resolveReply?.(selection, target),
        } : undefined,
      } : undefined}>
      <FoldedThreadReadContext.Provider value={collapsedTimeline && onXmppMessageSeen ? {
        revision: xmppReadRevision,
        onVisibleRows: (visibleIds, isCurrent) => {
          if (activeOpening.current !== selected || !isCurrent()) return
          const rowId = targetContext?.paneReadTarget(selection, visibleIds)
          if (rowId) onXmppMessageSeen(rowId)
        },
      } : null}>
        <ThreadUnderlayCoveredContext.Provider value={thread.isDragging}>
          <MediaAutoloadProvider autoLoad={false}>{renderXmppList(messages, listId, { rowId: selected?.rowId, key: selected, highlight: selected?.highlight, bottom: !selected?.rowId }, selection, acceptedSendId)}</MediaAutoloadProvider>
        </ThreadUnderlayCoveredContext.Provider>
      </FoldedThreadReadContext.Provider>
    </XmppThreadPanel>
  ) : null
  const accessoryOverlay = useThreadOverlay(!!panel || !!roomAccessory?.membersOpen, !!roomAccessory)
  const underlayCovered = !!panel && accessoryOverlay

  const column = (
    <ConversationColumn>
      {header}
      {aboveList}

      <ConversationBody
        list={<div
        ref={mainContentRef as RefObject<HTMLDivElement>}
        tabIndex={0}
        data-date-focus-target
        // `composer-active` hides the per-message hover toolbars while typing via CSS (index.css),
        // instead of threading `isComposing` into every row's `hideToolbar` prop, which re-rendered
        // (and relayouted) the whole non-virtualized list on each typing burst.
        // pt-px and pb-px leave room only for the 1px inset focus outline, so the list and its
        // fades run from the header's bottom line to the composer card.
        className={`focus-zone flex-1 flex flex-col min-h-0 px-1 pb-px pt-px relative${thread.isComposing ? ' composer-active' : ''}`}
        onKeyDown={thread.onKeyDown}
        onMouseMove={thread.onMouseMove}
        onMouseLeave={thread.onMouseLeave}
      >
        {find.isOpen && (
          <FindOnPageBar
            searchText={find.searchText}
            onSearchTextChange={find.setSearchText}
            currentMatchIndex={find.currentMatchIndex}
            totalMatches={find.matchIds.length}
            onNext={find.goToNext}
            onPrev={find.goToPrev}
            onClose={find.close}
          />
        )}
        <OpenXmppThreadContext.Provider value={xmppMessages ? threadContext : null}>
          <XmppThreadUnreadContext.Provider value={unreadThreads}>
            <XmppThreadAvatarsContext.Provider value={participantAvatars}>
              <CollapsedThreadTimelineContext.Provider value={targetContext}>
                <ThreadUnderlayCoveredContext.Provider value={underlayCovered || thread.isDragging}>
                  <MediaAutoloadProvider autoLoad={mediaAutoLoad}>{list}</MediaAutoloadProvider>
                </ThreadUnderlayCoveredContext.Provider>
              </CollapsedThreadTimelineContext.Provider>
            </XmppThreadAvatarsContext.Provider>
          </XmppThreadUnreadContext.Provider>
        </OpenXmppThreadContext.Provider>
      </div>}
        composer={<>
        {id && <EasterEggMentions conversationId={id} onReplay={thread.onReplayEasterEgg} />}
        {composer}
        </>}
      />
    </ConversationColumn>
  )

  return (
    <div
      ref={rootRef}
      data-conversation-thread={id}
      className={rootClassName}
      inert={covered || undefined}
      aria-hidden={covered || undefined}
      {...thread.dragHandlers}
    >
      {/* Drop zone overlay */}
      {thread.isDragging && (
        <div className="absolute inset-0 z-50 bg-fluux-bg/95 backdrop-blur-sm flex items-center justify-center pointer-events-none">
          <div className="flex flex-col items-center gap-4 p-8 border-2 border-dashed border-fluux-brand rounded-xl bg-fluux-bg/50">
            <Upload className="size-12 text-fluux-brand" />
            <p className="text-lg font-medium text-fluux-text">{t('upload.dropToUpload')}</p>
          </div>
        </div>
      )}

      {columnClassName || xmppMessages ? (
        <div data-xmpp-thread-underlay={panel ? '' : undefined} inert={underlayCovered || undefined} aria-hidden={underlayCovered || undefined}
          className={`${columnClassName ?? 'flex flex-col flex-1 min-w-0'}${panel ? (roomAccessory ? ' max-md:invisible' : ' max-xl:invisible') : ''}`}>
          {column}
          {columnEnd}
        </div>
      ) : <>{column}{columnEnd}</>}
      {roomAccessory ? roomAccessory.render(panel, closeXmppThread, !accessoryOverlay) : panel && (
        <ResizableRightPanel docked={!accessoryOverlay} label={t('chat.xmppThread.title')} onClose={closeXmppThread}>
          {panel}
        </ResizableRightPanel>
      )}

      {/* Easter egg animation */}
      {thread.activeAnimation && (
        <EasterEggAnimation animation={thread.activeAnimation.animation} onComplete={thread.clearAnimation} senderName={thread.activeAnimation.senderName} />
      )}
      {thread.jumpToDate && <JumpToDateDialog key={thread.jumpToDate.conversationId} {...thread.jumpToDate} onRestoreFocus={restoreDateFocus} />}
      {overlays}
    </div>
  )
}
