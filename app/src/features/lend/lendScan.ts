/**
 * M18 « Prêter » : where a USD stablecoin earns the most when simply lent, no loop and no liquidation. One line per
 * place it can be lent: an Aave v3 reserve, an Aave v4 spoke, a Morpho Blue market or a Morpho vault, with the Merkl
 * bonuses a plain lender gets. Only reserves and markets someone borrows from (the loopers pay the lenders) are kept.
 * Pure functions over what the Scanner already reads, tested without a chain.
 */
import type { Address } from 'viem'
import { marketPlace, networkName } from '../../config'
import type { Snapshot, SnapReserve } from '../../protocols/aave/snapshot'
import { aaveRateCurve } from '../../protocols/aave/snapshot'
import type { V4Reserve } from '../../protocols/aavev4/reserves'
import type { MorphoMarket } from '../../protocols/morpho/markets'
import { aprToApy, apyToApr, morphoCurve, ratesAfter } from '../../domain/irm'
import { isUsdStable } from '../../domain/pairs'
import { endingRewards, type Campaign, type MorphoCampaign } from '../../services/merkl'
import { fmtLltv } from '../../ui/format'
import { aaveMarketUrl, aaveV4SpokeUrl, morphoMarketUrl, morphoVaultUrl } from '../../services/links'
import type { MorphoVault } from './vaults'

export type LendVenue = 'v3' | 'v4' | 'market' | 'vault'

export type LendLine = {
  key: string
  /** same stablecoin (by symbol) on the same network: one line in the table, the best place in front */
  group: string
  symbol: string
  token: Address
  chainId: number
  network: string
  protocol: 'aave' | 'morpho'
  venue: LendVenue
  /** protocol · network, as the Scanner writes it */
  place: string
  /** which reserve, spoke, market or vault */
  where: string
  /** the lending rate (after the amount's own effect on it, with an amount) */
  supplyApy: number
  /** the token's own yield (a savings stablecoin), 0 for a plain one */
  nativeApy: number
  /** Merkl bonuses a lender with no debt gets */
  rewardsApy: number
  rewardsEnd?: number
  /** A5: the APY once the bonuses with a known end are over */
  apyAfterRewards: number
  apy: number
  /** with an amount: the APY at today's rate, before the deposit lowers it */
  apyBefore?: number
  /** what the borrowers (the loopers) pay there */
  borrowApy?: number
  utilization?: number
  /** what lenders can take out right now, USD (the cash left); unknown for a vault */
  withdrawableUsd?: number
  /** what can still be deposited before a supply cap, USD; undefined = no cap */
  roomUsd?: number
  /** total lent there, USD */
  sizeUsd: number
  /** a bonus with conditions the app does not check */
  conditional: boolean
  links: { href?: string; title: string }[]
  bonusUrls: string[]
}

/** At or above this utilization a market is saturated: high rate, but lenders may wait to withdraw. */
export const SATURATED = 0.95
/** At or above this, there is practically nothing to withdraw. */
export const LOCKED = 0.995

export type LendOptions = { amountUsd?: number; nowMs?: number }

const groupOf = (chainId: number, symbol: string) => `${chainId}:${symbol.toUpperCase()}`

/** Merkl bonuses of an Aave reserve a lender gets: supply and net lending (nothing borrowed to subtract), without a health factor ceiling. */
export function aaveLenderCampaigns(all: Campaign[] | undefined, aToken: string): Campaign[] {
  const a = aToken.toLowerCase()
  return (all ?? []).filter((c) => (c.kind === 'supply' || c.kind === 'netLending') && c.token === a && c.maxHealthFactor === undefined && c.apr > 0)
}

/** What an Aave v3 market lends in USD stablecoins that can be borrowed. */
export function aaveLendLines(snapshot: Snapshot, campaigns: Campaign[] | undefined, opts: LendOptions = {}): LendLine[] {
  const { market } = snapshot
  const out: LendLine[] = []
  for (const r of snapshot.reserves) {
    const c = r.config
    if (!isUsdStable(r) || !c.active || c.paused || c.frozen || !c.borrowingEnabled) continue
    const after = opts.amountUsd ? aaveRatesAfterDeposit(r, opts.amountUsd) : undefined
    const supplyApy = after ?? r.supplyApy
    const nativeApy = r.native?.apy ?? 0
    const yields = aaveLenderCampaigns(campaigns, r.aToken).map((campaign) => ({ campaign, apy: campaign.apr }))
    const rewardsApy = yields.reduce((s, y) => s + y.apy, 0)
    const ending = endingRewards(yields, opts.nowMs)
    const apy = supplyApy + nativeApy + rewardsApy
    const cash = Number(r.cashBase) / 1e8
    const debt = Number(r.totalDebtBase) / 1e8
    out.push({
      key: `v3:${market.id}:${r.token.address}`,
      group: groupOf(market.chain.id, r.token.symbol),
      symbol: r.token.symbol,
      token: r.token.address,
      chainId: market.chain.id,
      network: networkName(market.label),
      protocol: 'aave',
      venue: 'v3',
      place: marketPlace(market),
      where: 'Réserve',
      supplyApy,
      nativeApy,
      rewardsApy,
      rewardsEnd: ending.endsAt,
      apyAfterRewards: apy - ending.apy,
      apy,
      apyBefore: after !== undefined ? r.supplyApy + nativeApy + rewardsApy : undefined,
      borrowApy: r.borrowApy,
      utilization: cash + debt > 0 ? debt / (cash + debt) : 0,
      withdrawableUsd: cash,
      roomUsd: capRoomUsd(c.supplyCap, r),
      sizeUsd: Number(r.totalSupplyBase) / 1e8,
      conditional: yields.some((y) => y.campaign.conditional),
      links: [{ href: aaveMarketUrl(market), title: `Marché ${marketPlace(market)}` }],
      bonusUrls: [...new Set(yields.flatMap((y) => (y.campaign.merklUrl ? [y.campaign.merklUrl] : [])))],
    })
  }
  return out
}

/** Supply APY right after `amountUsd` more is lent, from the reserve's curve; undefined without one. */
function aaveRatesAfterDeposit(r: SnapReserve, amountUsd: number): number | undefined {
  const curve = aaveRateCurve(r)
  return curve ? ratesAfter(curve, { supply: amountUsd })?.supplyApy : undefined
}

/** Room under a supply cap (whole tokens, 0 = none), USD. */
function capRoomUsd(capTokens: bigint, r: SnapReserve): number | undefined {
  if (capTokens === 0n) return undefined
  const room = Number(capTokens * r.price - r.totalSupplyBase) / 1e8
  return Math.max(0, room)
}

/** Aave v4: every spoke that lends a borrowable USD stablecoin (the spokes of one hub share its rate). */
export function v4LendLines(reserves: V4Reserve[], opts: LendOptions = {}): LendLine[] {
  const out: LendLine[] = []
  for (const r of reserves) {
    if (!isUsdStable(r) || !r.canBorrow) continue
    const after = opts.amountUsd && r.curve ? ratesAfter(r.curve, { supply: opts.amountUsd })?.supplyApy : undefined
    const supplyApy = after ?? r.supplyApy
    const apy = supplyApy + r.underlyingApy + r.supplyRewardApy
    const cash = r.curve?.cash
    const debt = r.curve?.debt
    out.push({
      key: `v4:${r.chainId}:${r.spoke.address}:${r.reserveId}`,
      group: groupOf(r.chainId, r.token.symbol),
      symbol: r.token.symbol,
      token: r.token.address,
      chainId: r.chainId,
      network: r.network,
      protocol: 'aave',
      venue: 'v4',
      place: `Aave v4 · ${r.network}`,
      where: `Spoke ${r.spoke.name}`,
      supplyApy,
      nativeApy: r.underlyingApy,
      rewardsApy: r.supplyRewardApy,
      rewardsEnd: r.ending.supply.endsAt,
      apyAfterRewards: apy - r.ending.supply.apy,
      apy,
      apyBefore: after !== undefined ? r.supplyApy + r.underlyingApy + r.supplyRewardApy : undefined,
      borrowApy: r.borrowApy,
      utilization: cash !== undefined && debt !== undefined && cash + debt > 0 ? debt / (cash + debt) : undefined,
      withdrawableUsd: cash,
      roomUsd: r.suppliableUsd,
      sizeUsd: cash !== undefined && debt !== undefined ? cash + debt : 0,
      conditional: false,
      links: [{ href: aaveV4SpokeUrl(r.chainId, r.spoke.address), title: `Spoke ${r.spoke.name} sur Aave` }],
      bonusUrls: [],
    })
  }
  return out
}

/** Supply APY of a Morpho market: the borrowers' rate on the lent share, less Morpho's fee (per second, compounded). */
export const morphoSupplyApy = (borrowApy: number, utilization: number, fee = 0) => aprToApy(apyToApr(borrowApy) * utilization * (1 - fee))

/** Supply APY after `addUsd` more is lent: utilization falls, and the AdaptiveCurveIRM lowers the borrow rate with it. */
export function morphoSupplyApyAfter(borrowApy: number, suppliedUsd: number, borrowedUsd: number, addUsd: number, fee = 0): number | undefined {
  if (suppliedUsd <= 0) return undefined
  const u0 = borrowedUsd / suppliedUsd
  const u1 = borrowedUsd / (suppliedUsd + addUsd)
  const atTarget = apyToApr(borrowApy) / morphoCurve(u0)
  return aprToApy(atTarget * morphoCurve(u1) * u1 * (1 - fee))
}

/** Merkl campaigns paying the lenders of a Morpho market (on the market, or on its loan token anywhere). */
export function morphoSupplyCampaigns(all: MorphoCampaign[] | undefined, m: Pick<MorphoMarket, 'id' | 'loan'>): MorphoCampaign[] {
  const id = m.id.toLowerCase()
  const loan = m.loan.address.toLowerCase()
  return (all ?? []).filter((c) => c.side === 'supply' && c.token === loan && (c.market === undefined || c.market === id))
}

/** Morpho Blue: every listed market whose loan token is a USD stablecoin. */
export function morphoLendLines(markets: MorphoMarket[], network: string, campaigns: MorphoCampaign[] | undefined, opts: LendOptions = {}): LendLine[] {
  const out: LendLine[] = []
  for (const m of markets) {
    if (!isUsdStable({ price: BigInt(Math.round(m.loanUsd * 1e8)), token: m.loan })) continue
    const sizeUsd = m.borrowUsd + m.liquidityUsd
    if (sizeUsd <= 0) continue
    const now = morphoSupplyApy(m.borrowApy, m.utilization, m.fee)
    const after = opts.amountUsd ? morphoSupplyApyAfter(m.borrowApy, sizeUsd, m.borrowUsd, opts.amountUsd, m.fee) : undefined
    const supplyApy = after ?? now
    const list = morphoSupplyCampaigns(campaigns, m)
    const yields = list.map((campaign) => ({ campaign, apy: campaign.apr }))
    const rewardsApy = yields.reduce((s, y) => s + y.apy, 0)
    const ending = endingRewards(yields, opts.nowMs)
    const apy = supplyApy + rewardsApy
    out.push({
      key: `market:${m.chainId}:${m.id}`,
      group: groupOf(m.chainId, m.loan.symbol),
      symbol: m.loan.symbol,
      token: m.loan.address,
      chainId: m.chainId,
      network,
      protocol: 'morpho',
      venue: 'market',
      place: `Morpho · ${network}`,
      where: `Marché ${m.collateral.symbol} · LLTV ${fmtLltv(m.lltv)}`,
      supplyApy,
      nativeApy: 0,
      rewardsApy,
      rewardsEnd: ending.endsAt,
      apyAfterRewards: apy - ending.apy,
      apy,
      apyBefore: after !== undefined ? now + rewardsApy : undefined,
      borrowApy: m.borrowApy,
      utilization: m.utilization,
      withdrawableUsd: m.liquidityUsd,
      sizeUsd,
      conditional: list.some((c) => c.conditional),
      links: [{ href: morphoMarketUrl(m.chainId, m.id), title: 'Marché sur Morpho' }],
      bonusUrls: [...new Set(list.flatMap((c) => (c.merklUrl ? [c.merklUrl] : [])))],
    })
  }
  return out
}

/**
 * Morpho vaults lending a USD stablecoin, `stables` = the network's stablecoins by lowercase address (a vault's API entry
 * names no symbol). Rates are DefiLlama's (base and rewards, the curator's fee already taken), not read on-chain.
 */
export function vaultLendLines(vaults: MorphoVault[], network: string, stables: Map<string, string>): LendLine[] {
  const out: LendLine[] = []
  for (const v of vaults) {
    const symbol = stables.get(v.asset.toLowerCase())
    if (!symbol) continue
    const apy = v.apyBase + v.apyReward
    out.push({
      key: `vault:${v.chainId}:${v.address}`,
      group: groupOf(v.chainId, symbol),
      symbol,
      token: v.asset,
      chainId: v.chainId,
      network,
      protocol: 'morpho',
      venue: 'vault',
      place: `Morpho · ${network}`,
      where: `Coffre ${v.name}`,
      supplyApy: v.apyBase,
      nativeApy: 0,
      rewardsApy: v.apyReward,
      apyAfterRewards: apy,
      apy,
      sizeUsd: v.tvlUsd,
      conditional: false,
      links: [{ href: morphoVaultUrl(v.chainId, v.address), title: 'Coffre sur Morpho' }],
      bonusUrls: [],
    })
  }
  return out
}

/** The stablecoins a network's Morpho markets lend, by lowercase address → symbol (to name the vaults' assets). */
export function stablesOf(markets: MorphoMarket[] | undefined): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of markets ?? [])
    if (isUsdStable({ price: BigInt(Math.round(m.loanUsd * 1e8)), token: m.loan })) out.set(m.loan.address.toLowerCase(), m.loan.symbol)
  return out
}
