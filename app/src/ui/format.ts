/**
 * Every number shown in the app goes through here, so that the formats of the UI charter hold everywhere:
 * decimal point (charte v3: « 6 138.90 $ »), narrow no-break space between thousands, no-break space before units, true minus sign.
 */
import { formatUnits } from 'viem'

/** no-break space, before "$", "%", "j" */
export const NBSP = ' '
const MINUS = '−'

const nf = (max: number, min = 0) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: max, minimumFractionDigits: min })
/** fr-FR already groups thousands with a narrow no-break space; the decimal comma becomes a point and the minus sign a true one */
const minus = (s: string) => s.replace(',', '.').replace(/^-/, MINUS)
const num = (x: number, max: number, min = 0) => minus(nf(max, min).format(x))

/** Token amount: 2 fixed decimals from 1 000 ("2 118.90"), 4 at most from 1, 4 significant digits below. `max` caps the decimals (8 to fill an input). */
export function fmtAmount(amount: bigint, decimals: number, max?: number): string {
  const n = Number(formatUnits(amount, decimals))
  if (max !== undefined) return num(n, max)
  if (Math.abs(n) >= 1000) return num(n, 2, 2)
  if (n === 0 || Math.abs(n) >= 1) return num(n, 4)
  return minus(new Intl.NumberFormat('fr-FR', { maximumSignificantDigits: 4 }).format(n))
}

/** Dollars with 2 decimals (`compact`: k / M from 10 000 $, for tables). */
export function fmtDollars(usd: number, compact = false): string {
  if (!Number.isFinite(usd)) return '—'
  if (compact && Math.abs(usd) >= 10_000) {
    const [v, unit] = Math.abs(usd) >= 1e6 ? [usd / 1e6, 'M'] : [usd / 1e3, 'k']
    return `${num(v, 1)}${NBSP}${unit}${NBSP}$`
  }
  // compact columns: whole dollars from 100 $, so a capacity of 1 911 $ does not read like 1,9 M
  if (compact && Math.abs(usd) >= 100) return `${num(Math.round(usd), 0)}${NBSP}$`
  return `${num(usd, 2, 2)}${NBSP}$`
}

/** Oracle base units (8 decimals, USD on Aave v3). */
export const fmtUsd = (base: bigint, compact = false) => fmtDollars(Number(base) / 1e8, compact)

/** Oracle price: 4 decimals under 10 $, so that a stablecoin's depeg shows. */
export function fmtPrice(base: bigint): string {
  const n = Number(base) / 1e8
  return n < 10 ? `${num(n, 4, 2)}${NBSP}$` : fmtDollars(n)
}

/** Fraction as a percentage, with a fixed number of decimals: 2 (0 for LTV and liquidation thresholds). */
export const fmtPct = (x: number, digits = 2) => (Number.isFinite(x) ? `${num(x * 100, digits, digits)}${NBSP}%` : '∞')

/** Health factor: 2 fixed decimals, ∞ without debt. */
export const fmtHf = (x: number) => (Number.isFinite(x) ? num(x, 2, 2) : '∞')

/** Leverage: "2x", "6.47x"; `fixed` keeps 2 decimals ("2.00x") so that a table column lines up. */
export const fmtX = (x: number, fixed = false) => (Number.isFinite(x) ? `${num(x, 2, fixed ? 2 : 0)}x` : '∞')

/** Plain number (Merkl reward amounts…): 4 decimals, none from 100. */
export const fmtNum = (x: number) => num(x, Math.abs(x) >= 100 ? 0 : 4)

/** Unix seconds: "11 nov.", with the year when it is not the current one. */
export function fmtDate(seconds: number, now = new Date()): string {
  const d = new Date(seconds * 1000)
  return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) }).format(d)
}

/** D4: how old a reading is (ms): « à l’instant », « il y a 12 min », « il y a 2 h », « il y a 3 j ». */
export function fmtAgo(ms: number, now = Date.now()): string {
  const min = Math.floor((now - ms) / 60_000)
  if (min < 1) return 'à l’instant'
  if (min < 60) return `il y a ${min}${NBSP}min`
  if (min < 24 * 60) return `il y a ${Math.floor(min / 60)}${NBSP}h`
  return `il y a ${Math.floor(min / 1440)}${NBSP}j`
}

/** A5: a bonus that stops at a known date, and the APY after it: « jusqu’au 20 nov., puis 4,10 % ». */
export const fmtBonusEnd = (endsAt: number, apyAfter: number) => `jusqu’au ${fmtDate(endsAt)}, puis ${fmtPct(apyAfter)}`

/** Holding time: days under 6 months, months above. */
export const fmtDays = (days: number) =>
  days < 180 ? `${days}${NBSP}j` : days < 365 ? `${Math.round(days / 30)}${NBSP}mois` : days === 365 ? '1 an' : `${num(days / 365, 1)} ans`

/** "0x6A00…1068": 0x, the next 4 characters, the last 4. */
export const fmtAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/** Time to a PT's maturity: "J−32", "J−0" on the day, "échu" after. */
export function fmtMaturity(expirySec: number, nowSec = Date.now() / 1000): string {
  const days = (expirySec - nowSec) / 86_400
  return days > 0 ? `J${MINUS}${Math.floor(days)}` : 'échu'
}

/** A PT's symbol without its maturity, for tight tiles: "PT-reUSDe-10DEC2026" → "PT-reUSDe". */
export const ptShortSymbol = (symbol: string) => symbol.replace(/-\d{1,2}[A-Z]{3}\d{4}$/, '')

/** A setting given in basis points (slippage choices): "0.01 %", "0.5 %", "1 %", no padding zeros. */
export const fmtBps = (bps: number | string | bigint) => `${num(Number(bps) / 100, 2)}${NBSP}%`

/** A market parameter (Morpho LLTV): "86 %", "91.5 %", no padding zero. */
export const fmtLltv = (x: number) => `${num(x * 100, 1)}${NBSP}%`
