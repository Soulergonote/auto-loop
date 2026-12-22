/**
 * Local cache of the reads (D4): what the Scanner and Positions read is kept in this browser's IndexedDB, so the next
 * visit shows it at once, dated when it was read, while the same queries read live behind it. An entry belongs to
 * the build that wrote it (another build may have another data shape) and is dropped after two days.
 */
import { useCallback, useSyncExternalStore } from 'react'
import { notifyManager, useQueryClient, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { DEMO } from '../config'
import { decodeSnapshot, encodeSnapshot } from './snapshotCodec'

/** When this page was opened: data dated before it comes from a cache (this one or the hourly snapshot, D1). */
export const PAGE_START = Date.now()
export const LOCAL_MAX_AGE_MS = 48 * 3_600_000
const BUILD = String(import.meta.env.VITE_BUILD_ID ?? 'dev')
const DB_NAME = 'auto-loop'
const STORE = 'reads'

/**
 * Query families kept, by the key's first element: how many leading elements name the entry, 0 for the whole key.
 * Morpho and v4 positions carry their market list's read time last: a newer read replaces the entry.
 */
const KEPT: Record<string, number> = {
  snapshot: 0,
  'morpho-markets': 0,
  merkl: 0,
  'merkl-morpho': 0,
  'pendle-pts': 0,
  position: 0,
  'merkl-user': 0,
  'morpho-positions': 0,
  'morpho-held': 3,
  'morpho-state': 0,
  'v4-positions': 3,
}

/** Families shown on Positions (the mark on its overview). */
export const POSITION_FAMILIES = ['position', 'merkl-user', 'morpho-positions', 'morpho-held', 'morpho-state', 'v4-positions']

/** The entry a query is kept under, or undefined when it is not kept. */
export function slotOf(key: QueryKey): string | undefined {
  const head = key[0]
  if (typeof head !== 'string' || key.some((k) => k === undefined)) return undefined
  const n = head.startsWith('aave-v4-reserves') ? 0 : KEPT[head]
  if (n === undefined) return undefined
  return JSON.stringify(n ? key.slice(0, n) : key)
}

export type CacheRecord = { slot: string; key: QueryKey; at: number; build: string; text: string }

/** Puts kept records in the cache (a newer reading in the cache wins); returns the slots to delete (old, other build). */
export function seedRecords(client: QueryClient, records: CacheRecord[], now = Date.now(), build = BUILD): string[] {
  const drop: string[] = []
  for (const r of records) {
    if (r.build !== build || !(r.at > 0) || now - r.at > LOCAL_MAX_AGE_MS || slotOf(r.key) !== r.slot) {
      drop.push(r.slot)
      continue
    }
    if ((client.getQueryState(r.key)?.dataUpdatedAt ?? 0) >= r.at) continue
    try {
      client.setQueryData(r.key, decodeSnapshot(r.text), { updatedAt: r.at })
    } catch {
      drop.push(r.slot)
    }
  }
  return drop
}

/** A record for a query just read, or undefined when its data cannot be kept. */
export function recordOf(query: Query, build = BUILD): CacheRecord | undefined {
  const slot = slotOf(query.queryKey)
  if (!slot || query.state.data === undefined) return undefined
  try {
    return { slot, key: query.queryKey, at: query.state.dataUpdatedAt, build, text: encodeSnapshot(query.state.data, true) }
  } catch (e) {
    if (import.meta.env.DEV) console.warn('cache local : non gardé', query.queryKey[0], (e as Error).message)
    return undefined
  }
}

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, ko) => {
    r.onsuccess = () => ok(r.result)
    r.onerror = () => ko(r.error)
  })

let db: Promise<IDBDatabase> | undefined
function open(): Promise<IDBDatabase> {
  db ??= new Promise((ok, ko) => {
    const r = indexedDB.open(DB_NAME, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'slot' })
    r.onsuccess = () => ok(r.result)
    r.onerror = () => ko(r.error)
    r.onblocked = () => ko(new Error('blocked'))
  })
  return db
}

const usable = () => !DEMO && typeof indexedDB !== 'undefined'

/** Reads the kept entries into the cache. Silent when IndexedDB is missing or refused (private browsing). */
export async function restoreLocalCache(client: QueryClient): Promise<void> {
  if (!usable()) return
  try {
    const d = await open()
    const records = await req(d.transaction(STORE).objectStore(STORE).getAll() as IDBRequest<CacheRecord[]>)
    const drop = seedRecords(client, records)
    if (drop.length) {
      const store = d.transaction(STORE, 'readwrite').objectStore(STORE)
      for (const slot of drop) store.delete(slot)
    }
  } catch {
    // no cache: the page reads as before
  }
}

/** Keeps every kept query read live from now on, written in batches (a page reads hundreds of sources). */
export function persistLocalCache(client: QueryClient): () => void {
  if (!usable()) return () => {}
  const due = new Map<string, Query>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = async () => {
    timer = undefined
    const records = [...due.values()].map((q) => recordOf(q)).filter((r): r is CacheRecord => !!r)
    due.clear()
    if (!records.length) return
    try {
      const store = (await open()).transaction(STORE, 'readwrite').objectStore(STORE)
      for (const r of records) store.put(r)
    } catch {
      // full or refused: the next visit reads live
    }
  }
  return client.getQueryCache().subscribe((e) => {
    if (e.type !== 'updated' || e.action.type !== 'success') return
    // a seed (this cache, the hourly snapshot) is dated before the page: only live reads are written
    if (e.query.state.dataUpdatedAt < PAGE_START) return
    const slot = slotOf(e.query.queryKey)
    if (!slot) return
    due.set(slot, e.query)
    timer ??= setTimeout(() => void flush(), 2_000)
  })
}

/** Of the queries on screen that match, those still showing a cached reading: the oldest date and how many are read again. */
export function cachedShown(client: QueryClient, match: (key: QueryKey) => boolean): { at: number; refreshing: number } | undefined {
  let at = Infinity
  let refreshing = 0
  for (const q of client.getQueryCache().getAll()) {
    if (q.state.data === undefined || q.state.dataUpdatedAt >= PAGE_START || q.getObserversCount() === 0 || !match(q.queryKey)) continue
    at = Math.min(at, q.state.dataUpdatedAt)
    if (q.state.fetchStatus === 'fetching') refreshing++
  }
  return at < Infinity ? { at, refreshing } : undefined
}

/** `cachedShown` as a hook, re-read at every change of the cache. `match` should keep its identity. */
export function useCachedShown(match: (key: QueryKey) => boolean) {
  const client = useQueryClient()
  const subscribe = useCallback((cb: () => void) => client.getQueryCache().subscribe(notifyManager.batchCalls(cb)), [client])
  // a string, so that the store's value only changes when what it says does
  const read = useCallback(() => {
    const c = cachedShown(client, match)
    return c ? `${c.at}:${c.refreshing}` : ''
  }, [client, match])
  const value = useSyncExternalStore(subscribe, read)
  if (!value) return undefined
  const [at, refreshing] = value.split(':').map(Number)
  return { at, refreshing }
}
