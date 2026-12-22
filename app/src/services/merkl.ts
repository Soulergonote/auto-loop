import { useQuery } from '@tanstack/react-query'
import { isAddress, type Address } from 'viem'
import { DEMO, type Market } from '../config'
import { fmtHf } from '../ui/format'
import { merklOpportunityUrl } from './links'

/**
 * Merkl incentive campaigns on Aave v3 (public API, no key). What each campaign type rewards, as the API
 * describes it (checked 2026-11-01):
 * - AAVE_SUPPLY / AAVE_BORROW: the supply on an aToken / the borrow on a variable debt token (identifier = that
 *   address). A suffix marks a restricted audience (e.g. JUMPER, bridgers only): skipped, except BORROW_BL
 *   (Ethena "looping required": borrow stablecoins, health factor at most 2, never borrow USDe), kept as conditional.
 * - AAVE_NET_LENDING: supply minus the borrows of the assets listed in the description.
 * - AAVE_NET_BORROWING: borrow minus the supplies of the assets listed in the description.
 * - AAVE_BORROW_FROM_COLLATERAL: borrowing one asset against one given collateral.
 * Campaigns are tied to a reserve by the aToken / debt token address (explorerAddress), never by the underlying
 * alone: Ethereum has several Aave markets on the same assets. `apr` comes in percent.
 */
const MERKL_API = 'https://api.merkl.xyz/v4/opportunities'
const PAGE = 100

export type CampaignKind = 'supply' | 'borrow' | 'netLending' | 'netBorrowing' | 'borrowFromCollateral'

export type Campaign = {
  name: string
  kind: CampaignKind
  /** fraction per year */
  apr: number
  /** aToken (supply kinds) or variable debt token (borrow kinds), lowercase */
  token: string
  /** net kinds: symbols whose borrows (net lending) or supplies (net borrowing) are subtracted; undefined = unknown */
  netOf?: string[]
  /** borrowFromCollateral: addresses of the campaign's tokens (borrowed and collateral underlyings), lowercase */
  tokens: string[]
  /**
   * net kinds, exact list from the campaign parameters: variable debt tokens subtracted (net lending) or aTokens
   * subtracted (net borrowing), lowercase. Preferred over `netOf` when present.
   */
  netOfTokens?: string[]
  /** reward only while the account's health factor is at or below this (e.g. Ethena looping campaigns) */
  maxHealthFactor?: number
  /** variable debt tokens that must not be borrowed (lowercase) */
  forbiddenBorrows: string[]
  /** eligibility rules the app could not read: the description has to be checked by hand */
  conditional: boolean
  /** end of the last live campaign, unix seconds */
  endsAt?: number
  description?: string
  url?: string
  /** the opportunity's page on app.merkl.xyz */
  merklUrl?: string
}

type Hook = { healthFactorThreshold?: string; borrowBytesLike?: string[]; [k: string]: unknown }

type Opportunity = {
  id?: string
  type: string
  action: string
  name: string
  identifier: string
  explorerAddress?: string
  description?: string
  apr?: number
  depositUrl?: string
  tokens?: { address?: string }[]
  latestCampaignEnd?: string | number
  campaigns?: { params?: { hooks?: Hook[]; borrowTokens?: string[]; supplyTokens?: string[]; [k: string]: unknown } }[]
}

const KINDS: Record<string, CampaignKind> = {
  AAVE_SUPPLY: 'supply',
  AAVE_BORROW: 'borrow',
  AAVE_NET_LENDING: 'netLending',
  AAVE_NET_BORROWING: 'netBorrowing',
  AAVE_BORROW_FROM_COLLATERAL: 'borrowFromCollateral',
}

/** "(USDS supply minus USDS, USDT, USDC borrows)" -> ['USDS', 'USDT', 'USDC'] */
export function parseNetOf(description: string | undefined): string[] | undefined {
  const m = description?.match(/minus ([^)]+?) (?:borrows|supplies)\)/)
  return m ? m[1].split(',').map((s) => s.trim().toLowerCase()) : undefined
}

const lower = (xs: string[] | undefined) => (xs ?? []).filter((x) => isAddress(x)).map((x) => x.toLowerCase())

export function toCampaign(o: Opportunity): Campaign | undefined {
  const kind = KINDS[o.type]
  if (!kind || !o.apr || o.apr <= 0 || !o.explorerAddress || !isAddress(o.explorerAddress)) return undefined
  let conditional = false
  if (kind === 'supply' || kind === 'borrow') {
    const suffix = o.identifier.slice(42)
    if (suffix === 'BORROW_BL') conditional = true
    else if (suffix) return undefined // restricted audience
  }
  // conditions and netted tokens, merged over the opportunity's live campaigns
  const params = (o.campaigns ?? []).map((c) => c.params ?? {})
  const hooks = params.flatMap((p) => p.hooks ?? [])
  const thresholds = hooks.map((h) => Number(h.healthFactorThreshold)).filter((x) => x > 0)
  const forbiddenBorrows = [...new Set(hooks.flatMap((h) => lower(h.borrowBytesLike)))]
  const known = (h: Hook) => h.healthFactorThreshold !== undefined || h.borrowBytesLike !== undefined
  // a rule we read is checked by the app; one we cannot read keeps the campaign flagged
  if (hooks.some((h) => !known(h))) conditional = true
  else if (hooks.length) conditional = false
  const nettedLists = params.map((p) => (kind === 'netLending' ? p.borrowTokens : kind === 'netBorrowing' ? p.supplyTokens : undefined)).filter((l) => !!l)
  const end = Number(o.latestCampaignEnd)
  return {
    name: o.name,
    kind,
    apr: o.apr / 100,
    token: o.explorerAddress.toLowerCase(),
    netOf: kind === 'netLending' || kind === 'netBorrowing' ? parseNetOf(o.description) : undefined,
    netOfTokens: nettedLists.length ? [...new Set(nettedLists.flatMap(lower))] : undefined,
    tokens: (o.tokens ?? []).map((t) => t.address?.toLowerCase()).filter((a): a is string => !!a),
    maxHealthFactor: thresholds.length ? Math.min(...thresholds) : undefined,
    forbiddenBorrows,
    conditional,
    endsAt: end > 0 ? end : undefined,
    description: o.description,
    url: o.depositUrl,
    merklUrl: o.id ? merklOpportunityUrl(o.id) : undefined,
  }
}

export async function fetchCampaigns(chainId: number, signal: AbortSignal): Promise<Campaign[]> {
  const out: Campaign[] = []
  for (let page = 0; page < 5; page++) {
    const q = new URLSearchParams({
      chainId: String(chainId),
      mainProtocolId: 'aave',
      status: 'LIVE',
      items: String(PAGE),
      page: String(page),
      campaigns: 'true',
    })
    const res = await fetch(`${MERKL_API}?${q}`, { signal })
    if (!res.ok) throw new Error(`Merkl : HTTP ${res.status}`)
    const list = (await res.json()) as Opportunity[]
    for (const o of list) {
      const c = toCampaign(o)
      if (c) out.push(c)
    }
    if (list.length < PAGE) break
  }
  return out
}

/** Live campaigns of a chain, cached 5 minutes (shared by the loop view, the scanner and the positions). */
export const merklQuery = (chainId: number) => ({
  queryKey: ['merkl', chainId],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchCampaigns(chainId, signal),
  enabled: !DEMO,
  staleTime: 5 * 60_000,
  retry: 1,
})

/**
 * Merkl pages of the bonuses the app reads from Aave v4's own API, which does not name the Merkl opportunity: told
 * apart by the protocol page Merkl sends to (`depositUrl`), the Aave v4 asset on pro.aave.com, with the side in the
 * opportunity type (AAVE_V4_*_SUPPLY / _LENDING or _BORROW / _BORROWING).
 */
export type BonusPage = { url: string; depositUrl: string; type: string; identifier: string }

export async function fetchBonusPages(chainId: number, signal: AbortSignal): Promise<BonusPage[]> {
  const out: BonusPage[] = []
  for (let page = 0; page < 3; page++) {
    const q = new URLSearchParams({ chainId: String(chainId), mainProtocolId: 'aave', status: 'LIVE', items: String(PAGE), page: String(page) })
    const res = await fetch(`${MERKL_API}?${q}`, { signal })
    if (!res.ok) throw new Error(`Merkl : HTTP ${res.status}`)
    const list = (await res.json()) as Opportunity[]
    for (const o of list)
      if (o.id && o.depositUrl && o.type.startsWith('AAVE_V4_'))
        out.push({ url: merklOpportunityUrl(o.id), depositUrl: o.depositUrl.toLowerCase(), type: o.type, identifier: o.identifier.toLowerCase() })
    if (list.length < PAGE) break
  }
  return out
}

export const bonusPagesQuery = (chainId: number, enabled = true) => ({
  queryKey: ['merkl-pages', chainId],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchBonusPages(chainId, signal),
  enabled: enabled && !DEMO,
  staleTime: 30 * 60_000,
  retry: 1,
})

/** Merkl page of the bonus on supplying (collateral) or borrowing (debt) an asset on Aave v4. */
export function v4BonusPage(pages: BonusPage[] | undefined, asset: string, side: 'supply' | 'borrow') {
  const borrow = (t: string) => /BORROW/.test(t)
  return pages?.find((p) => p.depositUrl.endsWith(`/${asset.toLowerCase()}`) && borrow(p.type) === (side === 'borrow'))?.url
}

/**
 * Merkl campaigns on Morpho Blue positions (M7), as the API describes them (checked 2026-11-26):
 * - MORPHOCOLLATERAL: collateral deposited in one market (params.market, full id); MORPHOCOLLATERAL_SINGLETOKEN: the
 *   token as collateral in any market (targetToken);
 * - MORPHOBORROW: the borrow of one market; MORPHOBORROW_SINGLETOKEN: borrowing the token in any market.
 * Morpho's REST API gives no rewards (its GraphQL API counted the borrow campaigns, never the collateral ones), so
 * both sides come from here. A whitelist restricts the audience: skipped; a hook (boost, referral, health factor
 * rule) is a condition the app does not check: kept, flagged.
 */
export type MorphoCampaign = {
  /** M18: « supply » pays the lenders of a market (the loan token), not a loop */
  side: 'collateral' | 'borrow' | 'supply'
  /** the market's id (lowercase), or undefined for a campaign on the token in any market */
  market?: string
  /** collateral (collateral side) or loan token (borrow side), lowercase */
  token: string
  /** fraction per year */
  apr: number
  conditional: boolean
  endsAt?: number
  merklUrl?: string
}

type MorphoParams = { market?: string; targetToken?: string; hooks?: unknown[]; whitelist?: string[] }

const MORPHO_KINDS: Record<string, { side: MorphoCampaign['side']; single: boolean }> = {
  MORPHOCOLLATERAL: { side: 'collateral', single: false },
  MORPHOCOLLATERAL_SINGLETOKEN: { side: 'collateral', single: true },
  MORPHOBORROW: { side: 'borrow', single: false },
  MORPHOBORROW_SINGLETOKEN: { side: 'borrow', single: true },
  MORPHOSUPPLY: { side: 'supply', single: false },
  MORPHOSUPPLY_SINGLETOKEN: { side: 'supply', single: true },
}

export function toMorphoCampaign(o: Opportunity): MorphoCampaign | undefined {
  const kind = MORPHO_KINDS[o.type]
  if (!kind || !o.apr || o.apr <= 0) return undefined
  const params = (o.campaigns ?? []).map((c) => (c.params ?? {}) as MorphoParams)
  if (params.some((p) => (p.whitelist?.length ?? 0) > 0)) return undefined
  const market = params.find((p) => p.market)?.market?.toLowerCase()
  const token = (params.find((p) => p.targetToken)?.targetToken ?? (kind.single ? o.identifier : undefined))?.toLowerCase()
  if (!token || !isAddress(token) || (!kind.single && !market)) return undefined
  const end = Number(o.latestCampaignEnd)
  return {
    side: kind.side,
    market: kind.single ? undefined : market,
    token,
    apr: o.apr / 100,
    conditional: params.some((p) => (p.hooks?.length ?? 0) > 0),
    endsAt: end > 0 ? end : undefined,
    merklUrl: o.id ? merklOpportunityUrl(o.id) : undefined,
  }
}

export async function fetchMorphoCampaigns(chainId: number, signal: AbortSignal): Promise<MorphoCampaign[]> {
  const out: MorphoCampaign[] = []
  for (let page = 0; page < 5; page++) {
    const q = new URLSearchParams({
      chainId: String(chainId),
      mainProtocolId: 'morpho',
      status: 'LIVE',
      items: String(PAGE),
      page: String(page),
      campaigns: 'true',
    })
    const res = await fetch(`${MERKL_API}?${q}`, { signal })
    if (!res.ok) throw new Error(`Merkl : HTTP ${res.status}`)
    const list = (await res.json()) as Opportunity[]
    for (const o of list) {
      const c = toMorphoCampaign(o)
      if (c) out.push(c)
    }
    if (list.length < PAGE) break
  }
  return out
}

/** Live Morpho campaigns of a chain (M7), cached 5 minutes like the Aave ones. */
export const morphoCampaignsQuery = (chainId: number, enabled = true) => ({
  queryKey: ['merkl-morpho', chainId],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchMorphoCampaigns(chainId, signal),
  enabled: enabled && !DEMO,
  staleTime: 5 * 60_000,
  retry: 1,
})

/** What Merkl adds to a Morpho loop, unlevered: APR on the collateral, APR on the borrow. */
export type MorphoMerkl = {
  collateralApr: number
  borrowApr: number
  conditional: boolean
  endsAt?: number
  /** A5: the APRs above that stop at a known date (the rest has no known end) */
  endingApr: { collateral: number; borrow: number }
  /** every counted campaign's page, and the biggest one of each side */
  urls: string[]
  pages: { collateral?: string; borrow?: string }
}

export const NO_MORPHO_MERKL: MorphoMerkl = { collateralApr: 0, borrowApr: 0, conditional: false, endingApr: { collateral: 0, borrow: 0 }, urls: [], pages: {} }

/** The campaigns that pay on a Morpho market's collateral and borrow. The end is the soonest one among those counted. */
export function morphoMerkl(all: MorphoCampaign[] | undefined, market: { id: string; collateral: string; loan: string }, nowMs = Date.now()): MorphoMerkl {
  const id = market.id.toLowerCase()
  const fits = (c: MorphoCampaign) =>
    c.side !== 'supply' && c.token === (c.side === 'collateral' ? market.collateral : market.loan).toLowerCase() && (c.market === undefined || c.market === id)
  const counted = (all ?? []).filter(fits)
  if (!counted.length) return NO_MORPHO_MERKL
  const page = (side: MorphoCampaign['side']) => counted.filter((c) => c.side === side && c.merklUrl).sort((a, b) => b.apr - a.apr)[0]?.merklUrl
  const sum = (side: MorphoCampaign['side'], list = counted) => list.filter((c) => c.side === side).reduce((s, c) => s + c.apr, 0)
  const ending = counted.filter((c) => c.endsAt !== undefined && c.endsAt * 1000 > nowMs)
  return {
    collateralApr: sum('collateral'),
    borrowApr: sum('borrow'),
    conditional: counted.some((c) => c.conditional),
    endsAt: ending.length ? Math.min(...ending.map((c) => c.endsAt!)) : undefined,
    endingApr: { collateral: sum('collateral', ending), borrow: sum('borrow', ending) },
    urls: [...new Set(counted.flatMap((c) => (c.merklUrl ? [c.merklUrl] : [])))],
    pages: { collateral: page('collateral'), borrow: page('borrow') },
  }
}

/** The loop's yield from these campaigns, on equity: collateral APR × L, borrow APR × (L − 1). */
export const morphoMerklApy = (m: MorphoMerkl, leverage: number) => m.collateralApr * leverage + m.borrowApr * (leverage - 1)

/** A5: the part of morphoMerklApy that stops at `m.endsAt` or later. */
export const morphoEndingApy = (m: MorphoMerkl, leverage: number) => m.endingApr.collateral * leverage + m.endingApr.borrow * (leverage - 1)

export function useCampaigns(market: Market) {
  return useQuery(merklQuery(market.chain.id))
}

type Side = { token: { address: Address; symbol: string }; aToken: Address; variableDebtToken: Address }

/** Campaigns that pay on this pair: supplying the collateral and borrowing the debt asset. */
export function campaignsForPair(all: Campaign[] | undefined, collateral: Side, debt: Side) {
  const aToken = collateral.aToken.toLowerCase()
  const debtToken = debt.variableDebtToken.toLowerCase()
  const supply = (all ?? []).filter((c) => (c.kind === 'supply' || c.kind === 'netLending') && c.token === aToken)
  const borrow = (all ?? []).filter(
    (c) =>
      c.token === debtToken &&
      (c.kind === 'borrow' || c.kind === 'netBorrowing' || (c.kind === 'borrowFromCollateral' && c.tokens.includes(collateral.token.address.toLowerCase()))),
  )
  return { supply, borrow }
}

export type PairCampaigns = ReturnType<typeof campaignsForPair>

/** Rules of a campaign the position breaks (empty = eligible as far as the app can tell). */
export function unmetConditions(c: Campaign, position: { healthFactor: number; debtToken: Address }): string[] {
  const out: string[] = []
  if (c.maxHealthFactor !== undefined && !(position.healthFactor <= c.maxHealthFactor))
    out.push(`health factor ${fmtHf(position.healthFactor)} au-dessus du maximum ${fmtHf(c.maxHealthFactor)}`)
  if (c.forbiddenBorrows.includes(position.debtToken.toLowerCase())) out.push('l’actif emprunté est exclu par la campagne')
  return out
}

/** Splits the pair's campaigns into those the position qualifies for and those it does not, with the reasons. */
export function eligibleForPosition(p: PairCampaigns, position: { healthFactor: number; debtToken: Address }) {
  const excluded: { campaign: Campaign; reasons: string[] }[] = []
  const keep = (c: Campaign) => {
    const reasons = unmetConditions(c, position)
    if (reasons.length) excluded.push({ campaign: c, reasons })
    return reasons.length === 0
  }
  return { pair: { supply: p.supply.filter(keep), borrow: p.borrow.filter(keep) }, excluded }
}

/**
 * Reward yield of each campaign on the equity of a loop at `leverage` (collateral = leverage x equity, debt =
 * (leverage - 1) x equity, in value). A net campaign that subtracts the other leg of the loop only pays on the
 * difference.
 */
export function campaignYields(p: PairCampaigns, leverage: number, collateral: Side, debt: Side): { campaign: Campaign; apy: number }[] {
  const supplied = leverage
  const borrowed = leverage - 1
  const netted = (c: Campaign, other: Side) =>
    c.netOfTokens !== undefined
      ? c.netOfTokens.includes((c.kind === 'netLending' ? other.variableDebtToken : other.aToken).toLowerCase())
      : c.netOf === undefined || c.netOf.includes(other.token.symbol.toLowerCase())
  return [
    ...p.supply.map((c) => ({ campaign: c, apy: c.apr * (c.kind === 'netLending' && netted(c, debt) ? Math.max(0, supplied - borrowed) : supplied) })),
    ...p.borrow.map((c) => ({ campaign: c, apy: c.apr * (c.kind === 'netBorrowing' && netted(c, collateral) ? Math.max(0, borrowed - supplied) : borrowed) })),
  ]
}

/** Days until the campaign's last known end (Infinity when the API gives none). */
export function daysLeft(c: Campaign, nowMs = Date.now()): number {
  return c.endsAt === undefined ? Infinity : Math.max(0, (c.endsAt * 1000 - nowMs) / 86_400_000)
}

/** Average reward yield over the next `days`, each campaign counted only until its known end. */
export function rewardsOverHorizon(yields: { campaign: Campaign; apy: number }[], days: number, nowMs = Date.now()): number {
  return yields.reduce((s, y) => s + (y.apy * Math.min(days, daysLeft(y.campaign, nowMs))) / days, 0)
}

/**
 * A5: the part of the reward yield that stops at a known date, and the first of those dates. A campaign the API gives
 * no end for keeps paying; one already over counts for nothing. The APY « puis X % » is the APY minus `apy`.
 */
export function endingRewards(yields: { campaign: { endsAt?: number }; apy: number }[], nowMs = Date.now()): { apy: number; endsAt?: number } {
  const dated = yields.filter((y) => y.campaign.endsAt !== undefined && y.campaign.endsAt * 1000 > nowMs)
  return { apy: dated.reduce((s, y) => s + y.apy, 0), endsAt: dated.length ? Math.min(...dated.map((y) => y.campaign.endsAt!)) : undefined }
}

/** Headline reward APRs of one reserve, as Merkl shows them (not pair-specific campaigns). */
export function headlineRewards(all: Campaign[] | undefined, r: Side) {
  const a = r.aToken.toLowerCase()
  const d = r.variableDebtToken.toLowerCase()
  const sum = (f: (c: Campaign) => boolean) => (all ?? []).filter(f).reduce((s, c) => s + c.apr, 0)
  return {
    supply: sum((c) => isHeadlineSupply(c, a)),
    borrow: sum((c) => isHeadlineBorrow(c, d)),
  }
}

const isHeadlineSupply = (c: Campaign, aToken: string) => (c.kind === 'supply' || c.kind === 'netLending') && c.token === aToken
const isHeadlineBorrow = (c: Campaign, debtToken: string) => (c.kind === 'borrow' || c.kind === 'netBorrowing') && c.token === debtToken

/** Merkl page of the biggest headline campaign on supplying / borrowing a reserve (the « + x % Merkl » of a rate). */
export function headlinePages(all: Campaign[] | undefined, r: Side) {
  const best = (f: (c: Campaign) => boolean) => (all ?? []).filter((c) => f(c) && c.merklUrl).sort((x, y) => y.apr - x.apr)[0]?.merklUrl
  return { supply: best((c) => isHeadlineSupply(c, r.aToken.toLowerCase())), borrow: best((c) => isHeadlineBorrow(c, r.variableDebtToken.toLowerCase())) }
}
