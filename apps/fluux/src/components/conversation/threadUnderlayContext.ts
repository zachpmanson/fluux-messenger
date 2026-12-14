import { createContext } from 'react'
import type { MessageRowRef } from '@fluux/sdk'
import type { CollapsedThreadTimeline, ThreadSelection } from './xmppThread'

/** True only for the main timeline under an open, overlay-mode XMPP thread. */
export const ThreadUnderlayCoveredContext = createContext(false)

/** Only the main timeline consumes this; the thread pane has its own viewing witness. */
export const CollapsedThreadTimelineContext = createContext<{
  projection?: CollapsedThreadTimeline
  openers: ReadonlyMap<string, ThreadSelection>
  canReportSeen: (row: MessageRowRef, measuredTail?: boolean) => boolean
  paneReadTarget: (selection: ThreadSelection, visibleIds: readonly string[]) => string | undefined
  openTarget: (selection: ThreadSelection, rowId: string) => boolean
  storeTarget: {
    current: () => string | null
    clear: (expected: string) => void
  }
} | null>(null)

/** Explicit opt-in for a folded thread, not for other static previews. */
export const FoldedThreadReadContext = createContext<{
  revision: MessageRowRef | undefined
  onVisibleRows: (ids: readonly string[], isCurrent: () => boolean) => void
} | null>(null)
