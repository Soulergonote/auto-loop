import { describe, expect, it } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { MARKETS, getMarket } from '../config'
import { decodeSnapshot, encodeSnapshot } from './snapshotCodec'
import { LOCAL_MAX_AGE_MS, PAGE_START, cachedShown, recordOf, seedRecords, slotOf, type CacheRecord } from './localCache'

describe('local cache of the reads (D4)', () => {
  it('keeps the Scanner and Positions families only, by slot', () => {
    expect(slotOf(['snapshot', 'base'])).toBe('["snapshot","base"]')
    expect(slotOf(['aave-v4-reserves-3', 1, 8453])).toBe('["aave-v4-reserves-3",1,8453]')
    // the list's read time at the end is a version: a newer read takes the same slot
    expect(slotOf(['morpho-held', 1, '0xabc', 111])).toBe(slotOf(['morpho-held', 1, '0xabc', 222]))
    expect(slotOf(['position', 'base', undefined])).toBeUndefined()
    expect(slotOf(['history', 'x'])).toBeUndefined()
    expect(slotOf([42])).toBeUndefined()
  })

  it('carries infinite health factors, and refuses what JSON would flatten', () => {
    const back = decodeSnapshot<{ hf: number; low: number }>(encodeSnapshot({ hf: Infinity, low: -Infinity }, true))
    expect(back).toEqual({ hf: Infinity, low: -Infinity })
    expect(() => encodeSnapshot({ s: new Set([1]) }, true)).toThrow()
    expect(() => encodeSnapshot({ d: new Date() }, true)).toThrow()
    expect(() => encodeSnapshot({ m: getMarket(MARKETS[0].id), n: 1n, map: new Map([[1, 2]]) }, true)).not.toThrow()
  })

  it('records a live read and seeds it back dated, newest reading first', async () => {
    const live = new QueryClient()
    await live.fetchQuery({ queryKey: ['position', 'base', '0xabc'], queryFn: () => ({ healthFactor: Infinity, supplied: 5n }) })
    const rec = recordOf(live.getQueryCache().find({ queryKey: ['position', 'base', '0xabc'] })!, 'b1')!
    expect(rec.slot).toBe('["position","base","0xabc"]')

    const old = { ...rec, at: Date.now() - 2 * 3_600_000 }
    const next = new QueryClient()
    next.setQueryData(['snapshot', 'x'], 'fresh')
    const drop = seedRecords(
      next,
      [
        old,
        { ...old, slot: '["snapshot","x"]', key: ['snapshot', 'x'], text: '"stale"' },
        { ...old, slot: '["merkl",1]', key: ['merkl', 1], build: 'b0' },
        { ...old, slot: '["merkl",2]', key: ['merkl', 2], at: Date.now() - LOCAL_MAX_AGE_MS - 1 },
      ] satisfies CacheRecord[],
      Date.now(),
      'b1',
    )
    expect(next.getQueryData(['position', 'base', '0xabc'])).toEqual({ healthFactor: Infinity, supplied: 5n })
    expect(next.getQueryState(['position', 'base', '0xabc'])!.dataUpdatedAt).toBe(old.at)
    expect(next.getQueryData(['snapshot', 'x'])).toBe('fresh')
    expect(drop).toEqual(['["merkl",1]', '["merkl",2]'])
  })

  it('tells which watched queries still show a cached reading', () => {
    const client = new QueryClient()
    const at = PAGE_START - 3_600_000
    client.setQueryData(['position', 'base', '0xabc'], 1, { updatedAt: at })
    client.setQueryData(['position', 'eth', '0xabc'], 1)
    expect(cachedShown(client, () => true)).toBeUndefined() // nobody watches
    const unsub = new QueryObserver(client, { queryKey: ['position', 'base', '0xabc'], enabled: false }).subscribe(() => {})
    new QueryObserver(client, { queryKey: ['position', 'eth', '0xabc'], enabled: false }).subscribe(() => {})
    expect(cachedShown(client, (k) => k[0] === 'position')).toEqual({ at, refreshing: 0 })
    unsub()
    expect(cachedShown(client, (k) => k[0] === 'position')).toBeUndefined()
  })
})
