/**
 * A13 « Sortie suivie »: the share of a position that can be closed today losing at most 0.5 % of value at oracle
 * prices, by the best route the app can execute. The full exit (collateral that repays the whole debt, exitCheck.ts)
 * is quoted first; when it loses too much, the size is halved, then cut in two again `EXIT_ROUNDS` times: the share
 * found is a lower bound, to 1/16.
 */
import { WARN_SWAP_LOSS } from './economics'
import type { Tone } from '../ui/tone'

/** the loss a closable share may cost at most (the app's swap warning) */
export const EXIT_MAX_LOSS = WARN_SWAP_LOSS
/** cuts after a failed full exit: 4 give a share to 1/16 with at most 5 quotes */
export const EXIT_ROUNDS = 4

/** One quote of the exit at a fraction of its full size. */
export type ExitProbe = {
  /** share of the full exit quoted, (0, 1] */
  fraction: number
  /** value lost at oracle prices, fraction; undefined when no route quoted */
  loss?: number
  /** who quoted it: « KyberSwap », « GSM GHO + KyberSwap » */
  route?: string
  /** why no route quoted */
  error?: string
}

export type ExitDepth = {
  /** largest fraction found closable within `EXIT_MAX_LOSS`, 0 when even the smallest one is not */
  share: number
  /** the full exit's quote: its loss and route are shown even when it fails the limit */
  full: ExitProbe
  /** the quote that set `share` (undefined at 0) */
  at?: ExitProbe
}

export const probeOk = (p: ExitProbe, maxLoss = EXIT_MAX_LOSS) => p.loss !== undefined && p.loss <= maxLoss

/**
 * The largest closable fraction, by bisection: the full exit, then the middle of what is still unknown. Assumes the
 * loss grows with the size (it does on any pool: price impact), so one failure rules out everything above it.
 */
export async function closableShare(probe: (fraction: number) => Promise<ExitProbe>, rounds = EXIT_ROUNDS, maxLoss = EXIT_MAX_LOSS): Promise<ExitDepth> {
  const full = await probe(1)
  if (probeOk(full, maxLoss)) return { share: 1, full, at: full }
  let lo = 0
  let hi = 1
  let at: ExitProbe | undefined
  for (let i = 0; i < rounds; i++) {
    const mid = (lo + hi) / 2
    const p = await probe(mid)
    if (probeOk(p, maxLoss)) {
      lo = mid
      at = p
    } else hi = mid
  }
  return { share: lo, full, at }
}

/** Green when all of it can go, amber from half, red under (no alert: only a colour). */
export const exitTone = (share: number): Tone => (share >= 1 ? 'good' : share >= 0.5 ? 'warn' : 'bad')

/** A quote error that says nothing about the pair (API down, rate limit): the day's reading is dropped, not stored as 0 %. */
export function transientError(message: string): boolean {
  const parts = message
    .split(' ; ')
    .map((s) => s.trim())
    .filter(Boolean)
  return parts.length > 0 && parts.every((s) => /injoignable|HTTP (429|5\d\d)|aborted|timeout|délai/i.test(s))
}
