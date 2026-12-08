import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode, type RefObject } from 'react'
import type { Message, RoomMessage, RoomThreadSendBlockReason } from '@fluux/sdk'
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
import { OpenXmppThreadContext, ThreadDraftOpeners, XmppThreadPanel } from './XmppThreadPanel'
import { directThreadKey, indexDirectThreads, indexRoomThreads, loadedThreadMessages, type ThreadProtection, type ThreadSelection } from './xmppThread'
import { ThreadUnderlayCoveredContext } from './threadUnderlayContext'
import { MIN_DUAL_ROOM_ROW_WIDTH, observeRowWidth, ResizableRightPanel } from './ResizableRightPanel'

function useBelowBreakpoint(enabled: boolean, breakpoint: 'lg' | 'xl'): boolean {
  const media = useMemo(() => enabled && typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia(breakpoint === 'lg' ? '(width < 64rem)' : '(width < 80rem)') : null, [enabled, breakpoint])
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
  /** The visible resident timeline, in its existing order. No thread-specific fetches. */
  xmppMessages?: readonly (Message | RoomMessage)[]
  /** Render the filtered window with the view’s own message renderer. */
  renderXmppList?: (messages: (Message | RoomMessage)[], listId: string) => ReactNode
  /** Room thread index and composer; room access privacy is separate from whispers. */
  xmppRoom?: {
    jid: string; allowHeads: boolean; suppressDelayedHeads: boolean; account: string | null; drafts: RoomThreadDrafts
    sendBlockReason: RoomThreadSendBlockReason | 'offline' | null
    send?: (body: string, threadId: string) => Promise<string>
  }
  xmppDirect?: { jid: string; account: string | null; drafts: RoomThreadDrafts; sendProtection?: ThreadProtection; send: (body: string, threadId: string, protection: ThreadProtection) => Promise<string> }
  composer: ReactNode
  /** Beside the column: dialogs the column opens. */
  columnEnd?: ReactNode
  roomAccessory?: {
    membersOpen: boolean
    openMembers?: () => void
    closeMembers: () => void
    render: (options: { panel: ReactNode; closeThread: () => void; showMembers: boolean; docked: boolean; rowWidth: number }) => ReactNode
  }
  /** Over the view: menus and modals. */
  overlays?: ReactNode
}

/** The layout of a conversation: header, list in its focus zone, mentions and composer. */
export function ConversationThread({
  thread, mainContentRef, mediaAutoLoad, rootClassName, covered, columnClassName,
  header, aboveList, list, xmppMessages, renderXmppList, xmppRoom, xmppDirect, composer, columnEnd, roomAccessory, overlays,
}: ConversationThreadProps) {
  const { t } = useTranslation()
  const { id, find } = thread
  const rootRef = useRef<HTMLDivElement>(null)
  const draftScope = xmppRoom ?? xmppDirect
  const account = draftScope?.account
  const [opened, setOpened] = useState<{
    id: typeof id; account: typeof account; selection: ThreadSelection; opener: HTMLElement | null; returnToMembers: boolean
  } | null>(null)
  const scopedThread = opened?.id === id && opened?.account === account ? opened : null
  const membersOpen = !!roomAccessory?.membersOpen
  const measureRoom = !!roomAccessory && (membersOpen || !!scopedThread)
  const [rowWidth, setRowWidth] = useState(0)
  useLayoutEffect(() => {
    if (measureRoom && rootRef.current) return observeRowWidth(rootRef.current, setRowWidth)
    setRowWidth(0)
  }, [measureRoom])
  // The deployed coexistence breakpoint was xl; a wide viewport can still host a narrow row.
  const belowWide = useBelowBreakpoint(!!roomAccessory, 'xl')
  const canCoexist = !!roomAccessory && !belowWide && rowWidth >= MIN_DUAL_ROOM_ROW_WIDTH && !covered
  const dual = !!scopedThread && membersOpen && canCoexist
  const [hadPair, setHadPair] = useState(false)
  const collapsing = hadPair && !!scopedThread && membersOpen && !canCoexist
  if (hadPair !== dual && !collapsing) setHadPair(dual)
  // Explicitly opening Members in a single-pane layout still replaces the thread. A
  // responsive collapse of an existing pair instead retains the thread and its editor.
  const selected = collapsing || (!covered && (canCoexist || !membersOpen)) ? scopedThread : null
  if (opened && !selected) setOpened(null)
  else if (dual && selected?.returnToMembers) setOpened({ ...selected, returnToMembers: false })
  const restoreThreadFocus = useRef<{ opener: HTMLElement | null } | null>(null)
  const closeMembers = membersOpen && !canCoexist ? roomAccessory?.closeMembers : undefined
  const openXmppThread = useCallback((selection: ThreadSelection, opener: HTMLElement | null) => {
    closeMembers?.()
    setOpened(previous => ({
      id, account, selection, opener,
      returnToMembers: !!closeMembers || (!!previous && previous.id === id && previous.account === account && previous.returnToMembers),
    }))
  }, [id, account, closeMembers])
  const xmppRoomJid = xmppRoom?.jid
  const allowHeads = xmppRoom?.allowHeads
  const suppressDelayedHeads = xmppRoom?.suppressDelayedHeads ?? false
  const roomThreads = useMemo(() => allowHeads && xmppRoomJid && xmppMessages
    ? { jid: xmppRoomJid, ...indexRoomThreads(xmppMessages, xmppRoomJid, suppressDelayedHeads) }
    : undefined, [allowHeads, xmppRoomJid, xmppMessages, suppressDelayedHeads])
  const directJid = xmppDirect?.jid
  const sendProtection = xmppDirect?.sendProtection
  const directThreads = useMemo(() => directJid && xmppMessages
    ? { ...indexDirectThreads(xmppMessages, directJid), sendProtection } : undefined, [directJid, xmppMessages, sendProtection])
  const threadContext = useMemo(() => ({ open: openXmppThread, room: roomThreads, direct: directThreads }), [openXmppThread, roomThreads, directThreads])
  const selection = selected?.selection
  const isRoomThread = selection?.type === 'groupchat' && selection.conversationId === xmppRoomJid
  const directSelection = selection?.type === 'chat' && selection.conversationId === directJid ? selection : undefined
  const head = isRoomThread ? roomThreads?.heads.get(selection.threadId)
    : directSelection ? directThreads?.heads.get(directThreadKey(directSelection)) : undefined
  const messages = useMemo(() => selection && xmppMessages
    ? loadedThreadMessages(xmppMessages, selection, head) : [], [selection, xmppMessages, head])
  const roomSendBlockReason = isRoomThread
    ? xmppRoom?.sendBlockReason ?? (messages.length === 0 ? 'noLoadedMessages' : null) : null
  const sendRoom = isRoomThread && allowHeads && roomSendBlockReason === null ? xmppRoom?.send : undefined
  const sendDirect = messages.length && directSelection && directSelection.protection === sendProtection ? xmppDirect?.send : undefined
  const closeXmppThread = () => {
    const reopenMembers = selected?.returnToMembers && !membersOpen ? roomAccessory?.openMembers : undefined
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
        restoreOnly: isRoomThread && !allowHeads,
        roomSendBlockReason: roomSendBlockReason ?? undefined,
        send: sendRoom ? body => sendRoom(body, selection.threadId)
          : sendDirect && directSelection ? body => sendDirect(body, directSelection.threadId, directSelection.protection) : undefined,
      } : undefined}>
      <MediaAutoloadProvider autoLoad={false}>{renderXmppList(messages, listId)}</MediaAutoloadProvider>
    </XmppThreadPanel>
  ) : null
  // Rooms use their existing drawer below lg; DMs remain an overlay below xl.
  const accessoryOverlay = useBelowBreakpoint(!!panel || membersOpen, roomAccessory ? 'lg' : 'xl')
  const underlayCovered = !!panel && accessoryOverlay
  const lastRoomFocus = useRef<{ target: Element; location: 'members' | 'covered-by-drawer' } | null>(null)
  useLayoutEffect(() => {
    if (!roomAccessory || !selected) return
    if (collapsing) {
      setHadPair(false)
      setOpened({ ...selected, returnToMembers: true })
      roomAccessory.closeMembers()
    }
    // The focused control may already have disappeared. Don't move focus from a
    // surviving control (notably either active editor), or from a foreground modal.
    const focus = lastRoomFocus.current
    if (focus && (document.activeElement === focus.target || document.activeElement === document.body) &&
        ((collapsing && focus.location === 'members') || (underlayCovered && focus.location !== 'members'))) {
      tryFocusVisible(rootRef.current?.querySelector<HTMLElement>('[data-xmpp-thread-panel-stop]'), { preventScroll: true })
    }
  }, [collapsing, roomAccessory, selected, underlayCovered])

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
          <MediaAutoloadProvider autoLoad={mediaAutoLoad}>{list}</MediaAutoloadProvider>
        </OpenXmppThreadContext.Provider>
      </div>}
        composer={<>
        {id && <EasterEggMentions conversationId={id} onReplay={thread.onReplayEasterEgg} />}
        {draftScope && account && (
          <ThreadDraftOpeners type={xmppRoom ? 'groupchat' : 'chat'} account={account} jid={draftScope.jid} drafts={draftScope.drafts} open={openXmppThread} />
        )}
        {composer}
        </>}
      />
    </ConversationColumn>
  )

  return (
    <div
      ref={rootRef}
      data-conversation-thread={id}
      data-room-wide={canCoexist ? '' : undefined}
      className={rootClassName}
      inert={(covered && !collapsing) || undefined}
      aria-hidden={(covered && !collapsing) || undefined}
      onFocusCapture={roomAccessory ? event => {
        const target = event.target as Element
        const location = target.closest('[data-room-accessory="room-members"]') ? 'members'
          : target.closest('[data-xmpp-thread-underlay], [data-right-panel-resize]') ? 'covered-by-drawer' : null
        lastRoomFocus.current = location && { target, location }
      } : undefined}
      onBlurCapture={roomAccessory ? event => {
        if (event.relatedTarget) lastRoomFocus.current = null
      } : undefined}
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
          <ThreadUnderlayCoveredContext.Provider value={underlayCovered}>{column}</ThreadUnderlayCoveredContext.Provider>
          {columnEnd}
        </div>
      ) : <>{column}{columnEnd}</>}
      {roomAccessory ? roomAccessory.render({
        panel, closeThread: closeXmppThread, showMembers: membersOpen && (!panel || dual), docked: !accessoryOverlay, rowWidth,
      }) : panel && (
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
