import { describe, expect, it } from 'vitest'
import { ptUnderlying, stableFamily } from './stableFamily'

describe('stableFamily (A18)', () => {
  it('groups the known issuers, whatever the case', () => {
    expect(stableFamily('USDe')).toBe('Ethena')
    expect(stableFamily('sUSDe')).toBe('Ethena')
    expect(stableFamily('sUSDS')).toBe('Sky')
    expect(stableFamily('sDAI')).toBe('Sky')
    expect(stableFamily('stkGHO')).toBe('GHO')
    expect(stableFamily('syrupUSDC')).toBe('Maple')
    expect(stableFamily('USDT0')).toBe('Tether')
    expect(stableFamily('usdc')).toBe('Circle')
    expect(stableFamily('fxSAVE')).toBe('f(x)')
    expect(stableFamily('sfrxUSD')).toBe('Frax')
    expect(stableFamily('scrvUSD')).toBe('Curve')
    expect(stableFamily('USDtb')).toBe('Ethena')
    expect(stableFamily('stkGHO')).toBe('GHO')
  })

  it('reads a PT as its underlying', () => {
    expect(ptUnderlying('PT-sUSDE-25SEP2025')).toBe('sUSDE')
    expect(ptUnderlying('PT-USDe-27NOV2025')).toBe('USDe')
    expect(stableFamily('PT-sUSDE-25SEP2025')).toBe('Ethena')
    expect(stableFamily('PT-syrupUSDC-29JAN2026')).toBe('Maple')
  })

  it('takes a staking prefix off an unknown symbol, only before a capital letter', () => {
    expect(stableFamily('sUSDai')).toBe('USDAI')
    expect(stableFamily('USDai')).toBe('USDAI')
    expect(stableFamily('PT-USDAI-19FEB2026')).toBe('USDAI')
    expect(stableFamily('stcUSD')).toBe('STCUSD')
    expect(stableFamily('satUSD')).toBe('SATUSD')
  })
})
