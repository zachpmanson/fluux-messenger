import { useEffect, useState } from 'react'

const commitUrl = 'https://github.com/zachpmanson/fluux-messenger/commit/'
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
const melbourneDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
})

/** Show the running bundle's revision even if a newer deployment is already being served. */
export function DeployStamp({ revision }: { revision: string }) {
  const [stamp, setStamp] = useState<{ revision: string; deployedAt: string } | null>(null)
  useEffect(() => {
    const abort = new AbortController()
    void (async () => {
      try {
        const response = await fetch('/_fluux/deployment.json', {
          cache: 'no-store', credentials: 'omit', signal: abort.signal,
        })
        if (!response.ok) return
        const data = await response.json()
        if (!abort.signal.aborted && data?.revision === revision && typeof data?.deployedAt === 'string' &&
            isoTimestamp.test(data.deployedAt) && Number.isFinite(Date.parse(data.deployedAt))) {
          setStamp({ revision, deployedAt: data.deployedAt })
        }
      } catch { /* Static mirrors or an unavailable endpoint still show the bundle revision. */ }
    })()
    return () => abort.abort()
  }, [revision])

  const deployedAt = stamp?.revision === revision ? stamp.deployedAt : undefined
  return (
    <a href={`${commitUrl}${revision}`} target="_blank" rel="noreferrer"
      title={deployedAt ?? revision} className="inline-flex shrink-0 items-baseline gap-1 text-xs text-fluux-muted hover:text-fluux-text">
      {deployedAt && <><time dateTime={deployedAt}>{melbourneDay.format(new Date(deployedAt))}</time> @ </>}
      <code>{revision.slice(0, 7)}</code>
    </a>
  )
}
