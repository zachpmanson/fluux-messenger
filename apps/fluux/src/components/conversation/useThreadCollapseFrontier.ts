import { useState } from 'react'
import { getStorageScopeJid, type ReadPointer } from '@fluux/sdk'

/** Don't fold a reply out from under the reader as this visit advances the pointer. */
export function useThreadCollapseFrontier(jid: string | undefined, current: ReadPointer | undefined) {
  const scope = jid ? JSON.stringify([getStorageScopeJid(), jid]) : undefined
  const [visit, setVisit] = useState(() => ({ scope, pointer: current }))
  if (visit.scope !== scope) {
    setVisit({ scope, pointer: current })
    return current
  }
  return visit.pointer
}
