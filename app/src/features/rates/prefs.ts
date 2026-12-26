/** The Taux page's filters, kept in this browser (A19); anything unreadable falls back to the defaults. */
import { DEFAULT_FILTERS, MIN_SIZES, type RateFilters } from '../../domain/dollarRates'
import { readJson, writeJson } from '../scanner/prefs'

const KEY = 'auto-loop.rates'

export function loadRateFilters(): RateFilters {
  const raw = readJson(KEY)
  if (!raw || typeof raw !== 'object') return DEFAULT_FILTERS
  const { asset, chainId, minUsd } = raw as Record<string, unknown>
  return {
    asset: typeof asset === 'string' && asset.length > 0 && asset.length <= 20 ? asset : DEFAULT_FILTERS.asset,
    chainId: chainId === 'all' || (typeof chainId === 'number' && Number.isInteger(chainId) && chainId > 0) ? chainId : DEFAULT_FILTERS.chainId,
    minUsd: MIN_SIZES.includes(minUsd as (typeof MIN_SIZES)[number]) ? (minUsd as number) : DEFAULT_FILTERS.minUsd,
  }
}

export const saveRateFilters = (f: RateFilters) => writeJson(KEY, f)
