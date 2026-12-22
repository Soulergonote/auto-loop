import { describe, expect, it } from 'vitest'
import { aaveLendLines, morphoLendLines, morphoSupplyApy, morphoSupplyApyAfter, stablesOf, v4LendLines, vaultLendLines } from './lendScan'
import { matchVaults, type LlamaPool, type RestVault } from './vaults'
import { cleanLend, loadSide, DEFAULT_LEND } from './prefs'
import { morphoMerkl, toMorphoCampaign, type Campaign, type MorphoCampaign } from '../../services/merkl'
import type { Snapshot, SnapReserve } from '../../protocols/aave/snapshot'
import type { V4Reserve } from '../../protocols/aavev4/reserves'
import { USD, addr, reserve } from '../../test/testReserves'
import { MORPHO_MARKETS } from '../../test/morphoMarkets'

const snapshot = (reserves: SnapReserve[]): Snapshot => ({
  market: { id: 'plasma', label: 'Plasma', chain: { id: 9745 } } as Snapshot['market'],
  reserves,
  emodes: [],
  premiumBps: 0n,
})

const campaign = (o: Partial<Campaign>): Campaign => ({
  name: 'c',
  kind: 'supply',
  apr: 0.02,
  token: addr(0xa01).toLowerCase(),
  tokens: [],
  forbiddenBorrows: [],
  conditional: false,
  ...o,
})

describe('aaveLendLines', () => {
  const gho = reserve(1, 'GHO', {
    supplyApy: 0.03,
    borrowApy: 0.045,
    cashBase: 1_000_000n * USD,
    totalDebtBase: 9_000_000n * USD,
    totalSupplyBase: 10_000_000n * USD,
  })

  it('keeps the borrowable USD stablecoins only', () => {
    const weth = reserve(2, 'WETH', { price: 3000n * USD })
    const frozen = reserve(3, 'USDT')
    frozen.config.frozen = true
    const notBorrowed = reserve(4, 'sUSDe', { price: 120_000_000n })
    notBorrowed.config.borrowingEnabled = false
    const lines = aaveLendLines(snapshot([gho, weth, frozen, notBorrowed]), [])
    expect(lines.map((l) => l.symbol)).toEqual(['GHO'])
    const l = lines[0]
    expect(l.utilization).toBeCloseTo(0.9)
    expect(l.withdrawableUsd).toBe(1_000_000)
    expect(l.sizeUsd).toBe(10_000_000)
    expect(l.borrowApy).toBe(0.045)
    expect(l.roomUsd).toBeUndefined()
    expect(l.group).toBe('9745:GHO')
    expect(l.place).toBe('Aave · Plasma')
  })

  it('gives the room under a supply cap', () => {
    const capped = reserve(1, 'GHO', { supplyCap: 12_000_000n, totalSupplyBase: 10_000_000n * USD })
    expect(aaveLendLines(snapshot([capped]), [])[0].roomUsd).toBe(2_000_000)
  })

  it('counts the Merkl bonuses a lender without debt gets, with their end', () => {
    const end = Math.floor(Date.UTC(2027, 0, 7) / 1000)
    const campaigns = [
      campaign({ apr: 0.02, endsAt: end, merklUrl: 'https://app.merkl.xyz/opportunities/a' }),
      campaign({ kind: 'netLending', apr: 0.01 }),
      // only paid at a health factor a lender never has
      campaign({ apr: 0.05, maxHealthFactor: 1.2 }),
      campaign({ kind: 'borrow', apr: 0.04, token: addr(0xd01).toLowerCase() }),
      campaign({ apr: 0.07, token: addr(0xa09).toLowerCase() }),
    ]
    const l = aaveLendLines(snapshot([gho]), campaigns, { nowMs: Date.UTC(2026, 11, 22) })[0]
    expect(l.rewardsApy).toBeCloseTo(0.03)
    expect(l.apy).toBeCloseTo(0.06)
    expect(l.rewardsEnd).toBe(end)
    expect(l.apyAfterRewards).toBeCloseTo(0.04)
    expect(l.bonusUrls).toEqual(['https://app.merkl.xyz/opportunities/a'])
  })

  it('lowers the rate by the deposit when the curve is known', () => {
    const irm = { optimal: 0.9, base: 0, slope1: 0.05, slope2: 0.6, reserveFactor: 0.1 }
    const r = { ...gho, irm }
    const l = aaveLendLines(snapshot([r]), [], { amountUsd: 5_000_000 })[0]
    expect(l.apyBefore).toBeCloseTo(0.03)
    expect(l.supplyApy).toBeLessThan(0.03)
    expect(l.apy).toBe(l.supplyApy)
  })
})

describe('v4LendLines', () => {
  const r = (o: Partial<V4Reserve>): V4Reserve => ({
    chainId: 1,
    network: 'Ethereum',
    reserveId: 0,
    hub: 'Core',
    spoke: { name: 'Main', address: addr(0xb1) },
    token: { address: addr(0xc1), symbol: 'USDC', name: 'USDC', decimals: 6 },
    price: USD,
    supplyApy: 0.04,
    underlyingApy: 0,
    borrowApy: 0.05,
    supplyRewardApy: 0.01,
    borrowRewardApy: 0,
    ending: { supply: { apy: 0.01, endsAt: 1_800_000_000 }, borrow: { apy: 0 } },
    collateralFactor: 0,
    collateralRisk: 0,
    canCollateral: false,
    canBorrow: true,
    borrowableUsd: 0,
    suppliableUsd: 3e6,
    curve: { kind: 'aave', irm: { optimal: 0.9, base: 0, slope1: 0.06, slope2: 0.6, reserveFactor: 0.1 }, cash: 2e6, debt: 8e6 },
    ...o,
  })

  it('lists the spokes lending a borrowable stablecoin, with the hub liquidity', () => {
    const lines = v4LendLines([
      r({}),
      r({ canBorrow: false, reserveId: 1 }),
      r({ token: { address: addr(0xc2), symbol: 'WETH', name: 'WETH', decimals: 18 }, price: 3000n * USD }),
    ])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      where: 'Spoke Main',
      apy: 0.05,
      apyAfterRewards: 0.04,
      utilization: 0.8,
      withdrawableUsd: 2e6,
      roomUsd: 3e6,
      sizeUsd: 1e7,
    })
  })
})

describe('Morpho lending', () => {
  it('pays lenders the borrow rate on the lent share, less the fee', () => {
    expect(morphoSupplyApy(0.1, 0.9)).toBeCloseTo(1.1 ** 0.9 - 1, 10)
    expect(morphoSupplyApy(0.1, 0.9, 0.1)).toBeCloseTo(1.1 ** 0.81 - 1, 10)
    expect(morphoSupplyApy(0.1, 0)).toBe(0)
  })

  it('lowers the supply rate as a deposit lowers the utilization', () => {
    expect(morphoSupplyApyAfter(0.1, 100, 90, 0)).toBeCloseTo(morphoSupplyApy(0.1, 0.9), 10)
    const after = morphoSupplyApyAfter(0.1, 100, 90, 50)!
    expect(after).toBeLessThan(morphoSupplyApy(0.1, 0.9))
    expect(after).toBeGreaterThan(0)
    expect(morphoSupplyApyAfter(0.1, 0, 0, 10)).toBeUndefined()
  })

  it('lists the markets lending a stablecoin, with the supply campaigns of that market or token', () => {
    const usdc = MORPHO_MARKETS.filter((m) => m.loan.symbol === 'USDC')
    const [a, b] = usdc
    const campaigns: MorphoCampaign[] = [
      { side: 'supply', market: a.id.toLowerCase(), token: a.loan.address.toLowerCase(), apr: 0.02, conditional: false, merklUrl: 'u1' },
      { side: 'supply', token: a.loan.address.toLowerCase(), apr: 0.01, conditional: true },
      { side: 'collateral', market: a.id.toLowerCase(), token: a.collateral.address.toLowerCase(), apr: 0.5, conditional: false },
    ]
    const lines = morphoLendLines(MORPHO_MARKETS, 'Ethereum', campaigns)
    expect(lines.map((l) => l.symbol)).toEqual(usdc.map(() => 'USDC'))
    const la = lines.find((l) => l.key.endsWith(a.id))!
    const lb = lines.find((l) => l.key.endsWith(b.id))!
    expect(la.rewardsApy).toBeCloseTo(0.03)
    expect(la.conditional).toBe(true)
    expect(la.bonusUrls).toEqual(['u1'])
    expect(lb.rewardsApy).toBeCloseTo(0.01)
    expect(la.supplyApy).toBeCloseTo(morphoSupplyApy(a.borrowApy, a.utilization), 10)
    expect(la.withdrawableUsd).toBe(a.liquidityUsd)
    expect(la.where).toMatch(/^Marché /)
    expect(stablesOf(MORPHO_MARKETS).get(a.loan.address.toLowerCase())).toBe('USDC')
  })

  it('keeps supply campaigns out of the loops (morphoMerkl) and reads them from Merkl', () => {
    const m = MORPHO_MARKETS.find((x) => x.loan.symbol === 'USDC')!
    const supplyOnly: MorphoCampaign[] = [{ side: 'supply', market: m.id.toLowerCase(), token: m.loan.address.toLowerCase(), apr: 0.02, conditional: false }]
    expect(morphoMerkl(supplyOnly, { id: m.id, collateral: m.collateral.address, loan: m.loan.address }).urls).toEqual([])
    const parsed = toMorphoCampaign({
      id: 'x',
      type: 'MORPHOSUPPLY',
      action: 'LEND',
      name: 'Supply USDC',
      identifier: m.id,
      apr: 3,
      campaigns: [{ params: { market: m.id, targetToken: m.loan.address } }],
    })
    expect(parsed).toMatchObject({ side: 'supply', market: m.id.toLowerCase(), token: m.loan.address.toLowerCase(), apr: 0.03 })
  })
})

describe('Morpho vaults', () => {
  const usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
  const rest: RestVault[] = [
    { chain_id: 1, vault_address: '0xbeef01735c132ada46aa9aa4c54623caa92a64cb', name: 'Steakhouse USDC', symbol: 'steakUSDC', asset_address: usdc },
    { chain_id: 1, vault_address: '0x0000000000000000000000000000000000000001', name: 'Twin A', symbol: 'twin', asset_address: usdc },
    { chain_id: 1, vault_address: '0x0000000000000000000000000000000000000002', name: 'Twin B', symbol: 'twin', asset_address: usdc },
  ]
  const pool = (o: Partial<LlamaPool>): LlamaPool => ({
    chain: 'Ethereum',
    project: 'morpho-blue',
    symbol: 'STEAKUSDC',
    tvlUsd: 5e7,
    apyBase: 4,
    apyReward: 0.5,
    stablecoin: true,
    underlyingTokens: [usdc.toLowerCase()],
    ...o,
  })

  it('matches DefiLlama rates to the vaults of Morpho on network, symbol and asset', () => {
    const out = matchVaults(rest, [
      pool({}),
      pool({ symbol: 'TWIN' }),
      pool({ chain: 'Base' }),
      pool({ project: 'aave-v3' }),
      pool({ stablecoin: false }),
      pool({ tvlUsd: 500 }),
      pool({ chain: 'Fantom' }),
    ])
    expect(out).toEqual([
      { chainId: 1, address: '0xBEEF01735c132Ada46AA9aA4c54623cAA92A64CB', name: 'Steakhouse USDC', asset: usdc, apyBase: 0.04, apyReward: 0.005, tvlUsd: 5e7 },
    ])
    const lines = vaultLendLines(out, 'Ethereum', new Map([[usdc.toLowerCase(), 'USDC']]))
    expect(lines[0]).toMatchObject({ symbol: 'USDC', where: 'Coffre Steakhouse USDC', apy: 0.045, rewardsApy: 0.005, venue: 'vault', sizeUsd: 5e7 })
    expect(lines[0].links[0].href).toBe('https://app.morpho.org/ethereum/vault/0xBEEF01735c132Ada46AA9aA4c54623cAA92A64CB')
    // a vault of an asset that is not a known stablecoin is left out
    expect(vaultLendLines(out, 'Ethereum', new Map())).toEqual([])
  })
})

describe('prefs', () => {
  it('cleans what the browser kept', () => {
    expect(cleanLend(undefined)).toEqual(DEFAULT_LEND)
    expect(cleanLend({ protocol: 'morpho', scope: 9745, size: '10m', noBonus: true })).toEqual({ protocol: 'morpho', scope: 9745, size: '10m', noBonus: true })
    expect(cleanLend({ protocol: 'x', scope: -1, size: 3, noBonus: 'yes' })).toEqual(DEFAULT_LEND)
  })

  it('opens the side named in the address', () => {
    expect(loadSide('#scanner/preter')).toBe('lend')
    expect(loadSide('#scanner?hf=1.1')).toBe('loop')
  })
})
