import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadRateFilters, saveRateFilters } from './prefs'
import { DEFAULT_FILTERS } from '../../domain/dollarRates'

const fakeStorage = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
}

describe('rate filters', () => {
  beforeEach(() => void ((globalThis as { localStorage?: unknown }).localStorage = fakeStorage()))
  afterEach(() => void delete (globalThis as { localStorage?: unknown }).localStorage)

  it('round-trips, and starts from the defaults', () => {
    expect(loadRateFilters()).toEqual(DEFAULT_FILTERS)
    saveRateFilters({ asset: 'GHO', chainId: 9745, minUsd: 1_000_000 })
    expect(loadRateFilters()).toEqual({ asset: 'GHO', chainId: 9745, minUsd: 1_000_000 })
  })
  it('replaces what it cannot read by the default', () => {
    localStorage.setItem('auto-loop.rates', JSON.stringify({ asset: 3, chainId: -1, minUsd: 42 }))
    expect(loadRateFilters()).toEqual(DEFAULT_FILTERS)
    localStorage.setItem('auto-loop.rates', '{oops')
    expect(loadRateFilters()).toEqual(DEFAULT_FILTERS)
  })
})
