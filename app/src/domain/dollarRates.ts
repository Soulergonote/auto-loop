/**
 * The dollar's rates in one place (A19, Taux page): every rate in USD stablecoins the app reads, as rows of one shape,
 * and what the page draws from them (filters, landmarks, the network × stable grid, the curve by maturity). Pure:
 * the rows are built from each protocol's data in features/rates/rows.ts.
 */

/** variable: a lending market's floating rates; savings: a rate set by its issuer (SSR, ASR…); fixed: until a maturity */
export type RateKind = 'variable' | 'savings' | 'fixed'

export type DollarRate = {
  key: string
  /** the dollar the rate is paid in: USDC, GHO… (for a PT, what it is redeemed for) */
  asset: string
  chainId: number
  network: string
  /** who sets or pays it: Aave, Spark, Aave v4, Morpho, Sky, Pendle, Midnight */
  protocol: string
  /** what tells this line apart: market, spoke, number of markets, PT, collaterals of the offer */
  detail?: string
  kind: RateKind
  /** unix seconds; fixed rates only */
  maturity?: number
  /** APY a lender (or saver) earns, a borrower pays; undefined where the side does not exist */
  lend?: number
  borrow?: number
  /** USD: total supplied of the market, the pool, or the offer; undefined when unknown (savings rates) */
  sizeUsd?: number
  href?: string
}

/**
 * The value that half the weight sits at or below: a rate « typical of the money », which one tiny market at 100 %
 * utilization (a borrow rate of thousands of %) cannot drag. Undefined without weight.
 */
export function weightedMedian(items: { value: number; weight: number }[]): number | undefined {
  const xs = items.filter((x) => x.weight > 0 && Number.isFinite(x.value)).sort((a, b) => a.value - b.value)
  const total = xs.reduce((s, x) => s + x.weight, 0)
  if (total <= 0) return undefined
  let acc = 0
  for (const x of xs) {
    acc += x.weight
    if (acc >= total / 2) return x.value
  }
  return xs[xs.length - 1].value
}

export type RateFilters = {
  /** a stable's symbol, or every one */
  asset: string | 'all'
  chainId: number | 'all'
  /** rows smaller than this are left out; rows of unknown size are kept */
  minUsd: number
}

export const MIN_SIZES = [0, 100_000, 1_000_000] as const
export const DEFAULT_FILTERS: RateFilters = { asset: 'all', chainId: 'all', minUsd: 100_000 }

export function filterRates(rows: DollarRate[], f: RateFilters): DollarRate[] {
  return rows.filter(
    (r) => (f.asset === 'all' || r.asset === f.asset) && (f.chainId === 'all' || r.chainId === f.chainId) && (r.sizeUsd === undefined || r.sizeUsd >= f.minUsd),
  )
}

/** The stables of the rows, the most quoted first (then A to Z). */
export function assetsByCount(rows: DollarRate[]): string[] {
  const n = new Map<string, number>()
  for (const r of rows) n.set(r.asset, (n.get(r.asset) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([a]) => a)
}

/** The networks of the rows, A to Z. */
export function networksOf(rows: DollarRate[]): { chainId: number; network: string }[] {
  const n = new Map<number, string>()
  for (const r of rows) n.set(r.chainId, r.network)
  return [...n].map(([chainId, network]) => ({ chainId, network })).sort((a, b) => a.network.localeCompare(b.network))
}

const best = (rows: DollarRate[], side: 'lend' | 'borrow', pick: (a: number, b: number) => boolean) =>
  rows.reduce<DollarRate | undefined>((acc, r) => (r[side] !== undefined && (!acc || pick(r[side]!, acc[side]!)) ? r : acc), undefined)

/** The four rates the page leads with; each undefined when no row has that side. */
export function landmarks(rows: DollarRate[]) {
  const floating = rows.filter((r) => r.kind !== 'fixed')
  const fixed = rows.filter((r) => r.kind === 'fixed')
  return {
    /** variable deposits and savings rates: what idle dollars earn today */
    lend: best(floating, 'lend', (a, b) => a > b),
    borrow: best(floating, 'borrow', (a, b) => a < b),
    fixedLend: best(fixed, 'lend', (a, b) => a > b),
    fixedBorrow: best(fixed, 'borrow', (a, b) => a < b),
  }
}

/** One cell of the grid: the best floating deposit and the cheapest floating borrow of a stable on a network. */
export type GridCell = { lend?: DollarRate; borrow?: DollarRate }

/**
 * Networks × stables, floating rates only (variable and savings), so that the gaps between networks and between
 * stables read across a row and down a column. `best` marks, per stable, the network with the best deposit and the one
 * with the cheapest borrow.
 */
export function rateGrid(rows: DollarRate[], assets: string[]) {
  const floating = rows.filter((r) => r.kind !== 'fixed' && assets.includes(r.asset))
  const networks = networksOf(floating)
  const cells = networks.map((n) =>
    assets.map((a): GridCell => {
      const here = floating.filter((r) => r.chainId === n.chainId && r.asset === a)
      return { lend: best(here, 'lend', (x, y) => x > y), borrow: best(here, 'borrow', (x, y) => x < y) }
    }),
  )
  const top = assets.map((_, j) => ({
    lend: best(
      cells.flatMap((row) => (row[j].lend ? [row[j].lend!] : [])),
      'lend',
      (x, y) => x > y,
    ),
    borrow: best(
      cells.flatMap((row) => (row[j].borrow ? [row[j].borrow!] : [])),
      'borrow',
      (x, y) => x < y,
    ),
  }))
  return { networks, assets, cells, top }
}

/** A point of the curve: days to maturity (0 for floating rates) and an APY, on the lending or the borrowing side. */
export type CurvePoint = { days: number; apy: number; side: 'lend' | 'borrow'; row: DollarRate }

export function curvePoints(rows: DollarRate[], nowSec = Date.now() / 1000): CurvePoint[] {
  return rows.flatMap((r) => {
    const days = r.kind === 'fixed' && r.maturity !== undefined ? Math.max((r.maturity - nowSec) / 86_400, 0) : 0
    return (['lend', 'borrow'] as const).flatMap((side) => (r[side] !== undefined ? [{ days, apy: r[side]!, side, row: r }] : []))
  })
}

export type RateSortKey = 'asset' | 'source' | 'maturity' | 'lend' | 'borrow' | 'size'

/**
 * Rows sorted by a column; rows without a value in it go last whatever the direction. Numbers sort high first on the
 * first click (desc), the cheapest borrow is the first click's top too (asc), names A to Z.
 */
export function sortRates(rows: DollarRate[], key: RateSortKey, desc: boolean): DollarRate[] {
  const value = (r: DollarRate): number | string | undefined => {
    switch (key) {
      case 'asset':
        return r.asset
      case 'source':
        return `${r.protocol} ${r.network} ${r.detail ?? ''}`
      case 'maturity':
        return r.kind === 'fixed' ? r.maturity : 0
      case 'lend':
        return r.lend
      case 'borrow':
        return r.borrow
      case 'size':
        return r.sizeUsd
    }
  }
  const dir = desc ? -1 : 1
  return [...rows].sort((a, b) => {
    const x = value(a)
    const y = value(b)
    if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1
    if (typeof x === 'string' || typeof y === 'string') return String(x).localeCompare(String(y)) * dir
    return (x - y) * dir
  })
}

/** The first click's direction of a column: high first for deposits and sizes, low first for borrows, maturities and names. */
export const firstDesc = (key: RateSortKey) => key === 'lend' || key === 'size'
