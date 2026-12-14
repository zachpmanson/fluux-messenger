import { createContext } from 'react'

/** True only for the main timeline under an open, overlay-mode XMPP thread. */
export const ThreadUnderlayCoveredContext = createContext(false)
