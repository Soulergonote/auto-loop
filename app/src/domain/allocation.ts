/**
 * A18: how to split an amount of USD between placements (loops, savings tokens, PTs, plain lending) to earn the most
 * over a horizon. The amount is cut into equal slices; each slice goes where it adds the most net gain (yield over the
 * horizon minus one-off costs), so a placement whose rate falls as it grows (rates after the trade) shares the amount
 * with the next best by itself. A placement stops at its capacity, an issuer at its cap, a room several placements
 * share (the cash of a reserve two loops borrow from) once full; the liquid share is placed
 * first, only where it can be withdrawn at once. Lines too small to be worth an order are dropped and the split made
 * again without them, except those that hold part of the liquid share. Pure, tested.
 */

export type PlacementKind = 'loop' | 'pt' | 'savings' | 'lending'

export type Candidate = {
  key: string
  kind: PlacementKind
  /** issuer the placement exposes to (stableFamily) */
  family: string
  /** yield on the capital placed in it, at that capital in USD (rates after the trade, rewards over the horizon) */
  apyAt: (usd: number) => number
  /** most capital it takes, USD (Infinity when unknown) */
  capacityUsd: number
  /** one-off costs over the horizon (entry and exit swaps), as a share of the capital placed */
  costShare: number
  /** capital that can be withdrawn at once, USD (0: none) */
  liquidUsd: number
  /**
   * room it shares with other candidates (a reserve's cash several loops borrow from, a supply cap): each dollar
   * placed uses `perUsd` of the room `key`, which holds `roomUsd` in all
   */
  shares?: SharedRoom[]
}

export type SharedRoom = { key: string; perUsd: number; roomUsd: number }

export type AllocationOptions = {
  amountUsd: number
  /** share of the amount placed only where it can be withdrawn at once, 0 to 1 */
  liquidShare: number
  /** most share of the amount on one issuer, 0 to 1 */
  familyCap: number
  horizonDays: number
  /** slices the amount is cut into */
  steps?: number
  /** smallest line kept, USD; default the larger of 500 $ and 2 % of the amount */
  minLineUsd?: number
  /** most lines in a plan */
  maxLines?: number
}

export type AllocationLine<C extends Candidate = Candidate> = {
  candidate: C
  usd: number
  /** part of it placed as the liquid share */
  liquidUsd: number
  /** yield at this amount */
  apy: number
  gainYearUsd: number
  costUsd: number
}

/** why some capital stays unplaced: nothing withdrawable for the liquid share, every line full or capped, or nothing left that earns */
export type Unplaced = { usd: number; reason: 'noLiquid' | 'full' | 'unprofitable' }

export type Allocation<C extends Candidate = Candidate> = {
  lines: AllocationLine<C>[]
  unplaced: Unplaced[]
  placedUsd: number
  /** yield of the whole amount, unplaced capital counted at 0 */
  apy: number
  gainYearUsd: number
  costUsd: number
  /** days of the plan's yield that pay its costs; undefined without costs or yield */
  paybackDays?: number
  exposure: { family: string; usd: number; share: number }[]
}

export const DEFAULT_STEPS = 200
export const DEFAULT_MAX_LINES = 8
/** the larger of 500 $ and 2 % of the amount, never more than the amount itself */
export const minLineFor = (amountUsd: number) => Math.min(amountUsd, Math.max(500, amountUsd * 0.02))

/** Linear between the measured points (sorted or not), flat past the ends: the APY of a loop between the amounts it was scanned at. */
export function interpolate(points: { usd: number; apy: number }[]): (usd: number) => number {
  const p = [...points].filter((x) => Number.isFinite(x.apy)).sort((a, b) => a.usd - b.usd)
  return (usd) => {
    if (p.length === 0) return 0
    if (usd <= p[0].usd) return p[0].apy
    for (let i = 1; i < p.length; i++) {
      if (usd <= p[i].usd) {
        const a = p[i - 1]
        const b = p[i]
        return b.usd === a.usd ? b.apy : a.apy + ((b.apy - a.apy) * (usd - a.usd)) / (b.usd - a.usd)
      }
    }
    return p[p.length - 1].apy
  }
}

/** net gain over the horizon of `usd` placed in `c` */
const gainOver = (c: Candidate, usd: number, years: number) => (usd > 0 ? usd * c.apyAt(usd) * years - usd * c.costShare : 0)

type Pass = { placed: Map<string, { usd: number; liquidUsd: number }>; unplaced: Unplaced[] }

/** One split of the amount between `candidates`, slice by slice. */
function split(candidates: Candidate[], o: Required<Omit<AllocationOptions, 'minLineUsd' | 'maxLines'>>): Pass {
  const years = o.horizonDays / 365
  const slice = o.amountUsd / o.steps
  const placed = new Map<string, { usd: number; liquidUsd: number }>()
  const byFamily = new Map<string, number>()
  const byRoom = new Map<string, number>()
  const familyRoom = o.familyCap * o.amountUsd
  const unplaced: Unplaced[] = []
  const at = (c: Candidate) => placed.get(c.key) ?? { usd: 0, liquidUsd: 0 }
  // a slice can go to `c` if `c` and its issuer have room (a little slack against rounding)
  const room = (c: Candidate, liquid: boolean) => {
    const x = at(c).usd
    const eps = slice * 1e-9
    if (x + slice > c.capacityUsd + eps) return false
    if ((byFamily.get(c.family) ?? 0) + slice > familyRoom + eps) return false
    if (c.shares?.some((r) => (byRoom.get(r.key) ?? 0) + slice * r.perUsd > r.roomUsd + eps)) return false
    return !liquid || x + slice <= c.liquidUsd + eps
  }
  const run = (slices: number, liquid: boolean) => {
    for (let i = 0; i < slices; i++) {
      let best: Candidate | undefined
      let bestGain = 0
      let open = false
      for (const c of candidates) {
        if (liquid && c.liquidUsd <= 0) continue
        if (!room(c, liquid)) continue
        open = true
        const x = at(c).usd
        const gain = gainOver(c, x + slice, years) - gainOver(c, x, years)
        if (gain > bestGain) {
          best = c
          bestGain = gain
        }
      }
      if (!best) {
        const usd = (slices - i) * slice
        unplaced.push({ usd, reason: liquid ? 'noLiquid' : open || candidates.length === 0 ? 'unprofitable' : 'full' })
        return
      }
      const was = at(best)
      placed.set(best.key, { usd: was.usd + slice, liquidUsd: was.liquidUsd + (liquid ? slice : 0) })
      byFamily.set(best.family, (byFamily.get(best.family) ?? 0) + slice)
      for (const r of best.shares ?? []) byRoom.set(r.key, (byRoom.get(r.key) ?? 0) + slice * r.perUsd)
    }
  }
  const liquidSlices = Math.round(o.steps * Math.min(1, Math.max(0, o.liquidShare)))
  run(liquidSlices, true)
  run(o.steps - liquidSlices, false)
  return { placed, unplaced }
}

/** The best split of `opts.amountUsd` between `candidates`; lines under the minimum, then past the most lines, are dropped and the split made again. */
export function allocate<C extends Candidate>(candidates: C[], opts: AllocationOptions): Allocation<C> {
  const o = { steps: DEFAULT_STEPS, ...opts }
  const minLine = opts.minLineUsd ?? minLineFor(opts.amountUsd)
  const maxLines = opts.maxLines ?? DEFAULT_MAX_LINES
  const dropped = new Set<string>()
  let pass: Pass = { placed: new Map(), unplaced: [] }
  // each round drops at least one line or stops: bounded by the number of candidates
  for (let round = 0; round <= candidates.length; round++) {
    pass = split(
      candidates.filter((c) => !dropped.has(c.key)),
      o,
    )
    const lines = [...pass.placed].sort((a, b) => b[1].usd - a[1].usd)
    // a line holding part of the liquid share stays: nothing else may take it
    const tooSmall = lines.filter(([, p]) => p.usd < minLine - 1e-6 && p.liquidUsd === 0)
    const tooMany = lines
      .filter(([, p]) => p.usd >= minLine - 1e-6 || p.liquidUsd > 0)
      .slice(maxLines)
      .filter(([, p]) => p.liquidUsd === 0)
    // the smallest lines first, a few at a time, so that the freed capital finds the next best place
    const out = tooSmall.length > 0 ? tooSmall.slice(-Math.max(1, Math.ceil(tooSmall.length / 2))) : tooMany.slice(-1)
    if (out.length === 0) break
    out.forEach(([key]) => dropped.add(key))
  }
  const lines: AllocationLine<C>[] = candidates
    .filter((c) => pass.placed.has(c.key))
    .map((c) => {
      const p = pass.placed.get(c.key)!
      const apy = c.apyAt(p.usd)
      return { candidate: c, usd: p.usd, liquidUsd: p.liquidUsd, apy, gainYearUsd: p.usd * apy, costUsd: p.usd * c.costShare }
    })
    .sort((a, b) => b.usd - a.usd || a.candidate.key.localeCompare(b.candidate.key))
  const placedUsd = lines.reduce((s, l) => s + l.usd, 0)
  const gainYearUsd = lines.reduce((s, l) => s + l.gainYearUsd, 0)
  const costUsd = lines.reduce((s, l) => s + l.costUsd, 0)
  const families = new Map<string, number>()
  for (const l of lines) families.set(l.candidate.family, (families.get(l.candidate.family) ?? 0) + l.usd)
  // what the dropped lines held is unplaced again only if no other line took it: the last pass says it
  const unplaced = mergeUnplaced(pass.unplaced)
  return {
    lines,
    unplaced,
    placedUsd,
    apy: opts.amountUsd > 0 ? gainYearUsd / opts.amountUsd : 0,
    gainYearUsd,
    costUsd,
    paybackDays: costUsd > 0 && gainYearUsd > 0 ? (costUsd / gainYearUsd) * 365 : undefined,
    exposure: [...families]
      .map(([family, usd]) => ({ family, usd, share: opts.amountUsd > 0 ? usd / opts.amountUsd : 0 }))
      .sort((a, b) => b.usd - a.usd || a.family.localeCompare(b.family)),
  }
}

/** one entry per reason */
function mergeUnplaced(list: Unplaced[]): Unplaced[] {
  const by = new Map<Unplaced['reason'], number>()
  for (const u of list) by.set(u.reason, (by.get(u.reason) ?? 0) + u.usd)
  return [...by].map(([reason, usd]) => ({ reason, usd }))
}
