import { copyFileSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

// patch-package writes in place. Break hardlinks to pnpm's store before
// applying the upstream SASL and emoji picker patches.
for (const target of [
  'node_modules/@xmpp/sasl-plain/index.js',
  'node_modules/emoji-mart/dist/module.js',
  'node_modules/emoji-mart/dist/main.js',
]) {
  if ((statSync(target, { throwIfNoEntry: false })?.nlink ?? 0) < 2) continue
  const tmp = mkdtempSync(join(dirname(target), '.patch-'))
  try {
    const copy = join(tmp, 'index.js')
    copyFileSync(target, copy)
    renameSync(copy, target)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
