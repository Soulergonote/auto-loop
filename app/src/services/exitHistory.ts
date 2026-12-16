/**
 * A13: the readings of « Sortie suivie », one per position and per day (UTC). Two sources, merged by day: the
 * browser keeps what it measured when Positions was open; the Pages workflow measures every day the positions of
 * the addresses in the repository variable EXIT_WALLETS and publishes `exits.json` with the site. A reading names a
 * position by its key (protocol, network, market, tokens): no address, no amount.
 */
import type { ExitDepth } from '../domain/exitDepth'

/** what the curve shows: 90 days */
export const EXIT_HISTORY_DAYS = 90

export type ExitRow = {
  key: string
  share: number
  /** loss of the full exit, fraction */
  loss?: number
  /** route of the reading that set the share (the full exit's when nothing fits) */
  route?: string
  /** why the full exit has no route */
  error?: string
}

export type ExitPoint = Omit<ExitRow, 'key'> & {
  /** YYYY-MM-DD, UTC */
  day: string
  /** when it was measured, ms */
  at: number
  source: 'browser' | 'daily'
}

/** One day of the daily reading (`exits/YYYY-MM-DD.json` on the `data` branch). */
export type ExitDay = { version: 1; day: string; at: number; rows: ExitRow[] }
/** `exits.json`, published with the site: the last `EXIT_HISTORY_DAYS` days. */
export type ExitsFile = { version: 1; days: ExitDay[] }

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

const round = (x: number | undefined, digits = 6) => (x === undefined || !Number.isFinite(x) ? undefined : Math.round(x * 10 ** digits) / 10 ** digits)
const cut = (s: string | undefined, n = 160) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** A measurement as stored: the share, the full exit's loss, the route that set the share, why nothing fits. */
export function exitRow(key: string, d: ExitDepth): ExitRow {
  return {
    key,
    share: d.share,
    loss: round(d.full.loss),
    route: (d.at ?? d.full).route,
    error: d.share === 0 ? cut(d.full.error) : undefined,
  }
}

/** The days of `exits.json`, newest last, from day files in any order; the oldest beyond `EXIT_HISTORY_DAYS` dropped. */
export function exitsFile(days: ExitDay[]): ExitsFile {
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day))
  return { version: 1, days: sorted.slice(-EXIT_HISTORY_DAYS) }
}

/** A position's points in `exits.json`. */
export function dailyPoints(file: ExitsFile | undefined, key: string): ExitPoint[] {
  if (!file || file.version !== 1) return []
  return file.days.flatMap((d) => {
    const r = d.rows.find((x) => x.key === key)
    return r ? [{ day: d.day, at: d.at, share: r.share, loss: r.loss, route: r.route, error: r.error, source: 'daily' as const }] : []
  })
}

/** Both sources by day, the latest reading of a day winning; oldest first, the last `EXIT_HISTORY_DAYS` days. */
export function mergeExitPoints(...series: ExitPoint[][]): ExitPoint[] {
  const by = new Map<string, ExitPoint>()
  for (const p of series.flat()) {
    const was = by.get(p.day)
    if (!was || p.at > was.at) by.set(p.day, p)
  }
  return [...by.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-EXIT_HISTORY_DAYS)
}

/** What the browser stores (localStorage), per key: one point per day. */
export type BrowserExits = Record<string, ExitPoint[]>

/** The store with a new reading: it replaces the day's, the oldest days beyond `EXIT_HISTORY_DAYS` go. */
export function withReading(store: BrowserExits, row: ExitRow, at: number): BrowserExits {
  const { key, ...rest } = row
  const point: ExitPoint = { ...rest, day: dayOf(at), at, source: 'browser' }
  return { ...store, [key]: mergeExitPoints(store[key] ?? [], [point]) }
}
