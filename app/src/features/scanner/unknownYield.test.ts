import { describe, expect, it } from 'vitest'
import { symbolsText, unknownYield } from './unknownYield'

const line = (group: string, pair: string, nativeUnknown = true) => ({ group, pair, nativeUnknown })

describe('pairs with an uncounted token yield (D8)', () => {
  it('counts one per group, collaterals with most pairs first', () => {
    const u = unknownYield([
      line('a', 'apxUSD / USDC'),
      line('a', 'apxUSD / USDC'),
      line('b', 'USDai / USDC'),
      line('c', 'USDai / USDT0'),
      line('d', 'sUSDe / USDC', false),
    ])
    expect(u).toEqual({ pairs: 3, symbols: ['USDai', 'apxUSD'] })
    expect(unknownYield([])).toEqual({ pairs: 0, symbols: [] })
  })

  it('names the first collaterals, then how many more', () => {
    expect(symbolsText(['A', 'B'])).toBe('A, B')
    expect(symbolsText(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D et 1 autre')
    expect(symbolsText(['A', 'B', 'C', 'D', 'E', 'F'], 3)).toBe('A, B, C et 3 autres')
  })
})
