/**
 * M18: what the « Prêter » side of the Scanner remembers in this browser (its filters, and which side was open). Every
 * read is checked and falls back to the default (private window, old or hand-edited value).
 */
export const LEND_PROTOCOLS = ['all', 'aave', 'morpho'] as const
/** minimum size of a reserve, market or vault (total lent), as stored; the dollars in LEND_SIZE_USD */
export const LEND_SIZES = ['0', '100k', '1m', '10m'] as const
export const LEND_SIZE_USD: Record<(typeof LEND_SIZES)[number], number> = { '0': 0, '100k': 100_000, '1m': 1_000_000, '10m': 10_000_000 }

export type LendPrefs = {
  protocol: (typeof LEND_PROTOCOLS)[number]
  scope: number | 'all'
  size: (typeof LEND_SIZES)[number]
  noBonus: boolean
}

export const DEFAULT_LEND: LendPrefs = { protocol: 'all', scope: 'all', size: '1m', noBonus: false }

const LEND_KEY = 'auto-loop.lend'
const SIDE_KEY = 'auto-loop.scanner-side'

const pick = <T extends string>(list: readonly T[], v: unknown): T | undefined => list.find((x) => x === v)

export function cleanLend(raw: unknown): LendPrefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    protocol: pick(LEND_PROTOCOLS, r.protocol) ?? DEFAULT_LEND.protocol,
    scope: typeof r.scope === 'number' && Number.isInteger(r.scope) && r.scope > 0 ? r.scope : 'all',
    size: pick(LEND_SIZES, r.size) ?? DEFAULT_LEND.size,
    noBonus: r.noBonus === true,
  }
}

function read(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // not remembered, nothing else changes
  }
}

export const loadLend = (): LendPrefs => cleanLend(read(LEND_KEY))
export const saveLend = (p: LendPrefs) => write(LEND_KEY, p)

export type ScannerSide = 'loop' | 'lend'
/** the side to open: #scanner/preter in the address, else the one left open in this browser */
export function loadSide(hash = typeof window === 'undefined' ? '' : window.location.hash): ScannerSide {
  if (/^#\/?scanner\/preter\b/.test(hash)) return 'lend'
  if (/^#\/?scanner\b/.test(hash) && hash.length > '#scanner'.length) return 'loop'
  return read(SIDE_KEY) === 'lend' ? 'lend' : 'loop'
}
export const saveSide = (s: ScannerSide) => write(SIDE_KEY, s)
