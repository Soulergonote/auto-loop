import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SCANNER,
  MAX_PINS,
  bestPair,
  cleanPins,
  cleanScanner,
  loadPins,
  loadScanner,
  savePair,
  savePins,
  togglePin,
  saveScanner,
  savedPair,
  scannerFromQuery,
  scannerQuery,
} from './prefs'
import type { ScanRow } from './aaveScan'

function fakeStorage() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}

describe('scanner filters in the address', () => {
  it('writes nothing for the defaults', () => {
    expect(scannerQuery(DEFAULT_SCANNER)).toBe('')
    expect(scannerFromQuery('')).toBeUndefined()
  })

  it('round-trips every filter', () => {
    const p = { protocol: 'aave', scope: 9745, hf: '1.2', filter: 'stable', negative: true, noBonus: true, capacity: '100k' } as const
    const q = scannerQuery(p)
    expect(q).toBe('protocole=aave&reseau=9745&hf=1.2&paires=stables&negatifs=1&sansbonus=1&capacite=100k')
    expect(scannerFromQuery(q)).toEqual(p)
  })

  it('drops what it does not know', () => {
    expect(scannerFromQuery('protocole=euler&reseau=abc&hf=9&paires=x&capacite=5k')).toEqual(DEFAULT_SCANNER)
    expect(cleanScanner({ scope: -1, negative: 'yes' })).toEqual(DEFAULT_SCANNER)
  })
})

describe('remembered in the browser', () => {
  beforeEach(() => void ((globalThis as { localStorage?: unknown }).localStorage = fakeStorage()))
  afterEach(() => void delete (globalThis as { localStorage?: unknown }).localStorage)

  it('keeps the last pair of each network', () => {
    expect(savedPair('base')).toBeUndefined()
    savePair('base', 'wstETH', 'WETH')
    savePair('plasma', 'USDe', 'GHO')
    expect(savedPair('base')).toEqual({ collateral: 'wstETH', debt: 'WETH' })
    expect(savedPair('plasma')).toEqual({ collateral: 'USDe', debt: 'GHO' })
  })

  it('ignores garbage', () => {
    localStorage.setItem('auto-loop.pairs', '{"base":{"collateral":1}}')
    expect(savedPair('base')).toBeUndefined()
    localStorage.setItem('auto-loop.scanner', 'not json')
    expect(loadScanner('#scanner')).toEqual(DEFAULT_SCANNER)
  })

  it('prefers a shared link to the saved filters', () => {
    saveScanner({ ...DEFAULT_SCANNER, hf: '1.5' })
    expect(loadScanner('#scanner').hf).toBe('1.5')
    expect(loadScanner('#scanner?hf=1.05').hf).toBe('1.05')
  })

  it('works without storage', () => {
    delete (globalThis as { localStorage?: unknown }).localStorage
    expect(savedPair('base')).toBeUndefined()
    expect(() => savePair('base', 'a', 'b')).not.toThrow()
  })
})

describe('pair the Boucle opens on', () => {
  const row = (apy: number, correlated = true, flags: ScanRow['flags'] = []) => ({ apy, correlated, flags }) as ScanRow
  it('takes the best correlated pair with a positive yield and room', () => {
    const rows = [row(0.3, false), row(0.2, true, ['lowCapacity']), row(0.08), row(0.12), row(-0.01)]
    expect(bestPair(rows)?.apy).toBe(0.12)
  })
  it('gives none when nothing pays', () => {
    expect(bestPair([row(-0.02), row(0.5, false)])).toBeUndefined()
  })
})

describe('pinned pairs (U2)', () => {
  beforeEach(() => void ((globalThis as { localStorage?: unknown }).localStorage = fakeStorage()))
  afterEach(() => void delete (globalThis as { localStorage?: unknown }).localStorage)
  const pin = (group: string) => ({ group, pair: `pair ${group}`, place: 'Plasma · Aave', chainId: 9745, protocol: 'aave' as const })

  it('starts empty and survives a reload', () => {
    expect(loadPins()).toEqual([])
    savePins(togglePin([], pin('a')))
    expect(loadPins()).toEqual([pin('a')])
  })

  it('toggles back and forth', () => {
    const one = togglePin([], pin('a'))
    const two = togglePin(one, pin('b'))
    expect(two.map((p) => p.group)).toEqual(['a', 'b'])
    expect(togglePin(two, pin('a')).map((p) => p.group)).toEqual(['b'])
  })

  it('ignores garbage and duplicates', () => {
    localStorage.setItem('auto-loop.pins', 'not json')
    expect(loadPins()).toEqual([])
    expect(cleanPins({ group: 'a' })).toEqual([])
    expect(
      cleanPins([
        pin('a'),
        { group: 1 },
        null,
        { group: '', pair: '', place: '' },
        { ...pin('c'), chainId: 'x' },
        { ...pin('d'), protocol: 'euler' },
        pin('a'),
        pin('b'),
      ]),
    ).toEqual([pin('a'), pin('b')])
  })

  it('keeps the last ones past the limit', () => {
    const many = Array.from({ length: MAX_PINS + 3 }, (_, i) => pin(String(i)))
    const kept = cleanPins(many)
    expect(kept).toHaveLength(MAX_PINS)
    expect(kept[0].group).toBe('3')
  })

  it('works without storage', () => {
    delete (globalThis as { localStorage?: unknown }).localStorage
    expect(loadPins()).toEqual([])
    expect(() => savePins([pin('a')])).not.toThrow()
  })
})
