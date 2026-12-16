/**
 * Each protocol's data → rows of the Taux page (A19, domain/dollarRates.ts). Only dollars (isUsdStable) are kept, at
 * the protocol's own rate: Merkl bonuses and a token's own yield are left out (the Scanner counts them).
 */
import type { Address } from 'viem'
import { MARKETS, MORPHO_NETWORKS, marketInstance, networkName, protocolName } from '../../config'
import type { DollarRate } from '../../domain/dollarRates'
import { isUsdStable } from '../../domain/pairs'
import type { Snapshot } from '../../protocols/aave/snapshot'
import type { V4Reserve } from '../../protocols/aavev4/reserves'
import type { MorphoMarket } from '../../protocols/morpho/markets'
import { MIDNIGHT_APP_URL, type MidnightLevel, type MidnightRate, type MidnightToken } from '../../protocols/morpho/midnight'
import type { DollarPt } from '../../protocols/pendle/api'
import { aaveMarketUrl, aaveV4SpokeUrl, morphoMarketUrl, pendleMarketUrl } from '../../services/links'
import { tokenKey, type SourceData } from '../../services/yield/tokenYield'
import { ONCHAIN_RATES } from '../../services/yield/yieldTokens'
import { fmtAddress, ptShortSymbol } from '../../ui/format'

/** Chains only Pendle or Midnight list here: their names. */
const OTHER_NETWORKS: Record<number, string> = { 56: 'BNB Chain', 4217: 'Tempo' }

/** A chain's name as the rest of the app writes it (Aave markets, then Morpho networks). */
export function networkLabel(chainId: number): string {
  const aave = MARKETS.find((m) => m.chain.id === chainId)
  if (aave) return networkName(aave.label)
  return MORPHO_NETWORKS.find((n) => n.chain.id === chainId)?.label ?? OTHER_NETWORKS[chainId] ?? `Réseau ${chainId}`
}

const priced = (usd: number, symbol: string) => ({ price: BigInt(Math.round(Math.max(usd, 0) * 1e8)), token: { symbol } })

/** Aave v3 and SparkLend: reserves in dollars that can be borrowed now (active, not frozen or paused). */
export function aaveRows(snapshot: Snapshot): DollarRate[] {
  const m = snapshot.market
  return snapshot.reserves
    .filter((r) => r.config.active && !r.config.frozen && !r.config.paused && r.config.borrowingEnabled && isUsdStable(r))
    .map((r) => ({
      key: `aave-${m.id}-${r.token.address}`,
      asset: r.token.symbol,
      chainId: m.chain.id,
      network: networkName(m.label),
      protocol: protocolName(m),
      // Ethereum Core and Prime are two markets of one network; SparkLend is named by its protocol already
      detail: m.fork ? undefined : marketInstance(m.label),
      kind: 'variable' as const,
      lend: r.supplyApy,
      borrow: r.borrowApy,
      sizeUsd: Number(r.totalSupplyBase) / 1e8,
      href: aaveMarketUrl(m),
    }))
}

/** Aave v4: reserves in dollars each spoke lets borrow; the base borrow rate, before a collateral's risk premium. */
export function v4Rows(reserves: V4Reserve[]): DollarRate[] {
  return reserves
    .filter((r) => r.canBorrow && isUsdStable(r))
    .map((r) => ({
      key: `v4-${r.chainId}-${r.spoke.address}-${r.reserveId}`,
      asset: r.token.symbol,
      chainId: r.chainId,
      network: MARKETS.some((m) => m.chain.id === r.chainId) ? networkLabel(r.chainId) : r.network,
      protocol: 'Aave v4',
      detail: r.spoke.name,
      kind: 'variable' as const,
      lend: r.supplyApy,
      borrow: r.borrowApy,
      sizeUsd: r.curve ? r.curve.cash + r.curve.debt : r.borrowableUsd,
      href: aaveV4SpokeUrl(r.chainId, r.spoke.address),
    }))
}

/**
 * Morpho Blue: the listed markets of each dollar lent on a network, as one line: what suppliers earn weighted by
 * supply, what borrowers pay weighted by debt, the whole supply as size, the largest market as link. Markets whose
 * supply rate was not read (an older snapshot) count in the borrow rate and the size only.
 */
export function morphoRows(chainId: number, markets: MorphoMarket[]): DollarRate[] {
  const byLoan = new Map<string, MorphoMarket[]>()
  for (const m of markets) {
    if (!m.listed || !isUsdStable(priced(m.loanUsd, m.loan.symbol))) continue
    const k = m.loan.address.toLowerCase()
    byLoan.set(k, [...(byLoan.get(k) ?? []), m])
  }
  return [...byLoan.values()].flatMap((ms) => {
    const supplied = (m: MorphoMarket) => m.borrowUsd + m.liquidityUsd
    const size = ms.reduce((s, m) => s + supplied(m), 0)
    if (size <= 0) return []
    const withSupply = ms.filter((m) => m.supplyApy !== undefined)
    const supplyBase = withSupply.reduce((s, m) => s + supplied(m), 0)
    const debt = ms.reduce((s, m) => s + m.borrowUsd, 0)
    const largest = ms.reduce((a, b) => (supplied(b) > supplied(a) ? b : a))
    return [
      {
        key: `morpho-${chainId}-${ms[0].loan.address}`,
        asset: ms[0].loan.symbol,
        chainId,
        network: networkLabel(chainId),
        protocol: 'Morpho',
        detail: `${ms.length} marché${ms.length > 1 ? 's' : ''}`,
        kind: 'variable' as const,
        lend: supplyBase > 0 ? withSupply.reduce((s, m) => s + m.supplyApy! * supplied(m), 0) / supplyBase : undefined,
        borrow: debt > 0 ? ms.reduce((s, m) => s + m.borrowApy * m.borrowUsd, 0) / debt : undefined,
        sizeUsd: size,
        href: morphoMarketUrl(chainId, largest.id),
      },
    ]
  })
}

/** Published savings rates (SSR, ASR…) found by readOnchainRates; size unknown. */
export function savingsRows(found: SourceData): DollarRate[] {
  return ONCHAIN_RATES.flatMap((x) => {
    const f = found.get(tokenKey(x.chainId, x.token))
    if (!f) return []
    return [
      {
        key: `savings-${x.chainId}-${x.token}`,
        asset: x.asset,
        chainId: x.chainId,
        network: networkLabel(x.chainId),
        protocol: x.label === 'ASR' ? 'Aave' : 'Sky',
        detail: `${x.label} · ${x.symbol}`,
        kind: 'savings' as const,
        lend: f.apy,
      },
    ]
  })
}

/** Pendle PTs redeemed for a dollar: their implied APY, fixed until maturity. */
export const ptRows = (pts: DollarPt[]): DollarRate[] =>
  pts.map((p) => ({
    key: `pt-${p.chainId}-${p.market}`,
    asset: p.asset,
    chainId: p.chainId,
    network: networkLabel(p.chainId),
    protocol: 'Pendle',
    detail: ptShortSymbol(p.symbol),
    kind: 'fixed' as const,
    maturity: p.expiry,
    lend: p.impliedApy,
    sizeUsd: p.liquidityUsd,
    href: pendleMarketUrl(p.chainId, p.market),
  }))

/**
 * Morpho Midnight: for each dollar and maturity, a line per side with the best offer of at least `minUsd` (an offer is
 * taken whole or in part: a larger one behind a tiny best one is the rate that can really be had). The collaterals of
 * its book are named, its loan token aside (every book accepts it at 98 %).
 */
export function midnightRows(rates: MidnightRate[], tokens: Map<string, MidnightToken>, minUsd: number): DollarRate[] {
  return rates.flatMap((r) => {
    const loan = tokens.get(tokenKey(r.chainId, r.loanToken))
    if (!loan || !isUsdStable(priced(loan.usd, loan.symbol))) return []
    const usd = (l: MidnightLevel) => (Number(l.assets) / 10 ** loan.decimals) * loan.usd
    const symbol = (a: Address) => tokens.get(tokenKey(r.chainId, a))?.symbol ?? fmtAddress(a)
    const line = (side: 'lend' | 'borrow', levels: MidnightLevel[]): DollarRate[] => {
      const l = levels.find((x) => usd(x) >= minUsd)
      if (!l) return []
      const backing = l.collaterals.filter((c) => c.toLowerCase() !== r.loanToken.toLowerCase()).map(symbol)
      return [
        {
          key: `midnight-${r.chainId}-${r.loanToken}-${r.maturity}-${side}`,
          asset: loan.symbol,
          chainId: r.chainId,
          network: networkLabel(r.chainId),
          protocol: 'Midnight',
          detail: backing.length > 0 ? `contre ${backing.join(', ')}` : undefined,
          kind: 'fixed',
          maturity: r.maturity,
          [side]: l.apy,
          sizeUsd: usd(l),
          href: MIDNIGHT_APP_URL,
        },
      ]
    }
    return [...line('lend', r.lend), ...line('borrow', r.borrow)]
  })
}
