import { copyFileSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

// patch-package writes index.js in place. Break this hardlink first so it
// cannot change pnpm's content-addressed store or another worktree's install.
const target = 'node_modules/@xmpp/sasl-plain/index.js'
if (statSync(target, { throwIfNoEntry: false })?.nlink > 1) {
  const tmp = mkdtempSync(join(dirname(target), '.patch-'))
  try {
    const copy = join(tmp, 'index.js')
    copyFileSync(target, copy)
    renameSync(copy, target)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
