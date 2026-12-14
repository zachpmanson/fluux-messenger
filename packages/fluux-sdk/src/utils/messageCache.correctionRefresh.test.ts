import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory, IDBIndex } from 'fake-indexeddb'
import type { StoredMessage, StoredRoomMessage } from '../core/types/message-internal'
import { reconcileCachedCorrections, refreshCachedCorrections } from '../stores/shared/correctionHandoff'
import * as cache from './messageCache'
import { _resetStorageScopeForTesting } from './storageScope'

type Kind = 'chat' | 'room'
type Row = StoredMessage | StoredRoomMessage
const ROOM = 'refresh@conference.example.test'

function message(kind: Kind, index = 0): Row {
  const common = {
    id: `client-${index}`, stanzaId: `archive-${index}`, body: 'original',
    timestamp: new Date(1700000000000 + index), isOutgoing: false,
  }
  return kind === 'chat'
    ? { originId: undefined, ...common, type: 'chat', conversationId: 'peer@example.test', from: 'peer@example.test' }
    : { originId: undefined, ...common, type: 'groupchat', roomJid: ROOM, from: `${ROOM}/sender`, nick: 'sender', occupantId: 'sender' }
}

async function save(kind: Kind, rows: Row[]) {
  if (kind === 'chat') await cache.saveMessages('chat', rows as StoredMessage[])
  else await cache.saveMessages('room', rows as StoredRoomMessage[])
}

async function reconcile(kind: Kind, rows: Row[], resident: () => Row[] = () => []) {
  return kind === 'chat'
    ? cache.reconcileHistoryMessages('chat', rows as StoredMessage[], resident as () => StoredMessage[])
    : cache.reconcileHistoryMessages('room', rows as StoredRoomMessage[], resident as () => StoredRoomMessage[])
}

beforeEach(() => {
  _resetStorageScopeForTesting()
  cache._resetDBForTesting()
  globalThis.indexedDB = new IDBFactory()
})

afterEach(() => {
  vi.restoreAllMocks()
  cache._resetDBForTesting()
})

it('hands a durable direct thread refusal to a cache snapshot without handing off content', async () => {
  const original = { ...(message('chat') as StoredMessage), ownArchiveBy: 'own@example.test', ownArchiveId: 'own-entry' }
  const held = { ...original, threadId: 'topic', threadIsProtected: true, reactions: { '👍': ['viewer'] } }
  const refused = { threadId: undefined, threadIsProtected: undefined, threadMetadataDiscarded: true as const }
  await cache.saveMessages('chat', [{ ...original, ...refused, body: 'stored body' }])

  const refreshed = await refreshCachedCorrections([held], () => true)
  expect(refreshed).toEqual([{ ...held, ...refused }])
  expect(refreshed[0].reactions).toBe(held.reactions)
  expect(await refreshCachedCorrections(refreshed, () => true)).toBe(refreshed)
})

it('does not hand off refusal across disjoint own archive IDs despite a shared legacy stanza ID', async () => {
  const original = message('chat') as StoredMessage
  const held: StoredMessage = {
    ...original, ownArchiveBy: 'own@example.test', ownArchiveId: 'snapshot-entry', threadId: 'topic', threadIsProtected: true,
  }
  await cache.saveMessages('chat', [{
    ...held, ownArchiveId: 'stored-entry', threadId: undefined, threadIsProtected: undefined, threadMetadataDiscarded: true,
  }])

  const snapshot = [held]
  const [projection] = await cache.reconcileHistoryMessages('chat', snapshot, () => [])
  expect(projection).toMatchObject(held)
  expect(projection.threadMetadataDiscarded).toBeUndefined()
  expect(await refreshCachedCorrections(snapshot, () => true)).toBe(snapshot)
})

it('keeps an exact archive tombstone when rejecting ambiguous direct thread metadata', async () => {
  const original: StoredMessage = { ...(message('chat') as StoredMessage), threadId: 'topic', threadIsProtected: true }
  const retractedAt = new Date(+original.timestamp + 1)
  await cache.saveMessages('chat', [{
    ...original, originId: 'archive-origin', body: '', isRetracted: true, retractedAt,
    threadId: undefined, threadIsProtected: undefined,
  }])
  const weakMatch: StoredMessage = { ...original, stanzaId: undefined, originId: 'unrelated-origin' }

  const [projection] = await cache.reconcileHistoryMessages('chat', [original], () => [weakMatch])
  expect(projection).toMatchObject({ stanzaId: original.stanzaId, originId: undefined, body: '', isRetracted: true, retractedAt })
  expect(projection.threadMetadataDiscarded).toBeUndefined()
})

describe.each<Kind>(['chat', 'room'])('%s correction refresh', kind => {
  it('compares corrected rows only with identity candidates', () => {
    const rows = Array.from({ length: 256 }, (_, index) => message(kind, index))
    const tombstones = rows.map(row => ({ ...row, body: '', isRetracted: true }))
    let rowVisits = 0
    for (const row of rows) {
      const type = row.type
      Object.defineProperty(row, 'type', { enumerable: true, get() { rowVisits++; return type } })
    }

    const result = reconcileCachedCorrections(rows, tombstones, null)
    expect(result.map(row => [row.id, row.body, row.isRetracted])).toEqual(
      rows.map(row => [row.id, '', true]),
    )
    expect(rowVisits).toBeLessThanOrEqual(rows.length * 16)
  })

  it('overlaps bounded identity reads and preserves row order across batches', async () => {
    const rows = Array.from({ length: 130 }, (_, index) => message(kind, index))
    await save(kind, rows.map(row => ({ ...row, body: '', isRetracted: true })))
    const getAll = IDBIndex.prototype.getAll
    let pending = 0, peak = 0
    vi.spyOn(IDBIndex.prototype, 'getAll').mockImplementation(function (this: IDBIndex, ...args) {
      const request = getAll.apply(this, args)
      if (this.name === 'identityKeys') {
        peak = Math.max(peak, ++pending)
        request.addEventListener('success', () => { pending-- })
        request.addEventListener('error', () => { pending-- })
      }
      return request
    })

    const result = await reconcile(kind, rows)
    expect(result.map(row => [row.id, row.body, row.isRetracted])).toEqual(
      rows.map(row => [row.id, '', true]),
    )
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(64)
    expect(pending).toBe(0)
  })

  it('keeps unchanged arrays, rows and resident reactions after repeated refresh', async () => {
    const original = message(kind)
    await save(kind, [{ ...original, body: '', isRetracted: true }])
    const reactions = { '👍': ['viewer'] }
    const initial = [{ ...original, reactions }, message(kind, 1)]
    const first = await refreshCachedCorrections(initial, () => true)
    expect(first).not.toBe(initial)
    expect(first[0]).toMatchObject({ body: '', isRetracted: true })
    expect(first[0].reactions).toBe(reactions)
    expect(first[1]).toBe(initial[1])
    const settled = await refreshCachedCorrections(first, () => true)
    expect(await refreshCachedCorrections(settled, () => true)).toBe(settled)
    expect(settled[0].reactions).toBe(reactions)
  })

  it('rejects conflicting archive identities, authors and conversations sharing aliases', () => {
    const target = message(kind)
    const wrongArchive = { ...target, stanzaId: 'another-archive' }
    const wrongAuthor = target.type === 'chat'
      ? { ...target, from: 'another@example.test' }
      : { ...target, occupantId: 'another-occupant' }
    const wrongConversation = target.type === 'chat'
      ? { ...target, conversationId: 'another@example.test' }
      : { ...target, roomJid: 'another@conference.example.test' }
    const rows = [wrongArchive, wrongAuthor, wrongConversation, target]
    const result = reconcileCachedCorrections(rows, [{ ...target, body: '', isRetracted: true }], null)
    expect(result.slice(0, 3)).toEqual(rows.slice(0, 3))
    for (let i = 0; i < 3; i++) expect(result[i]).toBe(rows[i])
    expect(result[3]).toMatchObject({ body: '', isRetracted: true })
  })

  it.each(['stanzaId', 'originId', 'fallback'] as const)('matches all resident copies through the %s identity tier', tier => {
    const base = { ...message(kind), stanzaId: undefined, originId: undefined }
    const first = { ...base, ...(tier !== 'fallback' && { [tier]: 'shared' }) }
    const second = { ...first, ...(tier !== 'fallback' && { id: 'another-client-id' }) }
    const unrelated = { ...message(kind, 1), correctionStanzaIds: ['shared'] }
    const result = reconcileCachedCorrections([first, second, unrelated], [{ ...second, isRetracted: true }], null)
    expect(result.slice(0, 2).map(row => row.isRetracted)).toEqual([true, true])
    expect(result[2]).toBe(unrelated)
  })

  it('samples resident corrections after cache reads finish', async () => {
    const base = message(kind)
    await save(kind, [base])
    const getAll = IDBIndex.prototype.getAll
    let current = [base]
    vi.spyOn(IDBIndex.prototype, 'getAll').mockImplementation(function (this: IDBIndex, ...args) {
      const request = getAll.apply(this, args)
      request.addEventListener('success', () => { current = [{ ...base, body: '', isRetracted: true }] })
      return request
    })
    expect((await reconcile(kind, [base], () => current))[0]).toMatchObject({ body: '', isRetracted: true })
  })
})
