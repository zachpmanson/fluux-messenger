import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const script = fileURLToPath(new URL('./prepare-xmpp-sasl-patch.mjs', import.meta.url))

test('preparing the SASL patch preserves the shared store and sibling install', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'fluux-sasl-patch-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const pkg = join(cwd, 'node_modules/@xmpp/sasl-plain')
  mkdirSync(pkg, { recursive: true })
  const store = join(cwd, 'store')
  const sibling = join(cwd, 'sibling')
  const file = join(pkg, 'index.js')
  writeFileSync(store, 'upstream')
  linkSync(store, sibling)
  linkSync(store, file)
  execFileSync(process.execPath, [script], { cwd })
  assert.equal(readFileSync(file, 'utf8'), 'upstream')
  writeFileSync(file, 'patched')
  assert.equal(readFileSync(store, 'utf8'), 'upstream')
  assert.equal(readFileSync(sibling, 'utf8'), 'upstream')
  execFileSync(process.execPath, [script], { cwd })
  assert.equal(readFileSync(file, 'utf8'), 'patched')
})
