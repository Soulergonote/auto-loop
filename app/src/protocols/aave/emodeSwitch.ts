/**
 * Changing the eMode of an open Aave position: what each category would give, and whether Aave accepts the switch.
 * Aave's rules (validateSetUserEMode then validateHealthFactor, aave-v3-origin):
 * - every borrowed asset must be borrowable in the target (its bitmap; outside eMode, the reserve's « borrowing enabled »);
 * - every asset used as collateral must keep a non-zero LTV there (v3.2+ pools; older pools such as SparkLend skip it);
 * - the health factor with the target's liquidation thresholds must stay at 1 or more (the LTV is not checked).
 */
import type { SnapReserve } from './snapshot'
import type { EModeCategory } from './useMarket'

/** One reserve of the account: amounts in oracle base units, and whether it counts as collateral (unknown: it does). */
export type EModeHolding = { reserve: SnapReserve; suppliedBase: bigint; borrowedBase: bigint; asCollateral?: boolean }

/** A token a category accepts, flagged when the account holds it in that role (collateral, or debt). */
export type Allowed = { symbol: string; held: boolean }

export type EModeOption = {
  /** 0 = outside eMode */
  id: number
  label: string
  current: boolean
  /** LTV and liquidation threshold of the position's main collateral in this category */
  ltvBps: number
  liquidationThresholdBps: number
  /** the account's health factor after the switch */
  healthFactor: number
  /** highest loop leverage of the main collateral: 1 / (1 − LTV) */
  maxLeverage: number
  collaterals: Allowed[]
  borrowables: Allowed[]
  /** why Aave would refuse the switch; empty: allowed */
  blocks: string[]
}

const hasBit = (bitmap: bigint, id: number) => ((bitmap >> BigInt(id)) & 1n) === 1n

/** LTV and liquidation threshold of a reserve for an account in `category` (none: outside eMode). */
export function reserveRisk(r: SnapReserve, category?: EModeCategory): { ltvBps: number; liquidationThresholdBps: number } {
  if (category && hasBit(category.collateralBitmap, r.id))
    return { ltvBps: hasBit(category.ltvZeroBitmap, r.id) ? 0 : category.ltvBps, liquidationThresholdBps: category.liquidationThresholdBps }
  return { ltvBps: r.config.ltvBps, liquidationThresholdBps: r.config.liquidationThresholdBps }
}

/** Whether an account in `category` (none: outside eMode) may hold a debt in `r`, as setUserEMode checks it. */
const borrowable = (r: SnapReserve, category?: EModeCategory) => (category ? hasBit(category.borrowableBitmap, r.id) : r.config.borrowingEnabled)

const byHeldThenSymbol = (a: Allowed, b: Allowed) => Number(b.held) - Number(a.held) || a.symbol.localeCompare(b.symbol)

/**
 * Every eMode the account could be in (outside eMode first), with the health factor after a switch and Aave's reasons
 * to refuse it. The health factor is today's, scaled by the change of the collateral's weighted liquidation threshold,
 * so it stays exact with the pool's own prices. Order: the current one, the allowed ones by health factor, the others.
 */
export function emodeOptions(
  categories: EModeCategory[],
  reserves: SnapReserve[],
  position: { holdings: EModeHolding[]; healthFactor: number; eModeCategory: number },
): EModeOption[] {
  const { holdings, healthFactor, eModeCategory } = position
  // a pool before Aave v3.2 (SparkLend) does not check the collateral
  const legacy = categories.some((c) => c.legacy)
  const now = categories.find((c) => c.id === eModeCategory)
  const collateral = holdings.filter((h) => h.asCollateral !== false && h.suppliedBase > 0n)
  const main = [...collateral].sort((a, b) => (b.suppliedBase > a.suppliedBase ? 1 : b.suppliedBase < a.suppliedBase ? -1 : 0))[0]
  const weighted = (c?: EModeCategory) => collateral.reduce((s, h) => s + Number(h.suppliedBase) * reserveRisk(h.reserve, c).liquidationThresholdBps, 0)
  const before = weighted(now)
  const supplied = new Set(collateral.map((h) => h.reserve.id))
  const owed = new Set(holdings.filter((h) => h.borrowedBase > 0n).map((h) => h.reserve.id))
  const option = (c?: EModeCategory): EModeOption => {
    const id = c?.id ?? 0
    const blocks: string[] = []
    const debts = holdings.filter((h) => h.borrowedBase > 0n && !borrowable(h.reserve, c)).map((h) => h.reserve.token.symbol)
    if (debts.length) blocks.push(`${debts.join(', ')} non empruntable${debts.length > 1 ? 's' : ''}`)
    const zero = legacy ? [] : collateral.filter((h) => reserveRisk(h.reserve, c).ltvBps === 0).map((h) => h.reserve.token.symbol)
    if (zero.length) blocks.push(`${zero.join(', ')} sans LTV (collatéral refusé)`)
    const hf = !Number.isFinite(healthFactor) || before === 0 ? healthFactor : (healthFactor * weighted(c)) / before
    if (hf < 1) blocks.push('health factor sous 1')
    const risk = main ? reserveRisk(main.reserve, c) : { ltvBps: c?.ltvBps ?? 0, liquidationThresholdBps: c?.liquidationThresholdBps ?? 0 }
    const listed = reserves.filter((r) => r.config.active)
    return {
      id,
      label: c ? c.label : 'Sans eMode',
      current: id === eModeCategory,
      ...risk,
      healthFactor: hf,
      maxLeverage: risk.ltvBps > 0 && risk.ltvBps < 10_000 ? 10_000 / (10_000 - risk.ltvBps) : 1,
      collaterals: listed
        .filter((r) => reserveRisk(r, c).ltvBps > 0 && (!c || hasBit(c.collateralBitmap, r.id)))
        .map((r) => ({ symbol: r.token.symbol, held: supplied.has(r.id) }))
        .sort(byHeldThenSymbol),
      borrowables: listed
        .filter((r) => borrowable(r, c))
        .map((r) => ({ symbol: r.token.symbol, held: owed.has(r.id) }))
        .sort(byHeldThenSymbol),
      blocks,
    }
  }
  const all = [option(undefined), ...categories.map(option)]
  const rank = (o: EModeOption) => (o.current ? 0 : o.blocks.length === 0 ? 1 : 2)
  return all.sort((a, b) => rank(a) - rank(b) || b.healthFactor - a.healthFactor || a.id - b.id)
}
