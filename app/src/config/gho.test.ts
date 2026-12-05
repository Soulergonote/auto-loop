import { describe, expect, it } from 'vitest'
import { arbitrum, base, mainnet, monad, plasma } from 'viem/chains'
import { GSM_ADAPTER, GSMS, executorRouters, ghoOn, gsmFor, v2Routers } from '.'

describe('GHO Stability Modules', () => {
  it('are known on Plasma, Ethereum (USDC, USDT), Arbitrum and Monad only', () => {
    expect([...new Set(GSMS.map((g) => g.chainId))].sort()).toEqual([mainnet.id, monad.id, plasma.id, arbitrum.id].sort())
    expect(ghoOn(base.id)).toBeUndefined()
  })

  it('pair GHO with the stablecoin of their wrapper, either way round', () => {
    const p = GSMS.find((g) => g.chainId === plasma.id)!
    expect(gsmFor(plasma.id, p.asset, p.gho)).toBe(p)
    expect(gsmFor(plasma.id, p.gho, p.asset)).toBe(p)
    expect(gsmFor(plasma.id, p.gho, p.vault)).toBeUndefined()
    const usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
    expect(gsmFor(mainnet.id, ghoOn(mainnet.id)!, usdc)?.label).toBe('GSM USDC')
  })

  it('add the adapter to the V2 routers of their chains only', () => {
    expect(v2Routers(plasma.id).at(-1)).toMatchObject({ id: 'gsm', router: GSM_ADAPTER })
    expect(v2Routers(plasma.id, ['gsm'])).toEqual(executorRouters(plasma.id))
    expect(v2Routers(base.id)).toEqual(executorRouters(base.id))
    expect(executorRouters(plasma.id).some((r) => r.router === GSM_ADAPTER)).toBe(false)
  })
})
