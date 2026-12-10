import { createContext } from 'react'
import type { CollapsedThreadTimeline, ThreadSelection } from './xmppThread'

/** True only for the main timeline under an open, overlay-mode XMPP thread. */
export const ThreadUnderlayCoveredContext = createContext(false)

/** Only the main timeline consumes this; the thread pane remains an ordinary static list. */
export const CollapsedThreadTimelineContext = createContext<{
  projection?: CollapsedThreadTimeline
  openTarget: (selection: ThreadSelection, rowId: string) => boolean
  storeTarget: {
    current: () => string | null
    clear: (expected: string) => void
  }
} | null>(null)
