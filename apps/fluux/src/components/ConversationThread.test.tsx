/**
 * @vitest-environment jsdom
 *
 * Behaviour that ChatView and RoomView share: the conversation thread. One case list runs
 * against both real views (describe.each), so a behaviour the two views must keep identical
 * cannot drift in one of them. Source of intent: FLM-571 (move the shared thread code into
 * one component without changing behaviour) under FLM-559's guardrail-first rule.
 *
 * What is faked: the SDK's active-conversation hooks and the live list, composer and header
 * boundaries. The XMPP thread panel's static list and composer run for real, as do message
 * selection, find on page, drag and drop, attachment staging and type to focus.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, createEvent, fireEvent, act, within, waitFor } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { useFocusZones } from '@/hooks/useFocusZones'
import { setPlatformForTesting } from '@/platform'
import type { ComposerInputElement } from './composer/composerInput'
import { formatLocalizedDate } from '@/utils/dateFormat'
import en from '@/i18n/locales/en.json'
import { DirectThreadWriteUncertainError, E2EEManager, InMemoryStorageBackend, RoomThreadSendUnconfirmedError, directThreadHeadId, makeReadPointer, messageRowRef, type ContactIdentity, type Message, type RoomMessage, type Room } from '@fluux/sdk'
import { createRoomThreadDrafts } from './conversation/roomThreadDrafts'
import type { ConversationEncryptionState } from '@/hooks/useConversationEncryptionState'
import type { FindOnPageHandle } from '@/hooks/useFindOnPage'
import type { MessageListProps } from './conversation/MessageList'
import { messageRowId } from './conversation/messageRowIdentity'
import { ThreadUnderlayCoveredContext } from './conversation/threadUnderlayContext'
import { scrollStateManager } from '@/utils/scrollStateManager'
import { isViewportAtBottom } from '@/utils/viewportAtBottom'
import { useSettingsStore } from '@/stores/settingsStore'
import { easterEggMentionStore } from '@/stores/easterEggMentionStore'
import { ChatView } from './ChatView'
import { RoomView } from './RoomView'
import { ModalOverlay } from './ModalOverlay'
import { MODAL_EXIT_MS } from '@/hooks/useModalTransition'

const h = vi.hoisted(() => ({
  chat: null as Record<string, unknown> | null,
  room: null as Record<string, unknown> | null,
  roomObject: null as unknown,
  account: 'me@example.com',
  connectionStatus: 'online',
  listProps: null as unknown,
  realTimeline: false,
  getStoreTarget: undefined as undefined | (() => unknown),
  readListeners: new Set<() => void>(),
  previewListProps: null as unknown,
  composerProps: null as null | Record<string, unknown>,
  headerProps: null as null | Record<string, unknown>,
  focus: undefined as undefined | (() => void),
  reportViewport: undefined as undefined | ((...args: unknown[]) => void),
  triggerAnimation: undefined as unknown as (...args: unknown[]) => void,
  setTargetMessageId: undefined as unknown as (...args: unknown[]) => void,
  findFirstMessageOfDay: vi.fn(),
  referencedRoomRow: undefined as RoomMessage | undefined,
  votePoll: vi.fn(async (..._args: unknown[]) => {}),
  closePoll: vi.fn(async (..._args: unknown[]) => 'result'),
  archiveMessages: { sendReaction: vi.fn(async (_jid: string, _id: string, _emojis: string[], _options: { readCurrent: () => RoomMessage | undefined }) => {}) },
  serverInfo: null as { features: string[] } | null,
  emptySet: new Set<string>(),
  emptyMap: new Map<string, number>(),
  blocked: new Set<string>(),
  contacts: new Map<string, ContactIdentity>(),
  encryption: { kind: 'disabled' } as ConversationEncryptionState,
  e2ee: null as E2EEManager | null,
  ignored: {} as Record<string, import('@fluux/sdk/stores').IgnoredUser[]>,
}))

vi.mock('@/utils/featureFlags', () => ({ isFeatureEnabled: () => false }))

vi.mock('@fluux/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@fluux/sdk')>()
  return {
    ...actual,
    useChatActive: () => h.chat,
    useRoomActive: () => h.room,
    useContactIdentities: () => h.contacts,
    useReferencedMessage: (params: { type: string; id?: string; from?: string; roomJid?: string; cache?: boolean }) => {
      const row = h.referencedRoomRow
      return row && params.type === 'groupchat' && params.cache && params.roomJid === row.roomJid &&
        params.id === row.stanzaId && params.from === row.from ? row : undefined
    },
    useRoomMessageSnapshots: (_jid: string, messages: unknown) => messages,
    useXMPPContext: () => ({ client: {
      e2ee: h.e2ee, messages: h.archiveMessages,
      getRoomThreadSendBlockReason: (room?: Room) => actual.getRoomThreadSendBlockReason(room, h.e2ee),
    } }),
    findFirstMessageOfDay: h.findFirstMessageOfDay,
    useXMPP: () => ({ client: { profile: { fetchProfileDetails: vi.fn().mockResolvedValue(null) } }, sendRawXml: vi.fn(), onStanza: vi.fn(() => vi.fn()), on: vi.fn(() => vi.fn()), setPresence: vi.fn(), xml: vi.fn(), isConnected: () => false, getJid: () => null }),
    useRosterActions: () => ({ addContact: vi.fn(), removeContact: vi.fn(), renameContact: vi.fn() }),
    useBlocking: () => ({ blockJid: vi.fn(), unblockJid: vi.fn() }),
    usePolls: () => ({ sendPoll: vi.fn(), votePoll: h.votePoll, closePoll: h.closePoll }),
    useRoomModeration: () => ({ moderateMessage: vi.fn(), setAffiliation: vi.fn(), setRole: vi.fn() }),
    useRoomManagement: () => ({ setRoomNotifyLevel: vi.fn(), setRoomAvatar: vi.fn(), clearRoomAvatar: vi.fn(), submitRoomConfig: vi.fn(), setSubject: vi.fn(), destroyRoom: vi.fn() }),
    useRoomActions: () => ({ joinRoom: vi.fn(), joinResult: vi.fn(), getRoomInfo: vi.fn(), acknowledgeNonAnonymousRoom: vi.fn(), isNonAnonymousRoomAcknowledged: () => false }),
    useRoomEntity: () => (h.roomObject ? { name: 'Room', nickname: 'Me' } : undefined),
    chatStore: {
      getState: () => ({ triggerAnimation: h.triggerAnimation, setTargetMessageId: h.setTargetMessageId }),
      subscribe: () => () => {},
    },
    getStorageScopeJid: () => h.account,
    currentViewportGeneration: () => 7,
    reportViewport: (...args: unknown[]) => h.reportViewport?.(...args),
  }
})

vi.mock('@fluux/sdk/stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@fluux/sdk/stores')>()
  const subscribe = (listener: () => void) => {
    h.readListeners.add(listener)
    return () => { h.readListeners.delete(listener) }
  }
  return {
    ...actual,
    chatStore: {
      ...actual.chatStore,
      subscribe,
      getState: () => ({ ...actual.chatStore.getState(),
        activeConversationId: (h.chat?.activeConversation as { id: string } | undefined)?.id,
        conversationMeta: new Map([[(h.chat?.activeConversation as { id: string } | undefined)?.id, h.chat]]),
        targetMessageId: h.getStoreTarget ? h.getStoreTarget() : h.chat?.targetMessageId,
        setTargetMessageId: () => (h.chat?.clearTargetMessageId as (() => void) | undefined)?.() }),
    },
    connectionStore: {
      ...actual.connectionStore,
      getState: () => ({ ...actual.connectionStore.getState(), status: h.connectionStatus }),
    },
    ignoreStore: {
      ...actual.ignoreStore,
      getState: () => ({ ...actual.ignoreStore.getState(), ignoredUsers: h.ignored }),
    },
    roomStore: {
      getState: () => ({
        triggerAnimation: h.triggerAnimation, setTargetMessageId: (target: unknown) => target === null
          ? (h.room?.clearTargetMessageId as (() => void) | undefined)?.() : h.setTargetMessageId(target),
        roomMeta: new Map([[(h.roomObject as Room | undefined)?.jid, h.room]]),
        activeRoomJid: (h.roomObject as Room | undefined)?.jid, targetMessageId: h.getStoreTarget ? h.getStoreTarget() : h.room?.targetMessageId,
        activeRoom: () => h.roomObject, activeMessages: () => (h.room as { activeMessages: unknown[] }).activeMessages,
        messages: new Map(h.roomObject ? [[(h.roomObject as Room).jid, h.room?.activeMessages]] : []), getRoom: () => h.roomObject, getDraft: () => '', setDraft: () => {}, clearDraft: () => {}, clearFirstNewMessageId: () => {}, dismissPoll: () => {},
      }),
      subscribe,
    },
  }
})

vi.mock('@fluux/sdk/react', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({ interiorPlacementVersions: h.emptyMap, conversationMeta: new Map([[(h.chat?.activeConversation as { id: string })?.id, h.chat]]) }),
  useRoomStore: (selector: (s: unknown) => unknown) => selector({
    interiorPlacementVersions: h.emptyMap, roomMeta: new Map([[(h.roomObject as Room | undefined)?.jid, h.room]]), getVotedPollIds: () => h.emptySet, getDismissedPollIds: () => h.emptySet,
  }),
  useConnectionStore: (selector: (s: unknown) => unknown) => selector({
    jid: 'me@example.com/resource', ownAvatar: null, ownNickname: 'Me', status: h.connectionStatus, serverInfo: h.serverInfo, httpUploadService: { supportsRetention: false },
  }),
  useBlockingStore: (selector: (s: unknown) => unknown) => selector({ blockedJids: h.blocked }),
  useIgnoreStore: (selector: (s: unknown) => unknown) => selector({ ignoredUsers: h.ignored }),
  useSavedStore: (selector: (s: unknown) => unknown) => selector({ entries: {} }),
  useEventsStore: (selector: (s: unknown) => unknown) => selector({ voiceRequests: [], voiceRequestStatuses: {} }),
  useRosterStore: (selector: (s: unknown) => unknown) => selector({ contacts: new Map() }),
  useContactTime: () => null,
  useLastActivity: () => {},
}))

vi.mock('@/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks')>()),
  useFileUpload: () => ({ uploadFile: vi.fn(), isUploading: false, progress: 0, isSupported: true, error: null, clearError: vi.fn(), maxFileSize: undefined }),
  useLinkPreview: () => ({ processMessageForLinkPreview: vi.fn().mockResolvedValue(undefined) }),
  useMode: () => ({ resolvedMode: 'dark', isDark: true }),
  useConversationDraft: () => React.useState(''),
  useWhisperCounterpartPresent: () => true,
  useRoomOccupantCountBelow: () => true,
}))
vi.mock('@/hooks/useRoomJoinWarning', () => ({ useRoomJoinWarning: () => ({ confirmJoin: () => Promise.resolve(true), warningDialog: null }) }))
vi.mock('@/hooks/useConversationEncryptionState', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useConversationEncryptionState')>()),
  useConversationEncryptionState: () => h.encryption,
}))
vi.mock('@/hooks/useHasHover', () => ({ useHasHover: () => true, hasHover: () => true }))
vi.mock('./easter-eggs/EasterEggAnimation', () => ({ EasterEggAnimation: () => <div data-testid="easter-egg-animation" /> }))
vi.mock('./OccupantPanel', () => ({ OccupantPanel: ({ onFocusClose, onClose }: import('./OccupantPanel').OccupantPanelProps) =>
  <div data-testid="occupant-panel"><button ref={onFocusClose} onClick={onClose}>Close members</button></div> }))

// The list boundary: records its props and draws every row through the view's own renderMessage.
vi.mock('./conversation/MessageList', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./conversation/MessageList')>()
  const { DateSeparator } = await import('./conversation/DateSeparator')
  const { localDayValue } = await import('@fluux/sdk')
  return {
    ...actual,
    MessageList: (props: MessageListProps<Message>) => {
      const covered = React.useContext(ThreadUnderlayCoveredContext)
      if (props.staticRows) {
        h.previewListProps = props
        return <actual.MessageList {...props} />
      }
      h.listProps = props
      if (h.realTimeline) return <div data-testid="list"><actual.MessageList {...props} /></div>
      const rows = props.timeline.messages
      return (
        <div data-testid="list" data-read-suspended={covered}>
          {rows[0] && <DateSeparator date={localDayValue(rows[0].timestamp)} onSelect={props.timeline.window?.onJumpToDate} />}
          {rows.map((m, i) => (
            <div key={messageRowId(m)} data-message-row-id={messageRowId(m)} data-message-id={messageRowId(m)}>
              {props.renderMessage(m, i, rows, false, () => {})}
            </div>
          ))}
        </div>
      )
    },
  }
})

// The composer boundary: records its props and exposes a focus handle.
vi.mock('./MessageComposer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./MessageComposer')>()
  return {
    ...actual,
    MessageComposer: (props: React.ComponentProps<typeof actual.MessageComposer>) => props.retainSubmittedText
      ? <actual.MessageComposer {...props} /> : <StubComposer {...props} />,
  }
  function StubComposer(props: React.ComponentProps<typeof actual.MessageComposer>) {
      h.composerProps = { ...props }
      React.useImperativeHandle(props.ref, () => ({
        focus: () => h.focus?.(),
        getText: () => '',
        setText: () => {},
        placeCaret: () => {},
      }))
      return <div data-testid="composer" />
  }
})

// The header boundary: the thread hands it the search and saved handlers.
vi.mock('./ChatHeader', () => ({
  ChatHeader: (props: Record<string, unknown>) => { h.headerProps = props; return <div data-testid="header"><button type="button" data-header-overflow-trigger>Conversation actions</button></div> },
}))
vi.mock('./RoomHeader', () => ({
  RoomHeader: (props: import('./RoomHeader').RoomHeaderProps) => {
    h.headerProps = { ...props }
    return <div data-testid="header">
      <button type="button" data-header-overflow-trigger>Conversation actions</button>
      <button type="button" onClick={props.onToggleOccupants}>{props.showOccupants ? 'rooms.hideMembers' : 'rooms.showMembers'}</button>
    </div>
  },
}))

// Exercise Lexical's real edit path instead of assigning the textarea value.
if (typeof globalThis.ClipboardEvent === 'undefined') {
  class ClipboardEventShim extends Event {}
  Object.defineProperty(globalThis, 'ClipboardEvent', { value: ClipboardEventShim, configurable: true })
}

// jsdom does not lay out the caret that Lexical scrolls into view.
Range.prototype.getBoundingClientRect ??= () => new DOMRect()

async function pasteThreadText(element: HTMLElement, text: string, start?: number, end = start) {
  const input = element as ComposerInputElement
  act(() => {
    input.focus()
    input.setSelectionRange(start ?? 0, end ?? input.value.length)
  })
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: {
    types: ['text/plain'], getData: (type: string) => type === 'text/plain' ? text : '',
  } })
  await act(async () => { input.dispatchEvent(event) })
}

const ME = 'me@example.com'

function chatMessage(id: string, overrides: Partial<Message> = {}): Message {
  return {
    stanzaId: undefined, originId: undefined, type: 'chat', id, conversationId: 'alice@example.com',
    from: 'alice@example.com', body: `body ${id}`, timestamp: new Date('2024-01-15T10:00:00Z'), isOutgoing: false,
    ...overrides,
  } as Message
}

function roomMessage(id: string, overrides: Partial<RoomMessage> = {}): RoomMessage {
  return {
    stanzaId: undefined, originId: undefined, occupantId: undefined, type: 'groupchat', id,
    roomJid: 'room@conference.example.com', from: 'room@conference.example.com/alice', nick: 'Alice',
    body: `body ${id}`, timestamp: new Date('2024-01-15T10:00:00Z'), isOutgoing: false,
    ...overrides,
  } as RoomMessage
}

function makeRoom(jid: string): Room {
  return {
    jid, name: 'Room', joined: true, nickname: 'Me', occupants: new Map(), typingUsers: new Set(),
    unreadCount: 0, mentionsCount: 0, isBookmarked: false, supportsMAM: true,
    selfOccupant: { nick: 'Me', role: 'participant', affiliation: 'member' },
  } as unknown as Room
}

interface Kind {
  name: 'chat' | 'room'
  /** Conversation ids used to switch between two conversations of this kind. */
  ids: [string, string]
  /** The key reportViewport receives. */
  viewportKind: 'chat' | 'room'
  messages(ownLast?: boolean): Array<Message | RoomMessage>
  /** Points the SDK fake at conversation `id`, with `messages`. */
  activate(id: string, messages: Array<Message | RoomMessage>): void
  /** Renders the view. */
  mount(props?: Record<string, unknown>): ReturnType<typeof render>
  /** What the sidebar offers: the store call the easter egg and reaction pill make. */
  storeSpies: { triggerAnimation: ReturnType<typeof vi.fn>; setTargetMessageId: ReturnType<typeof vi.fn> }
  /** Spies for what the SDK fake hands the view. */
  sdk: { clearFirstNewMessageId: ReturnType<typeof vi.fn>; advanceReadPointer: ReturnType<typeof vi.fn> }
}

const sdk = { clearFirstNewMessageId: vi.fn(), advanceReadPointer: vi.fn() }
const storeSpies = { triggerAnimation: vi.fn(), setTargetMessageId: vi.fn() }

const baseActive = {
  activeMessageIngressVersion: 0, activeTypingUsers: [] as string[], activeAnimation: null,
  clearAnimation: vi.fn(), sendEasterEgg: vi.fn(), sendReaction: vi.fn().mockResolvedValue(undefined),
  sendMessage: vi.fn(), sendCorrection: vi.fn(), retractMessage: vi.fn(), retryMessage: vi.fn(),
  sendChatState: vi.fn(), sendWhisperChatState: vi.fn(), sendWhisper: vi.fn(),
  fetchOlderHistory: vi.fn(), loadMessagesAround: vi.fn(), loadNewer: vi.fn(), recenterToLatest: vi.fn(),
  windowAtLiveEdge: true, continueChatCatchUp: vi.fn(), continueRoomCatchUp: vi.fn(),
  activeHistoryState: undefined, targetMessageId: undefined, clearTargetMessageId: vi.fn(),
  firstNewMessageRow: undefined, firstNewMessageIsProvisional: false, firstNewMessageCount: 0, readPointerRow: undefined,
  isArchived: () => false, archiveConversation: vi.fn(), unarchiveConversation: vi.fn(),
  setDraft: vi.fn(), getDraft: () => '', clearDraft: vi.fn(),
}

const KINDS: Kind[] = [
  {
    name: 'chat',
    ids: ['alice@example.com', 'bob@example.com'],
    viewportKind: 'chat',
    messages: () => [chatMessage('m1'), chatMessage('m2', { isOutgoing: true, from: ME }), chatMessage('m3')],
    activate(id, messages) {
      h.chat = {
        ...baseActive, ...sdk,
        activeConversation: { id, name: id.split('@')[0], type: 'chat', unreadCount: 3 },
        activeMessages: messages,
      }
    },
    mount: (props) => render(<ChatView {...props} />),
    storeSpies, sdk,
  },
  {
    name: 'room',
    ids: ['room@conference.example.com', 'other@conference.example.com'],
    viewportKind: 'room',
    messages: () => [roomMessage('m1'), roomMessage('m2', { isOutgoing: true, nick: 'Me' }), roomMessage('m3')],
    activate(id, messages) {
      const room = makeRoom(id)
      h.roomObject = room
      h.room = { ...baseActive, ...sdk, activeRoom: room, activeMessages: messages }
    },
    mount: (props) => render(<RoomView {...props} />),
    storeSpies, sdk,
  },
]

const roomSendReasons = {
  offline: /Connect to send/,
  joining: /Joining the room/,
  notJoined: /Join the room/,
  encryptedTraffic: /This room has encrypted messages/,
  roleCannotSend: /Your role in the room doesn’t allow/,
  strictEncryption: /Your encryption policy/,
  roomEncryptionPinned: /An encryption method is set/,
  noLoadedMessages: /Load a message from this thread/,
}

async function threadBadgeTranslations() {
  const i18n = createInstance()
  // Load the real copy for the new descriptions without changing other tests' key-based queries.
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  return i18n
}

const root = () => document.querySelector<HTMLElement>('[data-conversation-thread]')!
const listProps = () => h.listProps as MessageListProps<Message>
const composerProps = () => h.composerProps as Record<string, unknown> & {
  replyingTo?: { id: string } | null
  editingMessage?: { id: string } | null
  pendingAttachment?: { file: File } | null
}
/** A send through the composer: the SDK hands back `id`, and the composer reports it as sent. */
async function send(id: string) {
  ;(baseActive.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValue(id)
  await act(async () => { await (h.composerProps!.onSend as (t: string) => Promise<boolean>)('hello') })
}
const callProp = (name: string, ...args: unknown[]) => act(() => { (h.composerProps![name] as (...a: unknown[]) => void)(...args) })

function rowOf(id: string | Message | RoomMessage): HTMLElement {
  const rowId = typeof id === 'string' ? id : messageRowId(id)
  return [...document.querySelectorAll<HTMLElement>('[data-message-row-id]')].find(row => row.dataset.messageRowId === rowId)!
}

/** The row's toolbar button whose icon carries `lucide-<icon>`. */
function toolButton(row: HTMLElement, icon: string): HTMLElement {
  const svg = row.querySelector(`svg.lucide-${icon}`)
  if (!svg) throw new Error(`row ${row.getAttribute('data-message-row-id')} has no ${icon} button`)
  return svg.closest('button') as HTMLElement
}

describe.each(KINDS)('conversation thread: $name view', (kind) => {
  const [firstId, secondId] = kind.ids
  const toolbarOf = (id: string) => rowOf(id).querySelector('[data-message-toolbar]') as HTMLElement
  const droppedFile = () => new File(['x'], 'photo.png', { type: 'image/png' })

  beforeEach(() => {
    vi.clearAllMocks()
    h.referencedRoomRow = undefined
    baseActive.sendMessage.mockReset()
    h.listProps = null
    h.realTimeline = false
    h.getStoreTarget = undefined
    useSettingsStore.setState({ collapseThreads: false })
    h.previewListProps = null
    h.composerProps = null
    h.headerProps = null
    h.serverInfo = null
    h.account = 'me@example.com'
    h.connectionStatus = 'online'
    h.contacts.clear()
    h.blocked.clear()
    h.ignored = {}
    h.encryption = { kind: 'disabled' }
    h.e2ee = null
    h.focus = vi.fn()
    h.reportViewport = vi.fn()
    kind.activate(firstId, kind.messages())
    h.triggerAnimation = storeSpies.triggerAnimation
    h.setTargetMessageId = storeSpies.setTargetMessageId
    easterEggMentionStore.setState({ mentions: new Map() })
    Element.prototype.scrollIntoView = vi.fn()
    URL.createObjectURL = vi.fn(() => 'blob:preview')
    URL.revokeObjectURL = vi.fn()
  })

  afterEach(() => {
    useSettingsStore.setState({ collapseThreads: false })
    vi.useRealTimers()
  })

  describe('explicit XMPP threads', () => {
    const panelRows = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>('[data-message-row-id]')]
    const panelBodies = (panel: HTMLElement) => panelRows(panel).map(row => row.querySelector('[data-message-body]')?.getAttribute('data-message-body'))

    const markRead = (active: Record<string, unknown>, row: Message | RoomMessage) => {
      active.readPointer = makeReadPointer(row, kind.name)
      active.readPointerRow = messageRowRef(row)
    }
    const mainList = () => screen.getByTestId('list')
    const footer = () => mainList().querySelector<HTMLElement>('[data-collapsed-thread-openers]')
    const scrollerAt = (top: number) => {
      const scroller = mainList().querySelector<HTMLElement>('[data-message-list]')!
      Object.defineProperties(scroller, {
        scrollTop: { configurable: true, value: top, writable: true },
        scrollHeight: { configurable: true, value: 1600 },
        clientHeight: { configurable: true, value: 200 },
      })
      return scroller
    }
    const rerender = (view: ReturnType<typeof render>) => {
      const View = kind.name === 'chat' ? ChatView : RoomView
      view.rerender(<View />)
    }

    const collapseFixture = () => {
      const head = kind.name === 'room' ? roomMessage('head', { stanzaId: '1796787719978896' }) : chatMessage('head')
      const roomToken = head.type === 'groupchat' ? head.stanzaId! : directThreadHeadId(head)!
      const replyOptions = { threadId: roomToken, timestamp: new Date(head.timestamp.getTime() + 1000) }
      const hidden = kind.name === 'room'
        ? roomMessage('hidden', { ...replyOptions, occupantId: 'exact-occupant', stanzaId: 'room-reply' })
        : chatMessage('hidden', replyOptions)
      return { head, hidden, ref: messageRowRef(hidden) }
    }

    it('projects only the live list, keeps the loaded count and opens exact hidden targets', async () => {
      h.realTimeline = true
      const { head, hidden, ref } = collapseFixture()
      const loaded = [head, hidden]
      kind.activate(firstId, loaded)
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      markRead(active, hidden)
      const view = kind.mount()
      expect(listProps().timeline.messages).toBe(loaded)
      expect(within(mainList()).getByText(hidden.body)).toBeInTheDocument()
      const open = { name: 'chat.xmppThread.open' }
      const expandedBadge = within(footer()!).getByRole('button', open)
      expect(expandedBadge).toHaveTextContent('2')
      fireEvent.click(expandedBadge)
      const expandedPanel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect(panelBodies(expandedPanel)).toEqual([head.body, hidden.body])
      expect(expandedPanel.querySelector('[data-collapsed-thread-openers]')).toBeNull()
      expect(listProps().timeline.messages).toBe(loaded)
      fireEvent.click(within(expandedPanel).getByRole('button', { name: 'common.close' }))
      act(() => useSettingsStore.getState().setCollapseThreads(true))
      expect(within(mainList()).queryByText(hidden.body)).toBeNull()
      expect(listProps().readMarkers?.readPointerRow).toEqual(ref)
      expect(within(rowOf(head)).getByRole('button', open)).toHaveTextContent('2')
      const opener = within(footer()!).getByRole('button', open)
      expect(opener).toHaveTextContent('2')
      fireEvent.click(opener)
      let panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect(panelBodies(panel)).toEqual([head.body, hidden.body])
      expect((h.previewListProps as MessageListProps<Message>).staticRows?.landOn)
        .toMatchObject({ rowId: undefined, bottom: true, highlight: false })
      fireEvent.click(within(panel).getByRole('button', { name: 'common.close' }))

      act(() => (listProps().handleRef as { current: import('./conversation/messageListBoundary').MessageListHandle | null }).current?.requestMessageTarget(ref))
      panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      await waitFor(() => expect(panelRows(panel)[1]).toHaveClass('message-highlight-persistent'))
      expect(panelRows(panel)[1]).toHaveAttribute('data-message-row-id', messageRowId(hidden))
      expect(baseActive.loadMessagesAround).not.toHaveBeenCalled()
      expect(sdk.clearFirstNewMessageId).not.toHaveBeenCalled()
      expect(sdk.advanceReadPointer).not.toHaveBeenCalledWith(firstId, ref)
      act(() => useSettingsStore.getState().setCollapseThreads(false))
      expect(listProps().timeline.messages).toBe(loaded)
      expect(within(mainList()).getByText(hidden.body)).toBeInTheDocument()
      expect(within(footer()!).getByRole('button', open)).toHaveTextContent('2')
      view.unmount()
    })

    it('rechecks the store target against newly loaded hidden rows even at the same projected count', async () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden, ref } = collapseFixture()
      kind.activate(firstId, [head])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      let resolveAround!: () => void
      const around = vi.fn((_ref: unknown, _signal?: AbortSignal) => new Promise<void>(resolve => { resolveAround = resolve }))
      const consume = vi.fn(() => { active.targetMessageId = undefined })
      markRead(active, hidden)
      Object.assign(active, { targetMessageId: ref, loadMessagesAround: around, clearTargetMessageId: consume })
      const view = kind.mount()
      await waitFor(() => expect(around).toHaveBeenCalledTimes(1))
      expect(around.mock.calls[0]).toEqual(expect.arrayContaining([ref]))
      expect(screen.queryByRole('complementary', { name: 'chat.xmppThread.title' })).toBeNull()
      active.activeMessages = [head, hidden]
      const View = kind.name === 'chat' ? ChatView : RoomView
      view.rerender(<View />)
      await act(async () => resolveAround())
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect((h.previewListProps as MessageListProps<Message>).staticRows?.landOn).toMatchObject({ rowId: messageRowId(hidden), highlight: true })
      expect(panelBodies(panel)).toEqual([head.body, hidden.body])
      expect(consume).toHaveBeenCalledTimes(1)
      expect(around).toHaveBeenCalledTimes(1)
    })

    it.each([false, true])('does not consume a newer live target during takeover (collapse initially %s)', async (initiallyEnabled) => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: initiallyEnabled })
      const { head, hidden, ref } = collapseFixture()
      kind.activate(firstId, [head])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      const around = vi.fn((_target: unknown, _signal?: AbortSignal) => new Promise<void>(() => {}))
      const consume = vi.fn()
      markRead(active, hidden)
      Object.assign(active, { targetMessageId: ref, clearTargetMessageId: consume, loadMessagesAround: around })
      let liveTarget: unknown = ref
      h.getStoreTarget = () => liveTarget
      kind.mount()
      await waitFor(() => expect(around).toHaveBeenCalledTimes(1))
      const signal = around.mock.calls[0][1]!
      expect(signal.aborted).toBe(false)
      if (!initiallyEnabled) act(() => useSettingsStore.getState().setCollapseThreads(true))
      expect(signal.aborted).toBe(false)
      liveTarget = 'a-new-request' // store replacement, deliberately no React commit
      const scroller = mainList().querySelector('[data-message-list]')!
      fireEvent.wheel(scroller, { deltaY: 100 })
      expect(signal.aborted).toBe(true) // takeover really terminated A, it didn't just idle
      expect(consume).not.toHaveBeenCalled()
      expect(screen.queryByRole('complementary', { name: 'chat.xmppThread.title' })).toBeNull()
    })

    it('restores a saved but now-hidden anchor locally without loading history', async () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden, ref } = collapseFixture()
      kind.activate(firstId, [head, hidden])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      markRead(active, hidden)
      scrollStateManager.enterConversation(firstId, 2)
      scrollStateManager.leaveConversation(firstId, 100, 900, 300, { messageId: messageRowId(hidden)!, fraction: 0.5 })
      const view = kind.mount()
      await act(async () => {})
      expect(baseActive.loadMessagesAround).not.toHaveBeenCalled()
      expect(listProps().readMarkers?.readPointerRow).toEqual(ref)
      expect(screen.queryByRole('complementary', { name: 'chat.xmppThread.title' })).toBeNull()
      view.unmount()
      scrollStateManager.clearSavedScrollState(firstId)
    })

    it('revokes cached edge evidence before an unread foreground reply folds', () => {
      const { head, hidden } = collapseFixture()
      kind.activate(firstId, [head])
      const view = kind.mount()
      const markers = listProps().readMarkers!
      const registered = kind.name === 'chat' ? 'conversation' : 'room'
      const handle = listProps().handleRef as { current: { isAtBottom: () => boolean } | null }
      handle.current = { isAtBottom: () => true }
      markers.onLiveEdgeMeasured!(true)
      expect(h.reportViewport).toHaveBeenLastCalledWith(expect.objectContaining({ entityId: firstId }), 7, 'at-edge')
      expect(isViewportAtBottom(registered, firstId)).toBe(true)
      act(() => {
        useSettingsStore.getState().setCollapseThreads(true)
        // No React commit or list geometry change yet. This is the cached answer SDK ingress
        // and the focus registry would consult now, before the next projected render.
        expect(h.reportViewport).toHaveBeenLastCalledWith(expect.objectContaining({ entityId: firstId }), 7, 'away')
        expect(isViewportAtBottom(registered, firstId)).toBe(false)
        kind.activate(firstId, [head, hidden])
      })
      expect(listProps().timeline.messages).toEqual([head])
      markers.onLiveEdgeMeasured!(true)
      expect(h.reportViewport).toHaveBeenLastCalledWith(expect.objectContaining({ entityId: firstId }), 7, 'away')
      listProps().readMarkers!.onSeen!(messageRowId(head)!)
      expect(sdk.advanceReadPointer).toHaveBeenCalledWith(firstId, messageRowRef(head))
      view.unmount()
    })

    it('witnesses the same visible tail at the measured edge without publishing speculative evidence', () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden } = collapseFixture()
      const tail = { ...hidden, threadId: undefined }
      kind.activate(firstId, [head, tail])
      kind.mount()
      const scroll = scrollerAt(1320)
      const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      try {
        vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 200))
        vi.spyOn(rowOf(tail), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 30, 400, 180))
        listProps().readMarkers?.onSeen?.(messageRowId(tail)!)
        fireEvent.scroll(scroll)
        expect(sdk.advanceReadPointer).toHaveBeenCalledWith(firstId, messageRowRef(tail))
        expect(sdk.advanceReadPointer).not.toHaveBeenCalledWith(firstId, messageRowRef(tail), true)
        scroll.scrollTop = 1400
        fireEvent.scroll(scroll)
        fireEvent.scroll(scroll)
        expect(sdk.advanceReadPointer.mock.calls.filter(call => call[2] === true)).toEqual([[firstId, messageRowRef(tail), true]])
        expect(h.reportViewport).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), 'at-edge')
      } finally {
        focus.mockRestore()
      }
    })

    it('folds unread incoming and outgoing replies immediately with no read pointer or reopening', () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden: incoming, ref } = collapseFixture()
      const outgoing = { ...incoming, id: 'own-reply', stanzaId: 'own-stanza', body: 'outgoing reply',
        timestamp: new Date(+incoming.timestamp + 1000), isOutgoing: true }
      kind.activate(firstId, [head])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      const view = kind.mount()
      active.activeMessages = [head, incoming]
      active.firstNewMessageRow = ref
      rerender(view)
      expect(listProps().timeline.messages).toEqual([head])
      expect(listProps().readMarkers?.firstNewRow).toEqual(ref)
      expect(within(mainList()).queryByText(incoming.body)).toBeNull()
      expect(within(mainList()).queryByRole('complementary')).toBeNull()
      expect(sdk.advanceReadPointer).not.toHaveBeenCalled()
      fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.open' }))
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect(panelBodies(panel)).toEqual([head.body, incoming.body])
      active.activeMessages = [head, incoming, outgoing]
      rerender(view)
      expect(listProps().timeline.messages).toEqual([head])
      expect(listProps().readMarkers?.readPointerRow).toBeUndefined()
      expect(within(mainList()).queryByText(outgoing.body)).toBeNull()
      expect(panelBodies(panel)).toEqual([head.body, incoming.body, outgoing.body])
    })

    it.each(['inline', 'footer'])('reacts to the shared read position on the %s indicator without changing the loaded count', placement => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden: incoming } = collapseFixture()
      const newer = new Date(+incoming.timestamp + 1000)
      const own = { ...incoming, id: 'own', stanzaId: 'own', timestamp: newer, isOutgoing: true }
      const otherRows = incoming.type === 'groupchat' ? [
        { ...incoming, id: 'ignored', stanzaId: 'ignored', timestamp: newer, nick: 'Ignored', from: `${firstId}/Ignored` },
        { ...incoming, id: 'ignored-quote', stanzaId: 'ignored-quote', timestamp: newer, replyTo: { id: 'ignored', to: `${firstId}/Ignored` } },
        { ...incoming, id: 'spam', stanzaId: 'spam', timestamp: newer, isRetracted: true, isModerated: true, moderationReason: 'spam' },
        { ...incoming, id: 'private', stanzaId: 'private', timestamp: newer, isPrivate: true },
      ] : []
      kind.activate(firstId, [...(placement === 'inline' ? [head] : []), incoming, own, ...otherRows])
      h.ignored[firstId] = [{ identifier: 'Ignored', displayName: 'Ignored' }]
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      active.historyFloor = incoming.timestamp
      kind.mount()
      const host = placement === 'inline' ? rowOf(head) : footer()!
      const badge = within(host).getByRole('button', { name: 'chat.xmppThread.open' })
      const dot = () => badge.querySelector('[data-xmpp-thread-unread]')
      const description = badge.getAttribute('aria-description')
      expect(dot()).toHaveAttribute('aria-hidden', 'true')
      expect(badge).toHaveAccessibleDescription(/New messages/)
      const count = () => badge.querySelector('[data-xmpp-thread-count]')
      expect(count()?.textContent).toBe(placement === 'inline' ? '3' : '2')

      // Only the existing store snapshot changes: no rerender of the view, new rows or thread cursor.
      act(() => {
        active.readPointer = makeReadPointer(incoming, kind.name)
        h.readListeners.forEach(listener => listener())
      })
      expect(dot()).toBeNull()
      expect(badge).toHaveAccessibleDescription(description!.replace(' · New messages', ''))
      expect(count()?.textContent).toBe(placement === 'inline' ? '3' : '2')
    })

    it.each([false, true])('promotes an older unread thread before the footer cap and drops it when read (collapse %s)', collapseThreads => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads })
      const { hidden: incoming } = collapseFixture()
      const own = Array.from({ length: 5 }, (_, i) => ({
        ...incoming, id: `own-${i}`, stanzaId: `own-${i}`, threadId: `newer-${i}`,
        timestamp: new Date(+incoming.timestamp + i + 1), isOutgoing: true,
      }))
      kind.activate(firstId, [incoming, ...own])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      active.historyFloor = incoming.timestamp
      kind.mount()
      const badges = () => within(footer()!).getAllByRole('button', { name: 'chat.xmppThread.open' })
      expect(badges()).toHaveLength(5)
      const promoted = badges()[0]
      expect(promoted).toHaveAccessibleDescription(/New messages/)
      act(() => {
        active.readPointer = makeReadPointer(incoming, kind.name)
        h.readListeners.forEach(listener => listener())
      })
      expect(badges()).toHaveLength(5)
      expect(promoted).not.toBeInTheDocument()
      expect(footer()!.querySelector('[data-xmpp-thread-unread]')).toBeNull()
    })

    it('uses a focusable content-free opener for a missing head, excluded from bulk copy', () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { hidden } = collapseFixture()
      const normal = kind.messages()[0]
      kind.activate(firstId, [normal, hidden])
      kind.mount()
      const writeText = vi.fn().mockResolvedValue(undefined)
      const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
      try {
        const opener = within(mainList()).getByRole('button', { name: 'chat.xmppThread.open' })
        expect(opener.tabIndex).toBe(0)
        expect(opener.closest('[data-message-row-id]')).toBeNull()
        expect(within(mainList()).queryByText(hidden.body)).toBeNull()
        opener.focus()
        fireEvent.keyDown(opener, { key: 'a', ctrlKey: true })
        fireEvent.keyDown(opener, { key: 'c', ctrlKey: true })
        expect(writeText).toHaveBeenCalledWith(normal.body)
        fireEvent.click(opener)
        const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
        const close = within(panel).getByRole('button', { name: 'common.close' })
        expect(close).toHaveFocus()
        expect(panelBodies(panel)).toEqual([hidden.body])
        fireEvent.click(close)
        expect(opener).toHaveFocus()
      } finally {
        if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor)
        else Reflect.deleteProperty(navigator, 'clipboard')
      }
    })

    it('reads the eligible main row, then the pane reply, then retries the blocked main row', async () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden } = collapseFixture()
      const timestamp = new Date(+hidden.timestamp + 1000)
      const later = kind.name === 'chat' ? chatMessage('later', { timestamp }) : roomMessage('later', { timestamp })
      const oldFields = { threadId: 'other-thread', timestamp: new Date(+head.timestamp - 1000) }
      const olderReply = kind.name === 'chat' ? chatMessage('old-reply', oldFields) : roomMessage('old-reply', oldFields)
      kind.activate(firstId, [olderReply, head, hidden, later])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      active.historyFloor = head.timestamp
      const observers = new Map<Element, IntersectionObserverCallback>()
      vi.stubGlobal('IntersectionObserver', class {
        constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
          if (options?.root instanceof Element) observers.set(options.root, callback)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      })
      const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      try {
        const view = kind.mount()
        const main = mainList().querySelector('[data-message-list]')!
        const observe = (scroller: Element, ...rows: Element[]) => act(() => observers.get(scroller)!(
          rows.map(target => ({ target, isIntersecting: true }) as IntersectionObserverEntry), {} as IntersectionObserver,
        ))
        vi.spyOn(rowOf(head), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 100))
        vi.spyOn(rowOf(later), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 100))
        observe(main, rowOf(head), rowOf(later))
        expect(sdk.advanceReadPointer.mock.calls).toEqual([[firstId, messageRowRef(head)]])
        markRead(active, head)
        rerender(view)
        fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.open' }))
        const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
        const scroller = within(panel).getByRole('region', { name: 'chat.xmppThread.messages' })
        const reply = panelRows(panel)[1]
        vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 200))
        vi.spyOn(reply, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 30, 400, 100))
        expect(sdk.advanceReadPointer).toHaveBeenCalledTimes(1)
        observe(scroller, reply)
        await waitFor(() => expect(sdk.advanceReadPointer).toHaveBeenNthCalledWith(2, firstId, messageRowRef(hidden)))
        markRead(active, hidden)
        rerender(view)
        // No new main intersection event or user scroll is needed after the pane advances.
        await waitFor(() => expect(sdk.advanceReadPointer).toHaveBeenNthCalledWith(3, firstId, messageRowRef(later)))
      } finally {
        focus.mockRestore()
        vi.unstubAllGlobals()
      }
    })

    it.skipIf(kind.name !== 'room').each([false, true])('votes and closes in the room pane, rechecking resident closure (inferred root %s)', async (inferredRoot) => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden } = collapseFixture()
      const poll: NonNullable<RoomMessage['poll']> = {
        title: 'Pick a time', options: [{ emoji: '1️⃣', label: 'Now' }, { emoji: '2️⃣', label: 'Later' }],
        settings: { allowMultiple: false, hideResultsBeforeVote: false },
      }
      const pollFields = { poll, isOutgoing: true, nick: 'Me', from: `${firstId}/Me` }
      const pollRow = { ...(inferredRoot ? head : hidden), ...pollFields }
      const rows = inferredRoot ? [pollRow, hidden] : [head, pollRow]
      kind.activate(firstId, rows)
      const view = kind.mount()
      if (!inferredRoot) expect(screen.queryByText(poll.title)).toBeNull()
      expect(listProps().timeline.messages).toEqual([rows[0]])
      fireEvent.click(within(footer()!).getByRole('button', { name: 'chat.xmppThread.open' }))
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      fireEvent.click(within(panel).getByRole('button', { name: /Now/ }))
      expect(h.votePoll).toHaveBeenCalledWith(firstId, pollRow.stanzaId, '1️⃣', [], poll, false)
      const close = within(panel).getByRole('button', { name: 'Close poll' })
      await act(async () => { fireEvent.click(close) })
      expect(h.closePoll).toHaveBeenCalledWith(firstId, pollRow.stanzaId)
      // A closing result arrives before React commits. Neither stale action may write.
      h.room!.activeMessages = [...rows, roomMessage('poll-result', {
        from: pollRow.from, pollClosed: { title: poll.title, pollMessageId: pollRow.stanzaId!, results: [] },
      })]
      fireEvent.click(within(panel).getByRole('button', { name: /Now/ }))
      await act(async () => { fireEvent.click(close) })
      expect(h.votePoll).toHaveBeenCalledTimes(1)
      expect(h.closePoll).toHaveBeenCalledTimes(1)
      // The result is outside this thread and the original has no pollClosedAt.
      rerender(view)
      expect(within(panel).getByText('Poll closed')).toBeInTheDocument()
      expect(within(panel).getByRole('button', { name: /Now/ })).toBeDisabled()
      expect(within(panel).getByRole('button', { name: /Later/ })).toBeDisabled()
      expect(within(panel).queryByRole('button', { name: 'Close poll' })).toBeNull()
    })

    it('does not discard a saved position when only the projected tail matches the read row', async () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden } = collapseFixture()
      kind.activate(firstId, [head, hidden])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      markRead(active, head)
      // A migrated floor can be newer than the row it names.
      active.readPointer = { ...makeReadPointer(head, kind.name), order: { role: 'floor', timestamp: hidden.timestamp.getTime() + 1 } }
      const anchor = { messageId: 'saved-off-window', fraction: 0.5 }
      const around = vi.fn(() => new Promise<void>(() => {}))
      active.loadMessagesAround = around
      scrollStateManager.enterConversation(firstId, 2)
      scrollStateManager.leaveConversation(firstId, 100, 900, 300, anchor, 'stale-pointer')
      const view = kind.mount()
      expect(listProps().timeline.messages).toEqual([head])
      await waitFor(() => expect(around).toHaveBeenCalledWith({ id: anchor.messageId }, expect.any(AbortSignal)))
      expect(scrollStateManager.getSavedAnchor(firstId)).toEqual(anchor)
      view.unmount()
      scrollStateManager.clearSavedScrollState(firstId)
    })

    it('does not settle a cleared divider over an explicit jump already live in the store', () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden } = collapseFixture()
      const visible = { ...hidden, threadId: undefined }
      kind.activate(firstId, [head, visible])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      markRead(active, visible)
      active.firstNewMessageRow = messageRowRef(visible)
      const view = kind.mount()
      const scroller = scrollerAt(300)
      expect(rowOf(visible).querySelector('[data-new-message-marker]')).toBeInTheDocument()
      h.getStoreTarget = () => 'not-yet-committed-target'
      active.firstNewMessageRow = undefined
      rerender(view)
      expect(rowOf(visible)).toBeInTheDocument()
      expect(scroller.scrollTop).toBe(300)
    })

    it.skipIf(kind.name !== 'room')('does not treat removing the divider’s placement as clearing the canonical divider', () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden } = collapseFixture()
      const reply = { ...hidden, threadId: undefined, nick: 'Muted', from: `${firstId}/Muted` }
      kind.activate(firstId, [head, reply])
      const active = h.room!
      markRead(active, reply)
      active.firstNewMessageRow = messageRowRef(reply)
      const view = kind.mount()
      expect(rowOf(reply).querySelector('[data-new-message-marker]')).toBeInTheDocument()
      const scroller = scrollerAt(300)
      h.ignored = { [firstId]: [{ identifier: 'Muted', displayName: 'Muted' }] }
      rerender(view)
      expect(rowOf(reply)).toBeUndefined()
      expect(listProps().readMarkers?.firstNewRow).toEqual(messageRowRef(reply))
      expect(scroller.scrollTop).toBe(300)
    })

    it('keeps the catch-up action when the only post-gap row is folded', () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const { head, hidden: reply } = collapseFixture()
      kind.activate(firstId, [head, reply])
      const active = (kind.name === 'chat' ? h.chat : h.room)!
      markRead(active, reply)
      const start = head.timestamp.getTime()
      active.activeHistoryState = { gaps: [{ start }] }
      kind.mount()
      fireEvent.click(within(mainList()).getByRole('button', { name: 'chat.loadMissingMessages' }))
      expect(kind.name === 'chat' ? baseActive.continueChatCatchUp : baseActive.continueRoomCatchUp).toHaveBeenCalledWith(start)
      expect(listProps().timeline.messages).toEqual([head])
      expect(rowOf(reply)).toBeUndefined()
    })

    it('shows exact matches in timeline order and leaves the original rows in place', () => {
      const [first, second, third] = kind.messages()
      const threaded = [
        { ...first, threadId: 'Same ID', isDelayed: true },
        { ...second, threadId: 'same ID' },
        { ...third, threadId: 'Same ID', replyTo: { id: first.id } },
        { ...third, id: 'reply-only', body: 'a reply only', replyTo: { id: first.id } },
      ]
      kind.activate(firstId, threaded)
      const view = kind.mount()
      const opener = within(rowOf(first.id)).getByRole('button', { name: 'chat.xmppThread.open' })
      expect(within(screen.getByTestId('list')).getAllByRole('button', { name: 'chat.xmppThread.open' })
        .map(button => button.querySelector('[data-xmpp-thread-count]')?.textContent)).toEqual(['2', '1', '2'])
      fireEvent.click(opener)

      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      const close = within(panel).getByRole('button', { name: 'common.close' })
      expect(close).toHaveFocus()
      expect(panelBodies(panel)).toEqual([first.body, third.body])
      const threadList = h.previewListProps as MessageListProps<Message>
      const firstLanding = threadList.staticRows?.landOn
      expect(firstLanding).toMatchObject({ rowId: undefined, highlight: false, bottom: true })
      expect(threadList.conversationId).not.toBe(listProps().conversationId)
      expect(threadList.timeline).not.toHaveProperty('history')
      expect(threadList.timeline).not.toHaveProperty('window')
      expect(threadList.readMarkers).toBeUndefined()
      expect(threadList.handleRef).not.toBe(listProps().handleRef)
      expect(panel.querySelector('[data-xmpp-thread-trigger]')).toBeNull()
      expect(panel.querySelector('[data-msg-sender]')).toBeInTheDocument()
      expect(screen.getByTestId('list')).toContainElement(opener)
      expect(screen.getAllByTestId('composer')).toHaveLength(1)
      expect(panel).not.toContainElement(screen.getByTestId('composer'))
      if (kind.name === 'chat') expect(within(panel).queryByLabelText('chat.xmppThread.write')).toBeNull()
      expect(baseActive.fetchOlderHistory).not.toHaveBeenCalled()
      expect(baseActive.loadMessagesAround).not.toHaveBeenCalled()

      const View = kind.name === 'chat' ? ChatView : RoomView
      const arrival = { ...third, id: 'new-match', body: 'arrived while open', threadId: 'Same ID' }
      kind.activate(firstId, [...threaded, arrival])
      view.rerender(<View />)
      expect(within(panel).getByText(arrival.body)).toBeInTheDocument()
      expect(opener).toHaveTextContent('3')
      expect((h.previewListProps as MessageListProps<Message>).staticRows?.landOn?.key).toBe(firstLanding?.key)
      fireEvent.keyDown(close, { key: 'Escape' })
      expect(panel).not.toBeInTheDocument()
      expect(opener).toHaveFocus()

      const existing = rowOf(threaded[2]).querySelector('[data-message-toolbar] [data-xmpp-thread-trigger]')!
      expect(existing).toHaveAccessibleName('chat.xmppThread.start')
      fireEvent.click(existing)
      expect(panelBodies(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))).toEqual([first.body, third.body, arrival.body])
      const nextLanding = (h.previewListProps as MessageListProps<Message>).staticRows?.landOn
      expect(nextLanding).toMatchObject({ rowId: messageRowId(threaded[2]), bottom: false })
      expect(nextLanding?.key).not.toBe(firstLanding?.key)
      kind.activate(secondId, threaded.map(message => message.type === 'chat' ? { ...message, conversationId: secondId } : { ...message, roomJid: secondId }))
      view.rerender(<View />)
      expect(screen.queryByRole('complementary', { name: 'chat.xmppThread.title' })).not.toBeInTheDocument()
      kind.activate(firstId, threaded)
      view.rerender(<View />)
      expect(screen.queryByRole('complementary', { name: 'chat.xmppThread.title' })).not.toBeInTheDocument()
    })

    it('shows author and full timestamp on every thread row and leaves native selection and copy available', () => {
      const [first] = kind.messages()
      const rows = [
        { ...first, threadId: 'shared' },
        { ...first, id: 'continuation', threadId: 'shared', body: 'Text to copy', timestamp: new Date(+first.timestamp + 60_000) },
        { ...first, id: 'action', threadId: 'shared', body: '/me waves' },
      ]
      kind.activate(firstId, rows)
      kind.mount()
      const listen = vi.spyOn(HTMLElement.prototype, 'addEventListener')
      try {
        fireEvent.click(within(rowOf(rows[0])).getByRole('button', { name: 'chat.xmppThread.open' }))
        const scroller = screen.getByRole('region', { name: 'chat.xmppThread.messages' })
        expect(listen.mock.calls.some(([event], index) => event === 'copy' && listen.mock.contexts[index] === scroller)).toBe(false)
      } finally {
        listen.mockRestore()
      }
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      const [head, continuation, action] = panelRows(panel)
      // No new Reply on DM threads or room rows without a verified stanza ID.
      expect(within(panel).queryByRole('button', { name: 'chat.reply' })).toBeNull()
      for (const [index, row] of [head, continuation, action].entries()) {
        const liveBubble = rowOf(rows[index]).querySelector('[data-message-time]')!
        const sender = row.querySelector('[data-msg-sender]')!
        expect(sender).toHaveTextContent(kind.name === 'room' ? 'Alice' : 'alice')
        const time = sender.querySelector('time')
        expect(time).toHaveAttribute('datetime', rows[index].timestamp.toISOString())
        expect(time).toHaveTextContent(`${formatLocalizedDate(rows[index].timestamp, 'en')} ${liveBubble.getAttribute('data-message-time')}`)
      }
      const author = kind.name === 'room' ? 'Alice' : 'alice'
      expect(action.querySelector('[data-msg-text]')).toHaveTextContent(/^\*\s*waves$/)
      const liveAction = rowOf(rows[2])
      expect(liveAction.querySelector('[data-msg-sender]')).toBeNull()
      expect(liveAction.querySelector('[data-msg-text]')).toHaveTextContent(`${author} waves`)
      const liveContent = rowOf(rows[1]).querySelector('[data-msg-chrome]')
      expect(liveContent).toHaveAttribute('data-msg-chrome', 'cont')
      expect(liveContent).toHaveClass('touch:select-none', 'touch:[-webkit-touch-callout:none]')
      expect(rowOf(rows[1]).querySelector('[data-msg-sender]')).toBeNull()
      const content = continuation.querySelector('[data-msg-chrome]')!
      expect(content).toHaveClass('select-text', '[-webkit-touch-callout:default]')
      expect(content).not.toHaveClass('touch:select-none')
      const body = within(continuation).getByText(rows[1].body)
      vi.useFakeTimers()
      fireEvent.touchStart(body, { touches: [{}] })
      act(() => vi.advanceTimersByTime(550))
      expect(body).toBeVisible()
      expect(fireEvent.touchEnd(body)).toBe(true)
      expect(fireEvent.contextMenu(body)).toBe(true)
      const range = document.createRange()
      const selection = window.getSelection()!
      range.setStart(within(head).getByText(first.body).firstChild!, 2)
      range.setEnd(body.firstChild!, 'Text to'.length)
      selection.removeAllRanges()
      selection.addRange(range)
      try {
        const selectedText = selection.toString()
        expect(selectedText.startsWith(first.body.slice(2))).toBe(true)
        expect(selectedText.endsWith('Text to')).toBe(true)
        const setData = vi.fn()
        expect(fireEvent.copy(body, { clipboardData: { setData } })).toBe(true)
        expect(setData).not.toHaveBeenCalled()
        expect(selection.toString()).toBe(selectedText)
      } finally {
        selection.removeAllRanges()
      }
    })

    it('opens the keyboard-selected thread and operates the panel with production focus zones', async () => {
      const tab = (shiftKey = false) => expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey })).toBe(false)
      const [first, second, third] = kind.messages().map(message => ({ ...message, threadId: 'shared' }))
      const openedRow = third.type === 'groupchat' ? { ...third, threadId: undefined, stanzaId: 'head-id' } : third
      kind.activate(firstId, [first, second, openedRow])
      const View = kind.name === 'chat' ? ChatView : RoomView
      function Layout() {
        const sidebarList = React.useRef<HTMLDivElement>(null)
        const mainContent = React.useRef<HTMLElement>(null)
        const composer = React.useRef<HTMLDivElement>(null)
        useFocusZones({ sidebarList, mainContent, composer })
        return <><div ref={sidebarList} tabIndex={0}>Sidebar</div><View mainContentRef={mainContent} />
          <div ref={composer} tabIndex={0}>Composer zone</div></>
      }
      render(<Layout />)
      const timeline = document.querySelector<HTMLElement>('[data-date-focus-target]')!
      Object.defineProperty(timeline.closest('[data-conversation-thread]'), 'clientWidth', { value: 800 })
      const opener = within(rowOf(openedRow)).getByRole('button', { name: kind.name === 'room' ? 'chat.xmppThread.start' : 'chat.xmppThread.open' })
      expect(timeline.querySelectorAll('[data-xmpp-thread-trigger][tabindex="0"]')).toHaveLength(0)
      timeline.focus()
      fireEvent.keyDown(timeline, { key: 'ArrowUp' })
      expect(timeline.querySelectorAll('[data-xmpp-thread-trigger][tabindex="0"]')).toHaveLength(1)
      tab()
      expect(opener).toHaveFocus()
      expect(fireEvent.keyDown(opener, { key: 'Enter' })).toBe(true)
      fireEvent.click(opener) // jsdom doesn't dispatch the native button activation
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      const close = within(panel).getByRole('button', { name: 'common.close' })
      const history = within(panel).getByRole('region', { name: 'chat.xmppThread.messages' })
      expect(close).toHaveFocus()
      const resize = screen.getByRole('separator', { name: 'chat.xmppThread.title' })
      tab(true)
      expect(resize).toHaveFocus()
      expect(fireEvent.keyDown(resize, { key: 'ArrowLeft' })).toBe(false)
      expect(resize).toHaveFocus()
      localStorage.removeItem(`fluux:right-panel-width:${kind.name === 'room' ? 'room-thread' : 'dm'}`)
      tab()
      expect(close).toHaveFocus()
      tab()
      expect(history).toHaveFocus()
      for (const key of ['ArrowDown', 'ArrowUp', 'PageDown', ' ']) {
        expect(fireEvent.keyDown(history, { key })).toBe(true)
        expect(history).toHaveFocus()
      }
      expect(h.focus).not.toHaveBeenCalled()
      // Tab through the normal row actions to the thread composer.
      const editor = within(panel).queryByLabelText('chat.xmppThread.write')
      const submit = within(panel).queryByRole('button', { name: 'Send' })
      if (editor) {
        const visited = new Set<Element | null>()
        for (let i = 0; document.activeElement !== editor && i < 15; i++) {
          tab()
          visited.add(document.activeElement)
        }
        if (kind.name === 'room') expect(visited.has(within(history).getByRole('button', { name: 'chat.reply' }))).toBe(true)
        expect(editor).toHaveFocus()
        if (kind.name === 'room') await pasteThreadText(editor, 'thread draft')
        else fireEvent.change(editor, { target: { value: 'thread draft' } })
        tab()
        expect(within(panel).getByRole('button', { name: 'Emoji picker' })).toHaveFocus()
        tab()
        expect(submit).toHaveFocus()
      }
      const composerZone = screen.getByText('Composer zone')
      let lastPanelStop = document.activeElement
      for (let i = 0; document.activeElement !== composerZone && i < 20; i++) {
        lastPanelStop = document.activeElement
        tab()
      }
      expect(composerZone).toHaveFocus()
      expect(panel.contains(lastPanelStop)).toBe(true)
      tab(true)
      expect(lastPanelStop).toHaveFocus()

      // Simulate the responsive underlay; jsdom does not evaluate Tailwind's media rules.
      const underlay = document.querySelector<HTMLElement>('[data-xmpp-thread-underlay]')!
      underlay.style.visibility = 'hidden'
      resize.style.display = 'none'
      tab()
      expect(close).toHaveFocus()
      tab(true)
      expect(lastPanelStop).toHaveFocus()
      // If the opener and timeline remain hidden as the panel closes, don't focus either.
      const focusOpener = vi.spyOn(opener, 'focus')
      const focusTimeline = vi.spyOn(timeline, 'focus')
      fireEvent.keyDown(history, { key: 'Escape' })
      expect(panel).not.toBeInTheDocument()
      expect(focusOpener).not.toHaveBeenCalled()
      expect(focusTimeline).not.toHaveBeenCalled()
    })

    it('suspends only the main timeline in overlay mode and resumes on docking or close', () => {
      const dockQuery = kind.name === 'room' ? '(width < 64rem)' : '(width < 80rem)'
      const media = Object.assign(new EventTarget(), { media: dockQuery, matches: false, onchange: null,
        addListener: vi.fn(), removeListener: vi.fn() }) as MediaQueryList
      const originalMatchMedia = window.matchMedia
      window.matchMedia = query => query === dockQuery ? media : originalMatchMedia.call(window, query)
      const setOverlay = (matches: boolean) => act(() => {
        Object.assign(media, { matches })
        media.dispatchEvent(new Event('change'))
      })
      try {
        const rows = kind.messages().map(message => ({ ...message, threadId: 'shared' }))
        kind.activate(firstId, rows)
        kind.mount()
        const main = screen.getByTestId('list')
        Object.defineProperty(main.closest('[data-conversation-thread]'), 'clientWidth', { value: 800 })
        const opener = within(rowOf(rows[0])).getByRole('button', { name: 'chat.xmppThread.open' })
        fireEvent.click(opener)
        const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
        const underlay = main.closest('[data-xmpp-thread-underlay]')!
        expect(main).toHaveAttribute('data-read-suspended', 'false')
        expect(underlay).not.toHaveAttribute('inert')
        expect(screen.getByRole('separator', { name: 'chat.xmppThread.title' })).toBeInTheDocument()

        setOverlay(true)
        expect(screen.queryByRole('separator', { name: 'chat.xmppThread.title' })).not.toBeInTheDocument()
        expect(main).toHaveAttribute('data-read-suspended', 'true')
        expect(underlay).toHaveAttribute('inert')
        expect(panel.closest('[inert], [aria-hidden="true"]')).toBeNull()
        const history = within(panel).getByRole('region', { name: 'chat.xmppThread.messages' })
        history.focus()
        expect(history).toHaveFocus()
        expect(fireEvent.keyDown(history, { key: 'PageDown' })).toBe(true)

        setOverlay(false)
        expect(main).toHaveAttribute('data-read-suspended', 'false')
        expect(underlay).not.toHaveAttribute('inert')
        expect(screen.getByRole('separator', { name: 'chat.xmppThread.title' })).toBeInTheDocument()
        expect(history).toHaveFocus()

        setOverlay(true)
        fireEvent.click(within(panel).getByRole('button', { name: 'common.close' }))
        expect(main).toHaveAttribute('data-read-suspended', 'false')
        expect(underlay).not.toHaveAttribute('inert')
        expect(opener).toHaveFocus()
      } finally { window.matchMedia = originalMatchMedia }
    })

    if (kind.name === 'chat') it('starts a thread without resending its head and restores drafts only to the same account, peer and token', async () => {
      h.contacts.set(firstId, { jid: firstId, name: 'Alice' } as ContactIdentity)
      const head = Object.freeze(chatMessage('head-id', { originId: 'sender-id', stanzaId: 'only-my-archive-id' }))
      const other = chatMessage('other', { threadId: ' other & Token ' })
      const drafts = createRoomThreadDrafts()
      const view = render(<ChatView directThreadDrafts={drafts} />)
      const refresh = () => view.rerender(<ChatView directThreadDrafts={drafts} />)
      kind.activate(firstId, [head, other]); refresh()
      callProp('onValueChange', 'ordinary draft')
      const start = () => fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = () => within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      const input = () => panel().getByRole('combobox', { name: 'chat.xmppThread.write' })
      const send = () => fireEvent.click(panel().getByRole('button', { name: 'Send' }))
      const close = () => fireEvent.click(panel().getByRole('button', { name: 'common.close' }))
      start()
      expect(panel().getByText(head.body)).toBeInTheDocument()
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
      expect(panel().queryByRole('button', { name: /attach/i })).toBeNull()
      const text = '  /only new text  '
      fireEvent.change(input(), { target: { value: text } })
      baseActive.sendMessage.mockRejectedValueOnce(new DirectThreadWriteUncertainError(new Error('write failed')))
      await act(async () => { send() })
      expect(baseActive.sendMessage).toHaveBeenCalledExactlyOnceWith(firstId, text, { threadId: directThreadHeadId(head), threadProtection: 'cleartext' })
      expect(input()).toHaveValue(text)
      expect(panel().getByRole('alert')).toBeInTheDocument()
      expect(composerProps().value).toBe('ordinary draft')
      close()
      expect(screen.queryByRole('button', { name: /chat\.xmppThread\.open.*conversations\.draft/ })).not.toBeInTheDocument()

      fireEvent.click(within(rowOf(other)).getByRole('button', { name: 'chat.xmppThread.open' }))
      expect(input()).toHaveValue('')
      fireEvent.change(input(), { target: { value: 'Existing token' } })
      baseActive.sendMessage.mockResolvedValueOnce('local-write-id')
      await act(async () => { send() })
      expect(baseActive.sendMessage).toHaveBeenLastCalledWith(firstId, 'Existing token', { threadId: other.threadId, threadProtection: 'cleartext' })
      expect(input()).toHaveValue('')
      close()
      h.account = 'someone-else@example.com'; refresh()
      start()
      expect(input()).toHaveValue('')
      close()
      h.account = ME
      h.contacts.set(secondId, { jid: secondId, name: 'Bob' } as ContactIdentity)
      const otherPeer = { ...head, conversationId: secondId, from: secondId, threadId: directThreadHeadId(head) }
      kind.activate(secondId, [otherPeer]); refresh()
      fireEvent.click(within(rowOf(otherPeer)).getByRole('button', { name: 'chat.xmppThread.open' }))
      expect(input()).toHaveValue('')
      close()
      kind.activate(firstId, [head, other]); refresh()
      start()
      expect(input()).toHaveValue(text)
    })

    if (kind.name === 'chat') it('makes a protected DM thread read-only when encryption is locked, overridden or blocked', () => {
      h.contacts.set(firstId, { jid: firstId, name: 'Alice' } as ContactIdentity)
      const threaded = chatMessage('protected', { threadId: 'token', threadIsProtected: true,
        securityContext: { protocolId: 'openpgp', trust: 'verified' } })
      h.encryption = { kind: 'keyLocked' }
      kind.activate(firstId, [threaded])
      const view = kind.mount()
      fireEvent.click(within(rowOf(threaded)).getByRole('button', { name: 'chat.xmppThread.open' }))
      const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      expect(panel.queryByRole('combobox')).toBeNull()
      h.encryption = { kind: 'plaintextForced' }
      view.rerender(<ChatView />)
      expect(panel.queryByRole('combobox')).toBeNull()
      h.encryption = { kind: 'encrypted', protocolId: 'openpgp', displayName: 'OpenPGP', trust: 'verified' }
      view.rerender(<ChatView />)
      expect(panel.getByRole('combobox')).toBeInTheDocument()
      h.blocked.add(firstId)
      view.rerender(<ChatView />)
      expect(panel.queryByRole('combobox')).toBeNull()
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
    })

    if (kind.name === 'room') it('does not take focus back after a slow accepted thread send', async () => {
      const head = roomMessage('head', { stanzaId: 'room-token' })
      kind.activate(firstId, [head])
      let accept!: (id: string) => void
      baseActive.sendMessage.mockReturnValueOnce(new Promise<string>(resolve => { accept = resolve }))
      render(<><RoomView /><button>Outside thread</button></>)
      fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      const input = panel.getByRole('combobox', { name: 'chat.xmppThread.write' })
      await pasteThreadText(input, 'Slow send')
      fireEvent.click(panel.getByRole('button', { name: 'Send' }))
      expect(input).toHaveFocus()
      const outside = screen.getByRole('button', { name: 'Outside thread' })
      outside.focus()
      await act(async () => { accept('reply-id') })
      expect(input).toHaveValue('')
      expect(outside).toHaveFocus()
      expect((h.previewListProps as MessageListProps<RoomMessage>).staticRows?.acceptedSendId).toBe('reply-id')
      expect(listProps().staticRows).toBeUndefined()
    })

    if (kind.name === 'room') it('starts from a verified head, preserves the main draft, and submits only thread text', async () => {
      const token = 'X& Room-id'
      const head = Object.freeze(roomMessage('head-client-id', { stanzaId: token, originId: 'head-origin-id' }))
      kind.activate(firstId, [head])
      let reject!: (error: Error) => void
      const pending = new Promise<string>((_resolve, fail) => { reject = fail })
      baseActive.sendMessage.mockReturnValueOnce(pending).mockResolvedValueOnce('new-reply')
      const view = kind.mount()
      callProp('onValueChange', 'main draft')
      const start = within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' })
      fireEvent.click(start)
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect(panelRows(panel)[0]).toHaveTextContent(head.body)
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
      const input = within(panel).getByRole('combobox', { name: 'chat.xmppThread.write' })
      const submit = within(panel).getByRole('button', { name: 'Send' })
      const form = submit.closest('form')!
      await pasteThreadText(input, '  ')
      expect(submit).toBeDisabled()
      fireEvent.submit(form)
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
      expect(panel.querySelector('input[type="file"]')).toBeNull()
      const dataTransfer = { types: ['Files'], files: [new File(['x'], 'attachment.png')] }
      const threadRow = panelRows(panel)[0]
      fireEvent.dragEnter(threadRow, { dataTransfer })
      expect(screen.queryByText(/drop.*upload/i)).toBeNull()
      fireEvent.drop(threadRow, { dataTransfer })
      fireEvent.drop(input, { dataTransfer })
      expect(h.composerProps?.pendingAttachment).toBeFalsy()
      await pasteThreadText(input, '  Thread text!  ')
      fireEvent.submit(form)
      fireEvent.submit(form)
      expect(baseActive.sendMessage).toHaveBeenCalledExactlyOnceWith(firstId, 'Thread text!', { threadId: token })
      expect(input).toHaveFocus()
      expect(submit).toBeDisabled()
      const close = () => fireEvent.click(screen.getByRole('button', { name: 'common.close' }))
      close()
      fireEvent.click(start)
      const reopened = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      const reopenedInput = within(reopened).getByRole('combobox', { name: 'chat.xmppThread.write' })
      expect(reopenedInput).toHaveValue('  Thread text!  ')
      expect(reopenedInput).toHaveAttribute('aria-readonly', 'true')
      fireEvent.submit(reopenedInput.closest('form')!)
      expect(baseActive.sendMessage).toHaveBeenCalledTimes(1)
      close()
      await act(async () => { reject(new Error('Room rejected the thread message')) })
      fireEvent.click(start)
      const failedPanel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      const failedInput = within(failedPanel).getByRole('combobox', { name: 'chat.xmppThread.write' })
      expect(within(failedPanel).getByRole('alert')).toHaveTextContent('chat.xmppThread.failed')
      expect(failedInput).toHaveValue('  Thread text!  ')
      await act(async () => { fireEvent.submit(failedInput.closest('form')!) })
      expect(baseActive.sendMessage).toHaveBeenCalledTimes(2)
      expect(failedInput).toHaveValue('')
      expect(h.composerProps?.value).toBe('main draft')

      const echo = roomMessage('new-reply', { threadId: token, isOutgoing: true, body: 'Thread text!' })
      kind.activate(firstId, [head, echo])
      view.rerender(<RoomView />)
      expect(panelRows(failedPanel)).toHaveLength(2)
      expect(within(failedPanel).getByText(echo.body)).toBeInTheDocument()
      expect(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.open' })).toBeInTheDocument()
      expect(head).not.toHaveProperty('threadId')
    })

    if (kind.name === 'room') it('shows an existing stanza reply without a quoted fallback in the thread panel', () => {
      const head = roomMessage('quote-head', { stanzaId: 'quoted-archive-id', body: 'Original wording' })
      const reply = roomMessage('thread-reply', {
        threadId: 'quoted-archive-id', stanzaId: 'reply-archive-id',
        replyTo: { id: 'quoted-archive-id', to: head.from },
      })
      h.referencedRoomRow = head
      kind.activate(firstId, [head, reply])
      kind.mount()
      fireEvent.click(within(rowOf(reply)).getByRole('button', { name: 'chat.xmppThread.open' }))
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect(within(panelRows(panel)[1]).getByText('Original wording')).toBeVisible()
      expect(within(panel).queryByText('Original message not found')).toBeNull()
    })

    if (kind.name === 'room') it('uses the ordinary toolbar to react to the selected archived thread row', async () => {
      const head = roomMessage('head', { stanzaId: 'room-head' })
      const selected = roomMessage('reply', { stanzaId: 'room-reply', threadId: 'room-head' })
      kind.activate(firstId, [head, selected])
      kind.mount()
      fireEvent.click(within(rowOf(selected)).getByRole('button', { name: 'chat.xmppThread.open' }))
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      const toolbar = panelRows(panel)[1].querySelector<HTMLElement>('[data-message-toolbar]')!
      expect(within(toolbar).getAllByRole('button', { name: 'chat.reactWith' })).toHaveLength(3)
      await act(async () => { fireEvent.click(within(toolbar).getByText('👍')) })
      expect(h.archiveMessages.sendReaction).toHaveBeenCalledWith(firstId, 'room-reply', ['👍'], { readCurrent: expect.any(Function) })
      expect(h.archiveMessages.sendReaction.mock.lastCall?.[3].readCurrent()).toMatchObject({ id: 'reply', stanzaId: 'room-reply' })
      expect(panel.querySelector('[data-xmpp-thread-trigger]')).toBeNull()
    })

    if (kind.name === 'room') it('completes at the caret and retries a scoped mention with updated offsets', async () => {
      const head = roomMessage('head', { stanzaId: 'mention-token' })
      const other = roomMessage('other', { stanzaId: 'other-token', nick: 'Alina' })
      const drafts = createRoomThreadDrafts()
      kind.activate(firstId, [head, other])
      let reject!: (error: Error) => void
      baseActive.sendMessage.mockReturnValueOnce(new Promise<string>((_, fail) => { reject = fail })).mockResolvedValueOnce('echo')
      kind.mount({ roomThreadDrafts: drafts })
      callProp('onValueChange', 'main draft')
      const open = (row: RoomMessage) => fireEvent.click(within(rowOf(row)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = () => within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      const editor = () => panel().getByRole<ComposerInputElement>('combobox', { name: 'chat.xmppThread.write' })
      const key = (key: string) => fireEvent.keyDown(editor(), { key, code: key })
      open(head)
      await pasteThreadText(editor(), '  🙂  later  ')
      await pasteThreadText(editor(), '@Al', '  🙂 '.length)
      expect(panel().getByRole('listbox', { name: 'rooms.mentionSuggestions' })).toBeVisible()
      expect(key('Escape')).toBe(false)
      expect(panel().queryByRole('listbox')).toBeNull()
      // Editing a fresh trigger opens the same ranked list again; arrows and
      // Tab are consumed here and never move to the main composer or send.
      await pasteThreadText(editor(), '@Al', '  🙂 '.length, '  🙂 @Al'.length)
      // An identical editor edit does not create a new typing query.
      expect(panel().queryByRole('listbox')).toBeNull()
      await pasteThreadText(editor(), '  🙂  later  ')
      await pasteThreadText(editor(), '@Al', '  🙂 '.length)
      // The ordinary room list includes @all before the member matches.
      expect(key('ArrowDown')).toBe(false)
      expect(key('ArrowDown')).toBe(false)
      expect(panel().getByRole('option', { name: /@Alina$/, selected: true }).id).toBe(editor().getAttribute('aria-activedescendant'))
      expect(key('Tab')).toBe(false)
      await waitFor(() => expect(editor().selectionStart).toBe('  🙂 @Alina '.length))
      expect(editor()).toHaveFocus()
      expect(editor().value).toBe('  🙂 @Alina later  ')
      expect(editor().querySelector('[data-mention]')).toHaveTextContent('@Alina')
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
      const ref = { begin: '🙂 '.length, end: '🙂 @Alina'.length, type: 'mention', uri: `xmpp:${firstId}/Alina` }
      key('Enter')
      expect(baseActive.sendMessage).toHaveBeenNthCalledWith(1, firstId, '🙂 @Alina later', { threadId: head.stanzaId, references: [ref] })
      expect(editor()).toHaveAttribute('contenteditable', 'false')
      open(other)
      expect(editor().value).toBe('')
      expect(editor().querySelector('[data-mention]')).toBeNull()
      await act(async () => { reject(new Error('Room rejected the thread message')) })
      open(head)
      expect(panel().getByRole('alert')).toHaveTextContent('chat.xmppThread.failed')
      expect(editor().value).toBe('  🙂 @Alina later  ')
      expect(editor().querySelector('[data-mention]')).toHaveTextContent('@Alina')
      expect(panel().queryByRole('listbox')).toBeNull()
      await pasteThreadText(editor(), 'hi ', 2)
      await act(async () => { key('Enter') })
      expect(baseActive.sendMessage).toHaveBeenNthCalledWith(2, firstId, 'hi 🙂 @Alina later', {
        threadId: head.stanzaId, references: [{ ...ref, begin: ref.begin + 3, end: ref.end + 3 }],
      })
      expect(editor().value).toBe('')
      expect(drafts.store.getState().size).toBe(0)
      expect(h.composerProps?.value).toBe('main draft')
    })

    if (kind.name === 'room') it('keeps mobile Enter as a newline with mention suggestions open', async () => {
      const restore = setPlatformForTesting({ shell: 'mobile', os: 'ios' })
      try {
        const head = roomMessage('head', { stanzaId: 'mention-token' })
        kind.activate(firstId, [head])
        kind.mount()
        fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
        const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
        const editor = panel.getByRole<ComposerInputElement>('combobox', { name: 'chat.xmppThread.write' })
        await pasteThreadText(editor, '@Ali')
        expect(panel.getByRole('option', { name: /@Alice$/ })).toBeVisible()
        await act(async () => { fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' }) })
        expect(editor.value).toBe('@Ali\n')
        expect(editor.querySelector('[data-mention]')).toBeNull()
        expect(baseActive.sendMessage).not.toHaveBeenCalled()
      } finally { restore() }
    })

    if (kind.name === 'room') it('keeps Members navigation in the room header and remembers separate sidebar widths', () => {
      const width = window.innerWidth
      window.innerWidth = 1100
      try {
        const head = roomMessage('head', { stanzaId: 'room-token' })
        const other = roomMessage('other', { stanzaId: 'other-token' })
        kind.activate(firstId, [head, other])
        function Layout() {
          const [members, setMembers] = React.useState(false)
          return <RoomView showOccupants={members} onShowOccupantsChange={setMembers} />
        }
        render(<Layout />)
        Object.defineProperty(root(), 'clientWidth', { value: 800 })
        const threadOpener = (row: RoomMessage) => within(rowOf(row)).getByRole('button', { name: 'chat.xmppThread.start' })
        const threadPanel = () => screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
        const closeThread = () => within(threadPanel()).getByRole('button', { name: 'common.close' })
        const resize = (name: string) => screen.getByRole('separator', { name })
        const members = () => screen.queryByTestId('occupant-panel')
        const closeMembers = () => screen.getByRole('button', { name: 'Close members' })
        const membersToggle = (showing = false) => within(screen.getByTestId('header')).getByRole('button', {
          name: showing ? 'rooms.hideMembers' : 'rooms.showMembers',
        })

        fireEvent.click(membersToggle())
        const slot = members()?.closest('[data-room-accessory]')
        expect(resize('rooms.members')).toHaveAttribute('aria-valuenow', '256')
        fireEvent.keyDown(resize('rooms.members'), { key: 'ArrowLeft' })

        fireEvent.click(threadOpener(head))
        expect(members()).toBeNull()
        expect(threadPanel().closest('[data-room-accessory]')).toBe(slot)
        expect(within(closeThread().closest('header')!).getAllByRole('button')).toEqual([closeThread()])
        expect(closeThread()).toHaveFocus()
        expect(resize('chat.xmppThread.title')).toHaveAttribute('aria-valuenow', '416')
        fireEvent.keyDown(resize('chat.xmppThread.title'), { key: 'ArrowLeft' })
        fireEvent.click(threadOpener(other))
        fireEvent.keyDown(resize('chat.xmppThread.title'), { key: 'Escape' })
        expect(members()?.closest('[data-room-accessory]')).toBe(slot)
        expect(closeMembers()).toHaveFocus()
        expect(resize('rooms.members')).toHaveAttribute('aria-valuenow', '272')

        fireEvent.click(closeMembers())
        fireEvent.click(threadOpener(head))
        expect(resize('chat.xmppThread.title')).toHaveAttribute('aria-valuenow', '432')
        fireEvent.click(closeThread())
        expect(members()).toBeNull()
        expect(threadOpener(head)).toHaveFocus()

        fireEvent.click(threadOpener(head))
        const panel = threadPanel()
        membersToggle().focus()
        fireEvent.click(membersToggle())
        expect(panel).not.toBeInTheDocument()
        expect(membersToggle(true)).toHaveFocus()
        expect(resize('rooms.members')).toHaveAttribute('aria-valuenow', '272')
        fireEvent.click(membersToggle(true))
        expect(members()).toBeNull()
      } finally {
        window.innerWidth = width
        localStorage.removeItem('fluux:right-panel-width:room-members')
        localStorage.removeItem('fluux:right-panel-width:room-thread')
      }
    })

    if (kind.name === 'room') it('starts a thread from the message action menu without sending', () => {
      const head = roomMessage('head', { stanzaId: 'room-id' })
      kind.activate(firstId, [head, roomMessage('later')])
      kind.mount()
      fireEvent.contextMenu(within(rowOf(head)).getByText(head.body))
      const menu = screen.getByRole('menu')
      const start = within(menu).getByRole('button', { name: 'chat.xmppThread.start' })
      fireEvent.click(start)
      expect(menu).not.toBeInTheDocument()
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect(panelRows(panel)[0]).toHaveTextContent(head.body)
      expect(within(panel).getByRole('button', { name: 'common.close' })).toHaveFocus()
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
    })

    if (kind.name === 'room') it.each([false, true])('threads groupchat, not whispers, with room isPrivate=%s', async isPrivate => {
      const token = 'Room&Token'
      const common = { threadId: token }
      const head = Object.freeze(roomMessage('head', { stanzaId: token, timestamp: new Date('2024-01-16T10:00:00Z') }))
      const explicit = roomMessage('explicit', { ...common, stanzaId: 'different-token' })
      const alias = roomMessage(token, { originId: token })
      const invalid = roomMessage('wrong-authority', { from: 'alice@example.com', stanzaId: token })
      const nested = roomMessage('would-be-nested', { threadId: 'different-token' })
      const whisper = roomMessage('whisper', { ...common, isPrivate: true, whisperWith: 'Alice' })
      const wrongCase = roomMessage('wrong-case', { threadId: token.toLowerCase() })
      const second = roomMessage('second', common)
      kind.activate(firstId, [explicit, alias, invalid, head, second, nested, wrongCase, whisper])
      ;(h.roomObject as Room).isPrivate = isPrivate
      baseActive.sendMessage.mockResolvedValueOnce('sent')
      kind.mount()
      expect(within(rowOf(explicit)).getByRole('button', { name: 'chat.xmppThread.start' })).toBeInTheDocument()
      for (const row of [alias, invalid, whisper]) {
        expect(within(rowOf(row)).queryByRole('button', { name: /chat\.xmppThread\.(start|open)/ })).toBeNull()
      }
      const headIndicator = within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.open' })
      fireEvent.click(headIndicator)
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      const bodies = () => panelBodies(panel)
      expect(bodies()).toEqual([head.body, explicit.body, second.body])
      fireEvent.keyDown(within(panel).getByRole('combobox', { name: 'chat.xmppThread.write' }), { key: 'Escape' })
      fireEvent.click(within(rowOf(nested.id)).getByRole('button', { name: 'chat.xmppThread.open' }))
      expect(panelRows(screen.getByRole('complementary'))).toHaveLength(1)
      fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'common.close' }))
      fireEvent.click(within(rowOf(explicit)).getByRole('button', { name: 'chat.xmppThread.open' }))
      await pasteThreadText(within(screen.getByRole('complementary')).getByRole('combobox', { name: 'chat.xmppThread.write' }), '/kick literal thread text')
      await act(async () => { fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Send' })) })
      expect(baseActive.sendMessage).toHaveBeenCalledExactlyOnceWith(firstId, '/kick literal thread text', { threadId: token })
      expect(head).not.toHaveProperty('threadId')
      expect(baseActive.fetchOlderHistory).not.toHaveBeenCalled()
      expect(baseActive.loadMessagesAround).not.toHaveBeenCalled()
    })

    if (kind.name === 'room') it('quotes the chosen room thread row and clears both text and quote only when the send resolves', async () => {
      const token = ' Exact & Thread '
      const head = roomMessage('shared-client-id', { stanzaId: token })
      const selected = roomMessage('shared-client-id', {
        stanzaId: 'selected-room-id', threadId: token, from: `${firstId}/Bob`, nick: 'Bob', body: 'Selected body',
      })
      const other = roomMessage('other-thread', { stanzaId: 'other-room-id' })
      const drafts = createRoomThreadDrafts()
      let accept!: (id: string) => void
      baseActive.sendMessage.mockReturnValueOnce(new Promise<string>(resolve => { accept = resolve }))
      kind.activate(firstId, [head, selected, other])
      kind.mount({ roomThreadDrafts: drafts })
      const open = (row: RoomMessage, action: 'start' | 'open') => fireEvent.click(within(rowOf(row)).getByRole('button', { name: `chat.xmppThread.${action}` }))
      const panel = () => screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      const editor = () => within(panel()).getByRole('combobox', { name: 'chat.xmppThread.write' })
      const mainReply = h.composerProps?.replyingTo
      open(head, 'open')
      const replyRow = panelRows(panel())[1]
      const reply = within(replyRow).getByRole('button', { name: 'chat.reply' })
      const overlay = reply.closest('[data-message-toolbar]')!
      expect(overlay).toBe(replyRow.querySelector('[data-message-toolbar]'))
      expect(overlay).toHaveClass('opacity-0')
      const bubble = overlay.closest('[data-message-body]')!
      fireEvent.mouseEnter(bubble)
      await waitFor(() => expect(overlay).toHaveClass('opacity-100'))
      fireEvent.mouseLeave(bubble)
      await waitFor(() => expect(overlay).toHaveClass('opacity-0'))
      const tap = createEvent.click(bubble, { detail: 1 })
      Object.defineProperty(tap, 'pointerType', { value: 'touch' })
      fireEvent(bubble, tap)
      expect(overlay).toHaveClass('block', 'opacity-100')
      fireEvent.click(reply)
      expect(editor()).toHaveFocus()
      expect(within(panel()).getByText('Replying to Bob')).toBeVisible()
      expect(h.composerProps?.replyingTo).toBe(mainReply)
      expect(panel().querySelector('[data-xmpp-thread-trigger]')).toBeNull()
      await pasteThreadText(editor(), '  🙂 @Bo')
      expect(fireEvent.keyDown(editor(), { key: 'Enter', code: 'Enter' })).toBe(false)
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
      expect(editor().querySelector('[data-mention]')).toHaveTextContent('@Bob')
      open(other, 'start')
      expect(editor()).toHaveValue('')
      expect(within(panel()).queryByText('Replying to Bob')).toBeNull()
      open(head, 'open')
      expect(editor()).toHaveValue('  🙂 @Bob ')
      expect(editor().querySelector('[data-mention]')).toHaveTextContent('@Bob')
      expect(within(panel()).getByText('Replying to Bob')).toBeVisible()
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
      await act(async () => { fireEvent.click(within(panel()).getByRole('button', { name: 'Send' })) })
      expect(baseActive.sendMessage).toHaveBeenCalledExactlyOnceWith(firstId, '🙂 @Bob', {
        threadId: token,
        references: [{ begin: 3, end: 7, type: 'mention', uri: `xmpp:${firstId}/Bob` }],
        replyTo: { message: { ...selected, isPrivate: false } },
        validateRoomThreadQuoteBeforeWrite: expect.any(Function),
      })
      expect(baseActive.sendMessage.mock.calls[0][2].validateRoomThreadQuoteBeforeWrite()).toBe(true)
      expect(baseActive.sendWhisper).not.toHaveBeenCalled()
      expect(editor()).toHaveValue('  🙂 @Bob ')
      expect(within(panel()).getByRole('button', { name: 'common.cancel' })).toBeDisabled()
      await act(async () => { accept('matching-echo') })
      expect(editor()).toHaveValue('')
      expect(within(panel()).queryByText('Replying to Bob')).toBeNull()
      expect(drafts.store.getState().size).toBe(0)
    })

    if (kind.name === 'room') it.each([
      ['an alias with a different room ID', { stanzaId: 'different-room-id' }],
      ['a whisper', { isPrivate: true }],
      ['a different opaque token', { threadId: 'exact token' }],
      ['a foreign room row', { roomJid: secondId }],
      ['a different occupant', { from: `${firstId}/Other` }],
      ['an edited message', { isEdited: true }],
      ['a retracted message', { isRetracted: true }],
      ['an unreadable message', { encryptedPayload: 'ciphertext' }],
      ['a duplicate room ID', null],
      ['an ignored author', null],
      ['a changed active room', null],
      ['a changed account', null],
    ] satisfies [string, Partial<RoomMessage> | null][])('does not send a staged quote after a store change: %s', async (reason, change) => {
      const token = 'Exact Token'
      const source = roomMessage('source', { threadId: token, stanzaId: 'quote-room-id' })
      const anchor = roomMessage('anchor', { threadId: token, stanzaId: 'anchor-room-id', from: `${firstId}/Other`, nick: 'Other' })
      kind.activate(firstId, [source, anchor])
      const view = kind.mount()
      fireEvent.click(within(rowOf(source)).getByRole('button', { name: 'chat.xmppThread.open' }))
      const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      fireEvent.click(within(panelRows(panel.getByRole('region'))[0]).getByRole('button', { name: 'chat.reply' }))
      const editor = panel.getByRole('combobox', { name: 'chat.xmppThread.write' })
      await pasteThreadText(editor, 'Do not reroute')
      // Leave stale rendered controls in place; the submit must check the current store itself.
      if (change) h.room!.activeMessages = [{ ...source, ...change }, anchor]
      else if (reason === 'a duplicate room ID') h.room!.activeMessages = [source, { ...source, id: 'duplicate' }, anchor]
      else if (reason === 'an ignored author') h.ignored[firstId] = [{ identifier: 'Alice', displayName: 'Alice' }]
      else if (reason === 'a changed active room') h.roomObject = makeRoom(secondId)
      else h.account = 'another@example.com'
      await act(async () => { fireEvent.click(panel.getByRole('button', { name: 'Send' })) })
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
      expect(baseActive.sendWhisper).not.toHaveBeenCalled()
      expect(editor).toHaveValue('Do not reroute')
      expect(panel.getByRole('alert')).toHaveTextContent('chat.xmppThread.failed')
      expect(panel.getByRole('status')).toHaveTextContent('chat.xmppThread.unavailable')
      expect(panel.getByRole('button', { name: 'Send' })).toBeDisabled()
      h.account = ME
      h.roomObject = makeRoom(firstId)
      h.ignored = {}
      h.room!.activeMessages = [source, anchor]
      view.rerender(<RoomView />)
      expect(panel.getByText('Replying to Alice')).toBeVisible()
    })

    if (kind.name === 'room') it.each(['unloaded', 'retracted', 'hidden', 'private', 'changed body', 'changed author'])(
      'blocks a pending quote before transport writes when the row is %s', async change => {
        const threadId = 'Exact Token'
        const source = roomMessage('source', { threadId, stanzaId: 'source-room-id' })
        const anchor = roomMessage('anchor', { threadId, stanzaId: 'anchor-room-id', from: `${firstId}/Bob`, nick: 'Bob' })
        const drafts = createRoomThreadDrafts()
        const wire = vi.fn()
        let release!: () => void
        const preflight = new Promise<void>(resolve => { release = resolve })
        baseActive.sendMessage.mockImplementationOnce(async (to: string, body: string, options: import('@fluux/sdk').SendMessageOptions) => {
          await preflight
          if (options.validateRoomThreadQuoteBeforeWrite?.() === false) throw new Error('Not written')
          wire(to, body, options)
          return 'sent'
        })
        kind.activate(firstId, [source, anchor])
        kind.mount({ roomThreadDrafts: drafts })
        fireEvent.click(within(rowOf(source)).getByRole('button', { name: 'chat.xmppThread.open' }))
        const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
        fireEvent.click(within(panelRows(panel.getByRole('region'))[0]).getByRole('button', { name: 'chat.reply' }))
        const editor = panel.getByRole('combobox', { name: 'chat.xmppThread.write' })
        await pasteThreadText(editor, 'Keep this draft')
        fireEvent.click(panel.getByRole('button', { name: 'Send' }))
        expect(baseActive.sendMessage).toHaveBeenCalledTimes(1)
        expect(panel.getByRole('status')).toHaveTextContent('chat.xmppThread.sending')
        const pending = [...drafts.store.getState().values()][0]
        expect(pending.reply).toEqual({ stanzaId: source.stanzaId, from: source.from })

        if (change === 'unloaded') h.room!.activeMessages = [anchor]
        if (change === 'retracted') h.room!.activeMessages = [{ ...source, isRetracted: true }, anchor]
        if (change === 'hidden') h.ignored[firstId] = [{ identifier: 'Alice', displayName: 'Alice' }]
        if (change === 'private') h.room!.activeMessages = [{ ...source, isPrivate: true }, anchor]
        if (change === 'changed body') h.room!.activeMessages = [{ ...source, body: 'New body' }, anchor]
        if (change === 'changed author') h.room!.activeMessages = [{ ...source, nick: 'New name' }, anchor]
        await act(async () => { release() })
        expect(wire).not.toHaveBeenCalled()
        expect(baseActive.sendMessage).toHaveBeenCalledTimes(1)
        expect(editor).toHaveValue('Keep this draft')
        expect(panel.getByRole('alert')).toHaveTextContent('chat.xmppThread.failed')
        expect([...drafts.store.getState().values()]).toEqual([{ ...pending, status: 'failed' }])
      },
    )

    if (kind.name === 'room') it('keeps an uncertain quote draft through a room view remount and never shares it with another room or account', async () => {
      const drafts = createRoomThreadDrafts()
      const first = roomMessage('head-a', { stanzaId: 'same-token' })
      const second = roomMessage('head-b', { stanzaId: 'same-token', roomJid: secondId, from: secondId + '/alice' })
      baseActive.sendMessage.mockRejectedValueOnce(new RoomThreadSendUnconfirmedError())
      const open = (head: RoomMessage) => fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = () => within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      kind.activate(firstId, [first])
      const original = render(<RoomView roomThreadDrafts={drafts} />)
      open(first)
      fireEvent.click(panel().getByRole('button', { name: 'chat.reply' }))
      await pasteThreadText(panel().getByRole('combobox', { name: 'chat.xmppThread.write' }), 'Room A only')
      await act(async () => { fireEvent.click(panel().getByRole('button', { name: 'Send' })) })
      original.unmount()
      kind.activate(secondId, [second])
      const view = render(<RoomView roomThreadDrafts={drafts} />)
      open(second)
      expect(panel().getByRole('combobox', { name: 'chat.xmppThread.write' })).toHaveValue('')
      expect(panel().queryByText('Replying to Alice')).toBeNull()
      kind.activate(firstId, [first])
      h.account = 'another@example.com'
      view.rerender(<RoomView roomThreadDrafts={drafts} />)
      open(first)
      expect(panel().getByRole('combobox', { name: 'chat.xmppThread.write' })).toHaveValue('')
      expect(panel().queryByText('Replying to Alice')).toBeNull()
      h.account = ME
      view.rerender(<RoomView roomThreadDrafts={drafts} />)
      open(first)
      expect(panel().getByRole('combobox', { name: 'chat.xmppThread.write' })).toHaveValue('Room A only')
      expect(panel().getByRole('alert')).toHaveTextContent('chat.xmppThread.uncertain')
      expect(panel().getByText('Replying to Alice')).toBeVisible()
      fireEvent.click(panel().getByRole('button', { name: 'common.cancel' }))
      expect(panel().queryByText('Replying to Alice')).toBeNull()
      expect(panel().getByRole('combobox', { name: 'chat.xmppThread.write' })).toHaveValue('Room A only')
      expect(baseActive.sendMessage).toHaveBeenCalledTimes(1)
    })

    if (kind.name === 'room') it.each([
      { isPrivate: false, isIrcGateway: false }, { isPrivate: true, isIrcGateway: false }, { isPrivate: false, isIrcGateway: true },
    ])('sends without disco proof (private: $isPrivate, IRC gateway: $isIrcGateway)', async ({ isPrivate, isIrcGateway }) => {
      const head = roomMessage('head', { stanzaId: 'room-token' })
      kind.activate(firstId, [head])
      Object.assign(h.roomObject as Room, { isPrivate, isIrcGateway, supportsReactions: !isIrcGateway })
      render(<RoomView roomThreadDrafts={createRoomThreadDrafts()} />)
      fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      const editor = panel.getByRole('combobox', { name: 'chat.xmppThread.write' })
      expect(editor).not.toHaveAttribute('aria-readonly', 'true')
      await pasteThreadText(editor, 'Only this reply')
      await act(async () => { fireEvent.click(panel.getByRole('button', { name: 'Send' })) })
      expect(baseActive.sendMessage).toHaveBeenCalledExactlyOnceWith(firstId, 'Only this reply', { threadId: 'room-token' })
    })

    if (kind.name === 'room') it.each([
      { reason: 'offline', fields: {} },
      { reason: 'joining', fields: { joined: false, isJoining: true } },
      { reason: 'notJoined', fields: { joined: false } },
      { reason: 'roleCannotSend', fields: { selfOccupant: { nick: 'Me', role: 'visitor', affiliation: 'member' } } },
    ] satisfies { reason: keyof typeof roomSendReasons; fields: Partial<Room> }[])('explains $reason without sending or changing the draft', ({ reason, fields }) => {
      const drafts = createRoomThreadDrafts()
      const head = roomMessage('head', { stanzaId: 'room-token' })
      kind.activate(firstId, [head])
      if (reason === 'offline') h.connectionStatus = 'disconnected'
      Object.assign(h.roomObject as Room, fields)
      const before = drafts.store.getState()
      render(<RoomView roomThreadDrafts={drafts} />)
      fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      expect(panel.getByRole('status')).toHaveTextContent(roomSendReasons[reason])
      expect(panel.getByRole('combobox', { name: 'chat.xmppThread.write' })).toHaveAttribute('aria-readonly', 'true')
      const submit = panel.getByRole('button', { name: 'Send' })
      expect(submit).toBeDisabled()
      fireEvent.submit(submit.closest('form')!)
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
      expect(drafts.store.getState()).toBe(before)
    })

    if (kind.name === 'room') it('follows ordinary room voice state without requiring a self role', () => {
      const head = roomMessage('head', { stanzaId: 'room-token' })
      kind.activate(firstId, [head])
      const room = h.roomObject as Room
      room.selfOccupant = undefined
      const view = render(<RoomView />)
      fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      const editor = panel.getByRole('combobox', { name: 'chat.xmppThread.write' })
      expect(editor).not.toHaveAttribute('aria-readonly', 'true')
      room.selfOccupant = { nick: room.nickname, role: 'visitor', affiliation: 'member' }
      view.rerender(<RoomView />)
      expect(editor).toHaveAttribute('aria-readonly', 'true')
      expect(panel.getByRole('status')).toHaveTextContent(roomSendReasons.roleCannotSend)
      room.selfOccupant = { ...room.selfOccupant, role: 'participant' }
      view.rerender(<RoomView />)
      expect(editor).not.toHaveAttribute('aria-readonly', 'true')
    })

    if (kind.name === 'room') it('uses a localized generic send block unless the reason is translated', async () => {
      const reasonKey = 'chat.xmppThread.roomSendBlocked.roleCannotSend'
      const unavailableKey = 'chat.xmppThread.unavailable'
      const localizedUnavailable = 'L’envoi de messages dans ce fil est indisponible.'
      const i18n = createInstance()
      await i18n.init({
        lng: 'en-GB', fallbackLng: 'en',
        resources: {
          en: { translation: {} },
          fr: { translation: { [unavailableKey]: localizedUnavailable } },
        },
      })
      const head = roomMessage('head', { stanzaId: 'room-token' })
      kind.activate(firstId, [head])
      Object.assign(h.roomObject as Room, { selfOccupant: { nick: 'Me', role: 'visitor', affiliation: 'member' } })
      render(<I18nextProvider i18n={i18n}><RoomView roomThreadDrafts={createRoomThreadDrafts()} /></I18nextProvider>)
      fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const status = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' })).getByRole('status')
      expect(status).toHaveTextContent(roomSendReasons.roleCannotSend)

      i18n.addResource('en', 'translation', reasonKey, 'English catalog reason')
      await act(async () => { await i18n.changeLanguage('fr') })
      expect(status).toHaveTextContent(localizedUnavailable)

      const translatedReason = 'Votre rôle ne permet pas de répondre dans ce fil.'
      i18n.addResource('fr', 'translation', reasonKey, translatedReason)
      await act(async () => { await i18n.changeLanguage('fr') })
      expect(status).toHaveTextContent(translatedReason)
    })

    if (kind.name === 'room') it('keeps a room draft without a separate button when its head is unloaded', async () => {
      const drafts = createRoomThreadDrafts()
      const head = roomMessage('head', { stanzaId: 'same-token' })
      const threadPanel = () => screen.queryByRole('complementary', { name: 'chat.xmppThread.title' })
      const open = () => fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      kind.activate(firstId, [head])
      const view = render(<RoomView roomThreadDrafts={drafts} />)
      open()
      await pasteThreadText(within(threadPanel()!).getByRole('combobox', { name: 'chat.xmppThread.write' }), 'Keep for copying')
      fireEvent.click(within(threadPanel()!).getByRole('button', { name: 'common.close' }))

      const retainedDrafts = drafts.store.getState()
      kind.activate(firstId, [])
      view.rerender(<RoomView roomThreadDrafts={drafts} />)
      expect(screen.queryByRole('button', { name: 'chat.xmppThread.open — conversations.draft' })).not.toBeInTheDocument()
      expect(threadPanel()).not.toBeInTheDocument()
      expect(drafts.store.getState()).toBe(retainedDrafts)

      kind.activate(firstId, [head])
      view.rerender(<RoomView roomThreadDrafts={drafts} />)
      open()
      const panel = within(threadPanel()!)
      expect(panel.getByRole('combobox', { name: 'chat.xmppThread.write' })).toHaveValue('Keep for copying')
      expect(baseActive.sendMessage).not.toHaveBeenCalled()
    })

    if (kind.name === 'room') it('keeps a private room draft read-only under strict policy or a MUC pin', async () => {
      const e2ee = new E2EEManager({
        storage: new InMemoryStorageBackend(), account: { jid: h.account },
        xmpp: { sendStanza: vi.fn(), queryDisco: vi.fn(), publishPEP: vi.fn(), retractPEP: vi.fn(), deletePEP: vi.fn(), queryPEP: vi.fn(), subscribePEP: vi.fn() },
      })
      h.e2ee = e2ee
      const head = roomMessage('head', { stanzaId: 'room-token' })
      kind.activate(firstId, [head])
      ;(h.roomObject as Room).isPrivate = true
      render(<RoomView />)
      fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = within(screen.getByRole('complementary', { name: 'chat.xmppThread.title' }))
      const editor = () => panel.getByRole('combobox', { name: 'chat.xmppThread.write' })
      const submit = () => panel.getByRole('button', { name: 'Send' })
      await pasteThreadText(editor(), 'Keep this draft')
      expect(submit()).toBeEnabled()

      const target = { kind: 'muc' as const, room: firstId, participants: [] }
      const expectReadOnly = (reason: 'strictEncryption' | 'roomEncryptionPinned') => {
        expect(panel.getByRole('status')).toHaveTextContent(roomSendReasons[reason])
        expect(editor()).toHaveValue('Keep this draft')
        expect(editor()).toHaveAttribute('aria-readonly', 'true')
        expect(submit()).toBeDisabled()
        fireEvent.submit(submit().closest('form')!)
        expect(baseActive.sendMessage).not.toHaveBeenCalled()
      }
      act(() => e2ee.setSendPolicy('strict'))
      expectReadOnly('strictEncryption')
      act(() => e2ee.setPinnedStrategy(target, 'not-registered'))
      act(() => e2ee.setSendPolicy('opportunistic'))
      expectReadOnly('roomEncryptionPinned')
      act(() => e2ee.setPinnedStrategy(target, null))
      expect(panel.queryByRole('status')).not.toBeInTheDocument()
      expect(submit()).toBeEnabled()
    })

    if (kind.name === 'room') it('never offers a plaintext thread send after off-window encrypted groupchat traffic', () => {
      const head = roomMessage('head', { stanzaId: 'room-token' })
      kind.activate(firstId, [head])
      Object.assign(h.roomObject as Room, { isPrivate: true, hasEncryptedRoomTraffic: true })
      const renderRoom = () => <RoomView />
      const view = render(renderRoom())
      fireEvent.click(within(rowOf(head)).getByRole('button', { name: 'chat.xmppThread.start' }))
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect(within(panel).getByRole('combobox', { name: 'chat.xmppThread.write' })).toHaveAttribute('aria-readonly', 'true')
      const submit = within(panel).getByRole('button', { name: 'Send' })
      expect(submit).toBeDisabled()
      expect(within(panel).getByRole('status')).toHaveTextContent(roomSendReasons.encryptedTraffic)
      fireEvent.submit(submit.closest('form')!)
      expect(baseActive.sendMessage).not.toHaveBeenCalled()

      Object.assign(h.roomObject as Room, { isIrcGateway: true })
      view.rerender(renderRoom())
      expect(within(panel).getByRole('combobox', { name: 'chat.xmppThread.write' })).toHaveAttribute('aria-readonly', 'true')
      expect(submit).toBeDisabled()
      expect(within(panel).getByRole('status')).toHaveTextContent(roomSendReasons.encryptedTraffic)
    })

    if (kind.name === 'room') it.each([false, true])('caps room-local avatars in both placements without exposing roster identity (private: %s)', async isPrivate => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      const threadId = 'room-head'
      const post = (id: string, nick: string, extra: Partial<RoomMessage> = {}) => roomMessage(id, {
        from: `${firstId}/${nick}`, nick, stanzaId: id, occupantId: id, threadId, ...extra,
      })
      const head = post(threadId, 'Alice', { threadId: undefined, occupantId: 'alice' })
      const replies = [
        post('older-nick', 'Alice Old', { occupantId: 'alice' }),
        post('bob', 'Bob'), post('charlie', 'Charlie'), post('dora', 'Dora'),
        post('whisper', 'Whisper', { isPrivate: true, whisperWith: 'Whisper', whisperWithOccupantId: 'whisper' }),
        post('ignored', 'Ignored'),
        post('spam', 'Spam', { isRetracted: true, isModerated: true, moderationReason: 'spam' }),
      ]
      kind.activate(firstId, [head, ...replies])
      h.room!.historyFloor = head.timestamp
      h.ignored[firstId] = [{ identifier: 'Ignored', displayName: 'Ignored' }]
      const realJid = 'alice-private@example.com'
      h.contacts.set(realJid, { jid: realJid, name: 'Roster Alice', avatar: 'blob:roster-alice' })
      const room = h.roomObject as Room
      room.isPrivate = isPrivate
      room.occupants.set('Alice', { nick: 'Alice', jid: realJid, occupantId: 'alice', role: 'participant', affiliation: 'member' })
      room.occupants.set('Bob', { nick: 'Bob', occupantId: 'bob', role: 'participant', affiliation: 'member', avatar: 'blob:room-bob' })
      room.occupants.set('Charlie', { nick: 'Charlie', occupantId: 'charlie', role: 'participant', affiliation: 'member', avatar: 'https://example.com/tracker.png' })
      room.occupantIdToNick = new Map([['alice', 'Alice']])
      room.occupantIdToJidCache = new Map([['alice', realJid]])
      room.nickToAvatarCache = new Map([['Alice', 'blob:roster-alice']])
      room.occupantIdToAvatarCache = new Map([['alice', 'blob:roster-alice']])
      const i18n = await threadBadgeTranslations()
      const view = render(<I18nextProvider i18n={i18n}><RoomView /></I18nextProvider>)
      const assertBadge = (badge: HTMLElement, messageCount: number) => {
        expect(badge.querySelector('[data-xmpp-thread-count]')).toHaveTextContent(String(messageCount))
        const stack = badge.querySelector('[data-xmpp-thread-participants]')!
        expect(stack.children).toHaveLength(4)
        expect(stack.textContent).toBe('AC+1')
        expect(stack.querySelector('img')).toHaveAttribute('alt', 'Bob')
        expect(stack.querySelector('img')).toHaveAttribute('src', 'blob:room-bob')
        expect(stack.querySelectorAll('img')).toHaveLength(1)
        expect(badge).toHaveAccessibleDescription(new RegExp(`Thread messages: ${messageCount}.*Participants: 4.*Alice, Bob, and Charlie.*New messages`))
        expect(badge.outerHTML).not.toMatch(/Roster Alice|alice-private|roster-alice|tracker\.png|Whisper|Ignored|Spam/)
        expect(badge.querySelector('button, [role="button"], [tabindex]')).toBeNull()
      }
      const assertParticipantTooltip = async (badge: HTMLElement) => {
        expect(badge).not.toHaveAttribute('title')
        fireEvent.mouseEnter(badge)
        const tooltip = await screen.findByRole('tooltip')
        expect(tooltip.textContent).toBe('Alice, Bob, Charlie, and Dora')
        fireEvent.mouseLeave(badge)
        expect(tooltip).not.toBeInTheDocument()
      }
      const inlineBadge = within(rowOf(head)).getByRole('button', { name: 'Open thread' })
      assertBadge(inlineBadge, 5)
      await assertParticipantTooltip(inlineBadge)

      h.room!.activeMessages = replies
      view.rerender(<I18nextProvider i18n={i18n}><RoomView /></I18nextProvider>)
      const footer = document.querySelector<HTMLElement>('[data-collapsed-thread-openers]')!
      const footerBadge = within(footer).getByRole('button', { name: 'Open thread' })
      expect(footerBadge.tabIndex).toBe(0)
      assertBadge(footerBadge, 4)
      await assertParticipantTooltip(footerBadge)
      fireEvent.click(footerBadge)
      expect((h.previewListProps as MessageListProps<RoomMessage>).staticRows?.landOn)
        .toMatchObject({ rowId: undefined, bottom: true })
    })

    if (kind.name === 'chat') it('keeps cleartext and encrypted participant previews separate for the same token', async () => {
      h.realTimeline = true
      useSettingsStore.setState({ collapseThreads: true })
      h.contacts.set(firstId, { jid: firstId, name: 'Alice in roster', avatar: 'blob:direct-alice' })
      const head = chatMessage('head')
      const threadId = directThreadHeadId(head)!
      const securityContext = { protocolId: 'openpgp', trust: 'verified' } as const
      kind.activate(firstId, [
        head, chatMessage('clear-reply', { threadId, from: `${firstId}/phone` }),
        chatMessage('encrypted-reply', { threadId, threadIsProtected: true, securityContext, isOutgoing: true, from: ME,
          timestamp: new Date(+head.timestamp + 1000) }),
        chatMessage('forged-outer-thread', { threadId, securityContext }),
      ])
      const i18n = await threadBadgeTranslations()
      render(<I18nextProvider i18n={i18n}><ChatView /></I18nextProvider>)
      const open = { name: 'Open thread' }
      const cleartext = within(rowOf(head)).getByRole('button', open)
      const badges = within(footer()!).getAllByRole('button', open)
      expect(badges).toHaveLength(2)
      const [encrypted, footerCleartext] = badges
      for (const badge of [cleartext, footerCleartext]) {
        expect(badge).toHaveAccessibleDescription(/Thread messages: 2.*Participants: 1.*Alice in roster/)
        expect(badge.querySelector('[data-xmpp-thread-participants] img')).toHaveAttribute('src', 'blob:direct-alice')
      }
      expect(encrypted).toHaveAccessibleDescription(/Thread messages: 1.*Participants: 1.*Me/)
      expect(encrypted).not.toHaveAccessibleDescription(/Alice/)
      expect(encrypted.querySelector('[data-xmpp-thread-participants]')).toHaveTextContent('M')
    })

    if (kind.name === 'room') it('keeps corrected replies with a preserved token but omits whispers and retractions', () => {
      const common = { threadId: 'shared' }
      kind.activate(firstId, [
        roomMessage('public', common),
        roomMessage('private', { ...common, isPrivate: true, whisperWith: 'Alice', whisperWithOccupantId: 'alice-session' }),
        roomMessage('corrected', { ...common, isEdited: true }),
        roomMessage('spam', { ...common, isRetracted: true, isModerated: true, moderationReason: 'spam' }),
      ])
      kind.mount()
      expect(within(rowOf('private')).queryByRole('button', { name: 'chat.xmppThread.open' })).toBeNull()
      expect(within(rowOf('corrected')).getByRole('button', { name: 'chat.xmppThread.open' })).toBeInTheDocument()
      fireEvent.click(within(rowOf('public')).getByRole('button', { name: 'chat.xmppThread.open' }))
      const panel = screen.getByRole('complementary', { name: 'chat.xmppThread.title' })
      expect(panelBodies(panel)).toEqual(['body public', 'body corrected'])
    })
  })

  describe('send highlight', () => {
    it('highlights the sent message and drops the highlight after 400 ms', async () => {
      vi.useFakeTimers()
      kind.mount()
      expect(listProps().lastSentMessageId).toBeFalsy()
      await send('m2')
      expect(listProps().lastSentMessageId).toBe('m2')
      act(() => { vi.advanceTimersByTime(399) })
      expect(listProps().lastSentMessageId).toBe('m2')
      act(() => { vi.advanceTimersByTime(1) })
      expect(listProps().lastSentMessageId).toBeFalsy()
    })

    it('restarts the 400 ms window when a second message is sent', async () => {
      vi.useFakeTimers()
      kind.mount()
      await send('m2')
      act(() => { vi.advanceTimersByTime(300) })
      await send('m3')
      act(() => { vi.advanceTimersByTime(300) })
      expect(listProps().lastSentMessageId).toBe('m3')
      act(() => { vi.advanceTimersByTime(100) })
      expect(listProps().lastSentMessageId).toBeFalsy()
    })

    it('cancels the pending highlight timer when the view unmounts', async () => {
      vi.useFakeTimers()
      const cancelled = vi.spyOn(globalThis, 'clearTimeout')
      const { unmount } = kind.mount()
      await send('m2')
      cancelled.mockClear()
      unmount()
      expect(cancelled).toHaveBeenCalled()
      cancelled.mockRestore()
    })
  })

  it('hides the row toolbars while the user is typing', () => {
    kind.mount()
    const zone = () => document.querySelector('.focus-zone') as HTMLElement
    expect(zone()).not.toHaveClass('composer-active')
    callProp('onComposingChange', true)
    expect(zone()).toHaveClass('composer-active')
    callProp('onComposingChange', false)
    expect(zone()).not.toHaveClass('composer-active')
  })

  it('shows the toolbar of the row whose reaction picker is open and hides the others', () => {
    vi.useFakeTimers()
    kind.mount()
    fireEvent.mouseEnter(rowOf('m3').querySelector('[data-message-id]') as HTMLElement)
    act(() => { vi.advanceTimersByTime(250) })
    expect(toolbarOf('m3')).toHaveClass('opacity-100')
    fireEvent.click(toolButton(rowOf('m1'), 'smile-plus'))
    expect(toolbarOf('m1')).toHaveClass('opacity-100')
    expect(toolbarOf('m3')).toHaveClass('opacity-0')
  })

  describe('reply and edit', () => {
    it('stages a reply from a row and cancels it', () => {
      kind.mount()
      fireEvent.click(toolButton(rowOf('m1'), 'reply'))
      expect(composerProps().replyingTo).toMatchObject({ id: 'm1' })
      callProp('onCancelReply')
      expect(composerProps().replyingTo).toBeFalsy()
    })

    it('focuses the composer after a reply', () => {
      vi.useFakeTimers()
      kind.mount()
      fireEvent.click(toolButton(rowOf('m1'), 'reply'))
      act(() => { vi.advanceTimersByTime(10) })
      expect(h.focus).toHaveBeenCalled()
    })

    it('focuses the composer on every reply press in a chat, but only on a new reply target in a room', () => {
      vi.useFakeTimers()
      kind.mount()
      fireEvent.click(toolButton(rowOf('m1'), 'reply'))
      act(() => { vi.advanceTimersByTime(10) })
      const afterFirst = (h.focus as ReturnType<typeof vi.fn>).mock.calls.length
      fireEvent.click(toolButton(rowOf('m1'), 'reply'))
      act(() => { vi.advanceTimersByTime(10) })
      const second = (h.focus as ReturnType<typeof vi.fn>).mock.calls.length - afterFirst
      expect(second).toBe(kind.name === 'chat' ? 1 : 0)
    })

    it('stages an edit from a row and cancels it', () => {
      kind.mount()
      fireEvent.click(toolButton(rowOf('m2'), 'pencil'))
      expect(composerProps().editingMessage).toMatchObject({ id: 'm2' })
      callProp('onCancelEdit')
      expect(composerProps().editingMessage).toBeFalsy()
    })

    it('edits the last own message when the composer asks to', () => {
      kind.mount()
      expect(composerProps().editingMessage).toBeFalsy()
      callProp('onEditLastMessage')
      expect(composerProps().editingMessage).toMatchObject({ id: 'm2' })
    })

    // Issue #61 keeps Reply and Edit exclusive; navigation must still clear either staged mode.
    it.each(['reply', 'edit'] as const)('drops a staged %s and attachment when another conversation opens', mode => {
      const { rerender } = kind.mount()
      fireEvent.click(toolButton(rowOf(mode === 'reply' ? 'm1' : 'm2'), mode === 'reply' ? 'reply' : 'pencil'))
      fireEvent.drop(root(), { dataTransfer: { files: [droppedFile()], types: ['Files'] } })
      expect(!!composerProps().replyingTo).toBe(mode === 'reply')
      expect(!!composerProps().editingMessage).toBe(mode === 'edit')
      expect(composerProps().pendingAttachment).toBeTruthy()

      const view = () => (kind.name === 'chat' ? <ChatView /> : <RoomView />)
      kind.activate(secondId, kind.messages())
      rerender(view())
      expect(composerProps().replyingTo).toBeFalsy()
      expect(composerProps().editingMessage).toBeFalsy()
      expect(composerProps().pendingAttachment).toBeFalsy()
      // Back in the first conversation nothing staged there comes back either.
      kind.activate(firstId, kind.messages())
      rerender(view())
      expect(composerProps().replyingTo).toBeFalsy()
      expect(composerProps().editingMessage).toBeFalsy()
    })
  })

  describe('files', () => {
    const dropTarget = () => root()

    it('suspends timeline evidence while the file-drop overlay covers the view', () => {
      kind.mount()
      const timeline = screen.getByTestId('list')
      const dataTransfer = { types: ['Files'], files: [] }
      expect(screen.queryByText(/drop.*upload/i)).toBeNull()
      expect(timeline).toHaveAttribute('data-read-suspended', 'false')
      fireEvent.dragEnter(dropTarget(), { dataTransfer })
      expect(screen.getByText(/drop.*upload/i)).toBeInTheDocument()
      expect(timeline).toHaveAttribute('data-read-suspended', 'true')
      fireEvent.dragLeave(dropTarget(), { dataTransfer })
      expect(screen.queryByText(/drop.*upload/i)).toBeNull()
      expect(timeline).toHaveAttribute('data-read-suspended', 'false')
    })

    it('stages a dropped file, focuses the composer and removes it on request', () => {
      vi.useFakeTimers()
      kind.mount()
      const file = droppedFile()
      fireEvent.drop(dropTarget(), { dataTransfer: { files: [file], types: ['Files'] } })
      expect(composerProps().pendingAttachment?.file).toBe(file)
      act(() => { vi.advanceTimersByTime(10) })
      expect(h.focus).toHaveBeenCalled()
      callProp('onRemovePendingAttachment')
      expect(composerProps().pendingAttachment).toBeFalsy()
    })

    it('stages a file chosen in the composer', () => {
      kind.mount()
      const file = droppedFile()
      callProp('onFileSelect', file)
      expect(composerProps().pendingAttachment?.file).toBe(file)
    })
  })

  describe('keyboard selection', () => {
    it('selects rows with the arrow keys, from the last row upward', () => {
      kind.mount()
      const zone = document.querySelector('.focus-zone') as HTMLElement
      expect(document.querySelector('[data-msg-selected]')).toBeNull()
      fireEvent.keyDown(zone, { key: 'ArrowUp' })
      expect(rowOf('m3').querySelector('[data-msg-selected]')).not.toBeNull()
      fireEvent.keyDown(zone, { key: 'ArrowUp' })
      expect(rowOf('m2').querySelector('[data-msg-selected]')).not.toBeNull()
    })

    it('starts the selection from the row under the pointer', () => {
      kind.mount()
      const zone = document.querySelector('.focus-zone') as HTMLElement
      fireEvent.mouseMove(rowOf('m1').firstElementChild ?? rowOf('m1'), { clientX: 50, clientY: 50 })
      fireEvent.keyDown(zone, { key: 'ArrowUp' })
      expect(rowOf('m1').querySelector('[data-msg-selected]')).not.toBeNull()
      expect(rowOf('m3').querySelector('[data-msg-selected]')).toBeNull()
    })

    it('forgets the selection when another conversation opens', () => {
      const { rerender } = kind.mount()
      fireEvent.keyDown(document.querySelector('.focus-zone')!, { key: 'ArrowUp' })
      expect(document.querySelector('[data-msg-selected]')).not.toBeNull()
      kind.activate(secondId, kind.messages())
      rerender(kind.name === 'chat' ? <ChatView /> : <RoomView />)
      expect(document.querySelector('[data-msg-selected]')).toBeNull()
    })
  })

  describe('find on page', () => {
    it('opens and closes from the handle the parent holds', () => {
      const ref = React.createRef<FindOnPageHandle>()
      kind.mount({ findOnPageRef: ref })
      expect(screen.queryByTitle('search.nextMatch', { exact: false })).toBeNull()
      act(() => ref.current!.open())
      expect(ref.current!.isOpen).toBe(true)
      expect(screen.getByTitle(/Next match/)).toBeInTheDocument()
      act(() => ref.current!.close())
      expect(screen.queryByTitle(/Next match/)).toBeNull()
    })

    it('marks the matching text in every row and moves the current match', () => {
      const ref = React.createRef<FindOnPageHandle>()
      kind.mount({ findOnPageRef: ref })
      act(() => ref.current!.open())
      fireEvent.change(document.querySelector('input')!, { target: { value: 'body' } })
      const marks = () => Array.from(document.querySelectorAll('.search-match'))
      const currentRow = () => document.querySelector('.search-match-current')!.closest('[data-message-row-id]')!.getAttribute('data-message-row-id')
      expect(marks()).toHaveLength(3)
      expect(document.querySelectorAll('.search-match-current')).toHaveLength(1)
      const first = currentRow()
      fireEvent.click(screen.getByTitle(/Next match/))
      expect(document.querySelectorAll('.search-match-current')).toHaveLength(1)
      expect(currentRow()).not.toBe(first)
      expect(marks()).toHaveLength(3)
    })
  })

  describe('history', () => {
    it('reports the history as complete once the SDK says so', () => {
      const active = (kind.name === 'chat' ? h.chat : h.room) as Record<string, unknown>
      active.activeHistoryState = { isLoading: false, isHistoryComplete: true }
      kind.mount()
      expect(listProps().timeline.history!.isComplete).toBe(true)
    })

    it('treats a room without archive support as complete, and a chat as not', () => {
      kind.mount()
      expect(listProps().timeline.history!.isComplete).toBeFalsy()
      if (kind.name === 'room') {
        ;(h.roomObject as { supportsMAM?: boolean }).supportsMAM = false
        kind.mount()
        expect(listProps().timeline.history!.isComplete).toBe(true)
      }
    })

    it('passes the list the history loader', () => {
      kind.mount()
      listProps().timeline.history!.onLoadOlder!()
      expect(baseActive.fetchOlderHistory).toHaveBeenCalled()
    })
  })

  describe('list signals', () => {
    it('advances the read pointer of this conversation as rows are seen', () => {
      kind.mount()
      listProps().readMarkers!.onSeen!(messageRowId(kind.messages()[0])!)
      expect(kind.sdk.advanceReadPointer).toHaveBeenCalledWith(firstId, expect.objectContaining({ id: 'm1' }))
    })

    it('clears the new-message marker of this conversation', () => {
      kind.mount()
      listProps().readMarkers!.onClear!()
      expect(kind.sdk.clearFirstNewMessageId).toHaveBeenCalledWith(firstId)
    })

    it('reports whether the reader is at the live edge, under this conversation', () => {
      kind.mount()
      listProps().readMarkers!.onLiveEdgeMeasured!(true)
      listProps().readMarkers!.onLiveEdgeMeasured!(false)
      expect(h.reportViewport).toHaveBeenNthCalledWith(1, expect.objectContaining({ kind: kind.viewportKind, entityId: firstId }), 7, 'at-edge')
      expect(h.reportViewport).toHaveBeenNthCalledWith(2, expect.objectContaining({ kind: kind.viewportKind, entityId: firstId }), 7, 'away')
    })
  })

  describe('header', () => {
    it('opens a search scoped to this conversation', () => {
      const onSearch = vi.fn()
      kind.mount({ onSearchInConversation: onSearch })
      ;(h.headerProps!.onSearchInConversation as () => void)()
      expect(onSearch).toHaveBeenCalledWith(firstId)
    })

    it('opens the saved messages of this conversation', () => {
      const onSaved = vi.fn()
      kind.mount({ onShowSavedInConversation: onSaved })
      ;(h.headerProps!.onShowSavedInConversation as () => void)()
      expect(onSaved).toHaveBeenCalledWith(firstId)
    })

    it('jumps to the first message of a chosen day in this conversation', async () => {
      const landing = kind.messages()[0]
      h.findFirstMessageOfDay.mockResolvedValue({ kind: 'found', message: { ...landing, timestamp: new Date(2024, 2, 10, 9) }, source: 'cache' })
      kind.mount()
      act(() => { (h.headerProps!.onJumpToDate as () => void)() })
      fireEvent.change(screen.getByLabelText('chat.jumpToDate.date'), { target: { value: '2024-03-10' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'chat.jumpToDate.go' })) })
      expect(h.findFirstMessageOfDay).toHaveBeenCalledWith(h.archiveMessages, kind.viewportKind, firstId, new Date(2024, 2, 10), new Date(2024, 2, 11),
        expect.arrayContaining([expect.objectContaining({ id: landing.id })]), undefined)
      expect(kind.storeSpies.setTargetMessageId).toHaveBeenCalledWith(
        kind.name === 'room' ? expect.objectContaining({ id: landing.id }) : landing.id)
      expect(screen.queryByLabelText('chat.jumpToDate.date')).toBeNull()
    })

    it.each(['success', 'cache read failure', 'rejection'] as const)(
      'scrolls to the latest row after an empty date lookup from a parked window on %s', async (outcome) => {
        const active = kind.name === 'chat' ? h.chat! : h.room!
        let resolveRecenter!: (result: boolean) => void
        let rejectRecenter!: (reason: Error) => void
        const recenterToLatest = vi.fn(() => new Promise<boolean>((resolve, reject) => {
          resolveRecenter = resolve
          rejectRecenter = reject
        }))
        const scrollToBottom = vi.fn()
        active.windowAtLiveEdge = false
        active.recenterToLatest = recenterToLatest
        h.findFirstMessageOfDay.mockResolvedValue({ kind: 'none' })
        kind.mount()
        const listHandleRef = (h.listProps as MessageListProps<Message>).handleRef as unknown as {
          current: { scrollToBottom: () => void } | null
        }
        listHandleRef.current = { scrollToBottom }
        act(() => { (h.headerProps!.onJumpToDate as () => void)() })
        fireEvent.change(screen.getByLabelText('chat.jumpToDate.date'), { target: { value: '2024-03-10' } })
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'chat.jumpToDate.go' })) })

        expect(recenterToLatest).toHaveBeenCalledOnce()
        expect(scrollToBottom).not.toHaveBeenCalled()
        expect(kind.storeSpies.setTargetMessageId).not.toHaveBeenCalled()

        await act(async () => {
          if (outcome === 'success') resolveRecenter(true)
          else if (outcome === 'cache read failure') resolveRecenter(false)
          else rejectRecenter(new Error('Cache read failed'))
          await Promise.resolve()
          await Promise.resolve()
        })
        expect(scrollToBottom).toHaveBeenCalledOnce()
      }
    )

    it('does not scroll a newly opened conversation when a parked-window recenter settles', async () => {
      const active = kind.name === 'chat' ? h.chat! : h.room!
      let finishRecenter!: (result: boolean) => void
      active.windowAtLiveEdge = false
      active.recenterToLatest = vi.fn(() => new Promise<boolean>(resolve => { finishRecenter = resolve }))
      h.findFirstMessageOfDay.mockResolvedValue({ kind: 'none' })
      const { rerender } = kind.mount()
      const listHandleRef = (h.listProps as MessageListProps<Message>).handleRef as unknown as {
        current: { scrollToBottom: () => void } | null
      }
      const originalScrollToBottom = vi.fn()
      listHandleRef.current = { scrollToBottom: originalScrollToBottom }

      act(() => { (h.headerProps!.onJumpToDate as () => void)() })
      fireEvent.change(screen.getByLabelText('chat.jumpToDate.date'), { target: { value: '2024-03-10' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'chat.jumpToDate.go' })) })

      kind.activate(secondId, kind.messages())
      rerender(kind.name === 'chat' ? <ChatView /> : <RoomView />)
      const nextScrollToBottom = vi.fn()
      listHandleRef.current = { scrollToBottom: nextScrollToBottom }
      await act(async () => {
        finishRecenter(true)
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(originalScrollToBottom).not.toHaveBeenCalled()
      expect(nextScrollToBottom).not.toHaveBeenCalled()
    })

    it('uses local history only when a chat server is known not to offer MAM', async () => {
      if (kind.name !== 'chat') return
      h.serverInfo = { features: [] }
      h.findFirstMessageOfDay.mockResolvedValue({ kind: 'unknown' })
      const unsupported = kind.mount()
      act(() => { (h.headerProps!.onJumpToDate as () => void)() })
      fireEvent.change(screen.getByLabelText('chat.jumpToDate.date'), { target: { value: '2024-03-10' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'chat.jumpToDate.go' })) })
      expect(h.findFirstMessageOfDay.mock.calls[0][0]).toBeUndefined()

      unsupported.unmount()
      h.findFirstMessageOfDay.mockClear()
      h.serverInfo = null
      kind.mount()
      act(() => { (h.headerProps!.onJumpToDate as () => void)() })
      fireEvent.change(screen.getByLabelText('chat.jumpToDate.date'), { target: { value: '2024-03-10' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'chat.jumpToDate.go' })) })
      expect(h.findFirstMessageOfDay.mock.calls[0][0]).toBe(h.archiveMessages)
    })

    it('does not land a pending date lookup after switching conversations', async () => {
      let resolve!: (result: unknown) => void
      h.findFirstMessageOfDay.mockReturnValueOnce(new Promise((done) => { resolve = done }))
      const { rerender } = kind.mount()
      act(() => { (h.headerProps!.onJumpToDate as () => void)() })
      fireEvent.change(screen.getByLabelText('chat.jumpToDate.date'), { target: { value: '2024-03-10' } })
      fireEvent.click(screen.getByRole('button', { name: 'chat.jumpToDate.go' }))
      expect(h.findFirstMessageOfDay).toHaveBeenCalled()
      kind.activate(secondId, kind.messages())
      rerender(kind.name === 'chat' ? <ChatView /> : <RoomView />)
      expect(screen.queryByLabelText('chat.jumpToDate.date')).toBeNull()
      await act(async () => resolve({ kind: 'found', message: kind.messages()[0], source: 'archive' }))
      expect(kind.storeSpies.setTargetMessageId).not.toHaveBeenCalled()
    })

    // Approved day-pill plan: cancel restores a visible opener, not a stale or hidden row.
    it.each(['visible', 'outside viewport', 'removed'] as const)('restores usable focus when the date opener is %s', (state) => {
      document.documentElement.setAttribute('data-motion', 'reduced')
      try {
        kind.mount()
        const pill = document.querySelector<HTMLElement>('[data-date-pill]')!
        const rect = { x: 100, y: 100, top: 100, left: 100, right: 200, bottom: 126, width: 100, height: 26, toJSON() {} }
        vi.spyOn(pill, 'getBoundingClientRect').mockImplementation(() => rect)
        fireEvent.click(pill)
        expect(screen.getByRole('dialog', { name: 'chat.jumpToDate.title' })).toBeInTheDocument()
        expect(screen.getByLabelText('chat.jumpToDate.date')).toHaveFocus()
        expect(h.findFirstMessageOfDay).not.toHaveBeenCalled()
        if (state === 'outside viewport') { rect.top = -100; rect.bottom = -74 }
        if (state === 'removed') pill.remove()
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(state === 'visible' ? pill : screen.getByRole('button', { name: 'Conversation actions' })).toHaveFocus()
        expect(kind.storeSpies.setTargetMessageId).not.toHaveBeenCalled()
      } finally { document.documentElement.removeAttribute('data-motion') }
    })

    it('returns menu cancellation to actions and a completed jump to the message area', async () => {
      document.documentElement.setAttribute('data-motion', 'reduced')
      try {
        h.findFirstMessageOfDay.mockResolvedValue({ kind: 'found', message: kind.messages()[0], source: 'cache' })
        kind.mount()
        const actions = screen.getByRole('button', { name: 'Conversation actions' })
        actions.focus()
        act(() => { (h.headerProps!.onJumpToDate as () => void)() })
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(actions).toHaveFocus()
        act(() => { (h.headerProps!.onJumpToDate as () => void)() })
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'chat.jumpToDate.go' })) })
        expect(document.querySelector('[data-date-focus-target]')).toHaveFocus()
      } finally { document.documentElement.removeAttribute('data-motion') }
    })

    // Approved stacked-dialog contract: a completed lookup cannot steal foreground focus.
    it('leaves focus in a modal opened above a pending date lookup', async () => {
      document.documentElement.setAttribute('data-motion', 'reduced')
      let resolve!: (result: unknown) => void
      h.findFirstMessageOfDay.mockReturnValueOnce(new Promise(done => { resolve = done }))
      kind.mount()
      act(() => { (h.headerProps!.onJumpToDate as () => void)() })
      fireEvent.submit(screen.getByLabelText('chat.jumpToDate.date').closest('form')!)
      const foreground = document.createElement('div')
      foreground.dataset.modal = 'true'
      const input = document.createElement('input')
      foreground.append(input)
      document.body.append(foreground)
      const focusMessages = vi.spyOn(document.querySelector<HTMLElement>('[data-date-focus-target]')!, 'focus')
      try {
        input.focus()
        await act(async () => resolve({ kind: 'found', message: kind.messages()[0], source: 'archive' }))
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(input).toHaveFocus()
        expect(focusMessages).not.toHaveBeenCalled()
        expect(kind.storeSpies.setTargetMessageId).toHaveBeenCalled()
      } finally {
        foreground.remove()
        document.documentElement.removeAttribute('data-motion')
      }
    })

    // The approved picker outcome must survive a foreground modal opened during dismissal.
    it.each([
      ['Escape', 'visible', 'pill'],
      ['Close', 'visible', 'pill'],
      ['backdrop', 'visible', 'pill'],
      ['Escape', 'clipped', 'actions'],
      ['Escape', 'removed', 'actions'],
      ['jump', 'visible', 'messages'],
      ['jump', 'switched', 'none'],
      ['jump', 'covered', 'none'],
      ['jump', 'foreground', 'none'],
    ] as const)('restores %s with a %s opener after the foreground closes', async (outcome, state, expected) => {
      document.documentElement.setAttribute('data-motion', 'full')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let resolve!: (result: unknown) => void
      if (outcome === 'jump') h.findFirstMessageOfDay.mockReturnValueOnce(new Promise(done => { resolve = done }))
      const view = kind.mount()
      const pill = document.querySelector<HTMLElement>('[data-date-pill]')!
      const rect = { x: 100, y: 100, top: 100, left: 100, right: 200, bottom: 126, width: 100, height: 26, toJSON() {} }
      vi.spyOn(pill, 'getBoundingClientRect').mockImplementation(() => rect)
      fireEvent.click(pill)
      if (outcome === 'jump') fireEvent.submit(screen.getByLabelText('chat.jumpToDate.date').closest('form')!)
      else if (outcome === 'Escape') fireEvent.keyDown(document, { key: 'Escape' })
      else if (outcome === 'Close') fireEvent.click(screen.getByRole('button', { name: 'common.close' }))
      else fireEvent.click(document.querySelector('[data-modal] > button')!)
      expect(screen.getByRole('dialog', { name: 'chat.jumpToDate.title' })).toBeInTheDocument()
      const foreground = render(<ModalOverlay onClose={() => {}}><input aria-label="Search conversations" /></ModalOverlay>)
      const input = foreground.container.querySelector('input')!
      const other = document.createElement('div')
      try {
        expect(input).toHaveFocus()
        if (outcome === 'jump') await act(async () => resolve({ kind: 'found', message: kind.messages()[0], source: 'archive' }))
        else act(() => vi.advanceTimersByTime(MODAL_EXIT_MS))
        expect(screen.queryByRole('dialog', { name: 'chat.jumpToDate.title' })).toBeNull()
        expect(input).toHaveFocus()
        if (state === 'clipped') { rect.top = -100; rect.bottom = -74 }
        if (state === 'removed') pill.remove()
        if (state === 'switched') {
          kind.activate(secondId, kind.messages())
          view.rerender(kind.name === 'chat' ? <ChatView /> : <RoomView />)
        }
        if (state === 'covered') document.querySelector('[data-conversation-thread]')!.setAttribute('inert', '')
        if (state === 'foreground') {
          other.dataset.modal = 'true'
          other.innerHTML = '<input aria-label="Another search">'
          document.body.append(other)
          other.querySelector('input')!.focus()
        }
        const messages = document.querySelector<HTMLElement>('[data-date-focus-target]')!
        const focusMessages = vi.spyOn(messages, 'focus')
        await act(async () => { foreground.unmount() })
        if (expected === 'pill') expect(pill).toHaveFocus()
        else if (expected === 'actions') expect(screen.getByRole('button', { name: 'Conversation actions' })).toHaveFocus()
        else if (expected === 'messages') expect(messages).toHaveFocus()
        else expect(focusMessages).not.toHaveBeenCalled()
        if (state === 'foreground') expect(other.querySelector('input')).toHaveFocus()
        if (outcome !== 'jump') expect(kind.storeSpies.setTargetMessageId).not.toHaveBeenCalled()
      } finally {
        foreground.unmount()
        other.remove()
        vi.useRealTimers()
        document.documentElement.removeAttribute('data-motion')
      }
    })

    it('does not restore old-dialog focus after a conversation switch', () => {
      const { rerender } = kind.mount()
      const actions = screen.getByRole('button', { name: 'Conversation actions' })
      actions.focus()
      const focus = vi.spyOn(actions, 'focus')
      act(() => { (h.headerProps!.onJumpToDate as () => void)() })
      focus.mockClear()
      kind.activate(secondId, kind.messages())
      rerender(kind.name === 'chat' ? <ChatView /> : <RoomView />)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(focus).not.toHaveBeenCalled()
    })

    it('opens jump to date on the day of a date bubble', () => {
      kind.mount()
      act(() => { listProps().timeline.window!.onJumpToDate!('2024-03-10') })
      expect((screen.getByLabelText('chat.jumpToDate.date') as HTMLInputElement).value).toBe('2024-03-10')
    })

    it('offers neither when the parent gives no handler', () => {
      kind.mount()
      expect(h.headerProps!.onSearchInConversation).toBeUndefined()
      expect(h.headerProps!.onShowSavedInConversation).toBeUndefined()
    })
  })

  describe('easter eggs above the composer', () => {
    it('plays a pending easter egg once when its conversation opens, and replays it on request', () => {
      easterEggMentionStore.getState().add({ id: 'e1', conversationId: firstId, animation: 'confetti', senderName: 'Alice' })
      kind.mount()
      expect(kind.storeSpies.triggerAnimation).toHaveBeenCalledTimes(1)
      expect(kind.storeSpies.triggerAnimation).toHaveBeenCalledWith(firstId, 'confetti', 'Alice')
      expect(easterEggMentionStore.getState().mentions.get(firstId)?.played).toBe(true)
      kind.storeSpies.triggerAnimation.mockClear()
      fireEvent.click(within(document.body).getByText(/replay/i))
      expect(kind.storeSpies.triggerAnimation).toHaveBeenCalledWith(firstId, 'confetti', 'Alice')
    })

    it('does not replay an egg that already played when the view mounts again', () => {
      easterEggMentionStore.getState().add({ id: 'e1', conversationId: firstId, animation: 'confetti', senderName: 'Alice' })
      easterEggMentionStore.getState().markPlayed(firstId)
      kind.mount()
      expect(kind.storeSpies.triggerAnimation).not.toHaveBeenCalled()
    })
  })

  describe('type to focus', () => {
    it('focuses the composer when the user types outside a field', () => {
      kind.mount()
      fireEvent.keyDown(document.body, { key: 'a' })
      expect(h.focus).toHaveBeenCalled()
    })

    it('leaves a modifier shortcut alone', () => {
      kind.mount()
      fireEvent.keyDown(document.body, { key: 'a', metaKey: true })
      expect(h.focus).not.toHaveBeenCalled()
    })
  })

  it('animates the easter egg of this conversation only', () => {
    const own = kind.name === 'chat' ? { conversationId: firstId } : { roomJid: firstId }
    const other = kind.name === 'chat' ? { conversationId: secondId } : { roomJid: secondId }
    const active = (kind.name === 'chat' ? h.chat : h.room) as Record<string, unknown>
    active.activeAnimation = { ...other, animation: 'confetti', senderName: 'Alice' }
    kind.mount()
    expect(screen.queryByTestId('easter-egg-animation')).toBeNull()
    active.activeAnimation = { ...own, animation: 'confetti', senderName: 'Alice' }
    kind.mount()
    expect(screen.getByTestId('easter-egg-animation')).toBeInTheDocument()
  })

  it('hands the composer one stable callback set across re-renders', () => {
    const { rerender } = kind.mount()
    const before = composerProps()
    rerender(kind.name === 'chat' ? <ChatView /> : <RoomView />)
    const after = composerProps()
    for (const name of ['onCancelReply', 'onCancelEdit', 'onEditLastMessage', 'onComposingChange', 'onFileSelect', 'onRemovePendingAttachment']) {
      expect(after[name], name).toBe(before[name])
    }
  })

})
