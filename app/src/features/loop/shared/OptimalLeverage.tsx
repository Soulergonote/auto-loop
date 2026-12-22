import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Address } from 'viem'
import type { Costs } from '../../../domain/economics'
import { despike, ratioPoints } from '../../../domain/riskSignals'
import {
  HISTORY_DAYS,
  optimalLeverage,
  riskWindows,
  type LeverageRisk,
  type OptimalInput,
  type OptimalResult,
  type RiskWindows,
} from '../../../domain/optimalLeverage'
import { dailyPricesQuery } from '../../../services/longPriceHistory'
import { LineChart } from '../../../ui/LineChart'
import { Fold, Metric, Skel } from '../../../ui/primitives'
import { NBSP, fmtDate, fmtDays, fmtDollars, fmtHf, fmtPct, fmtX } from '../../../ui/format'
import { hfTone, type Tone } from '../../../ui/tone'

/** the capital priced when none is typed (the best leverage barely depends on it) */
const DEFAULT_CAPITAL = 10_000

export type OptimalPair = {
  chainId: number
  collateral: { address: Address; symbol: string }
  debt: { address: Address; symbol: string }
  correlated: boolean
}

type Args = Omit<OptimalInput, 'windows' | 'capitalUsd'> & {
  pair: OptimalPair
  /** holding horizon, days (the panel's, or a PT's days to maturity) */
  horizon: number
  /** protocol rates of the collateral and the debt: the interest that moves the health factor */
  supplyApy: number
  borrowApy: number
  /** capital typed, $ */
  capitalUsd?: number
}

export type Optimal =
  { state: 'pending' } | { state: 'none'; reason: string } | { state: 'ok'; result: OptimalResult; windows: RiskWindows; capitalUsd: number; horizon: number }

/**
 * A15: the pair's daily prices over 3 years (DefiLlama), the windows of the horizon in them, then the expected gain at
 * every leverage of the slider.
 */
export function useOptimalLeverage({ pair, horizon, supplyApy, borrowApy, capitalUsd, ...rest }: Args): Optimal {
  const c = { chainId: pair.chainId, address: pair.collateral.address }
  const d = { chainId: pair.chainId, address: pair.debt.address }
  const prices = useQuery(dailyPricesQuery([c, d], HISTORY_DAYS))
  const ratio = useMemo(() => {
    const [a, b] = prices.data ?? []
    if (!a?.length || !b?.length) return undefined
    // DefiLlama's daily points of two tokens land within minutes of each other; a price off for a single day (a feed's
    // outlier) would liquidate every window around it: dropped by a median of 3 days
    const points = ratioPoints(a, b, 12 * 3600)
    const clean = despike(points.map((p) => p.v))
    return points.map((p, i) => ({ t: p.t * 1000, v: clean[i] }))
  }, [prices.data])
  const h = Math.max(1, Math.round(horizon))
  // the interest moves are small: rounded, the windows are not recomputed on each quote
  const s = Math.round(supplyApy * 1e4) / 1e4
  const bw = Math.round(borrowApy * 1e4) / 1e4
  const windows = useMemo(() => (ratio && Number.isFinite(s) && Number.isFinite(bw) ? riskWindows(ratio, h, s, bw) : undefined), [ratio, h, s, bw])
  if (prices.isPending) return { state: 'pending' }
  if (prices.isError) return { state: 'none', reason: 'DefiLlama injoignable' }
  const [a, b] = prices.data
  if (!a.length || !b.length)
    return { state: 'none', reason: `pas de prix historique pour ${!a.length ? pair.collateral.symbol : pair.debt.symbol} sur DefiLlama` }
  if (!windows) return { state: 'none', reason: `pas assez d’historique de prix pour un horizon de ${fmtDays(h)}` }
  const capital = capitalUsd && capitalUsd > 0 ? capitalUsd : DEFAULT_CAPITAL
  const result = optimalLeverage({ ...rest, windows, capitalUsd: capital })
  return result ? { state: 'ok', result, windows, capitalUsd: capital, horizon: h } : { state: 'none', reason: 'pas de levier possible sur cette paire' }
}

/**
 * One-off costs at another leverage: the swaps and the flash loan premium grow with the debt, the gas does not.
 * Undefined without today's costs or leverage.
 */
export function costsAt(costs: Costs | undefined, leverage: number | undefined): ((x: number) => number) | undefined {
  if (!costs || leverage === undefined || !(leverage > 1) || !Number.isFinite(leverage)) return undefined
  const gas = Number(costs.gas ?? 0n) / 1e8
  const scaled = Number(costs.total) / 1e8 - gas
  return (x) => gas + (scaled * (x - 1)) / (leverage - 1)
}

/** the leverage the slider marks, when there is one */
export const bestLeverage = (o: Optimal) => (o.state === 'ok' ? o.result.best.leverage : undefined)

const liqTone = (p: number): Tone => (p >= 0.05 ? 'bad' : p >= 0.01 ? 'warn' : 'good')
const fmtChance = (p: number) => (p === 0 ? `0${NBSP}%` : p < 0.001 ? `< 0.1${NBSP}%` : fmtPct(p, 1))
const fmtGain = (usd: number) => `${usd >= 0 ? '+' : '−'}${fmtDollars(Math.abs(usd))}`
const fmtDay = (t: number) => fmtDate(t / 1000)

/** about 6 leverages spread over the slider, plus today's and the best one, in order */
function tableRows(points: LeverageRisk[], best: LeverageRisk, current?: LeverageRisk): LeverageRisk[] {
  const n = points.length
  const picks = new Set([0, Math.round(n * 0.25), Math.round(n * 0.5), Math.round(n * 0.75), n - 1].map((i) => points[Math.min(n - 1, i)]))
  picks.add(best)
  if (current) picks.add(current)
  return [...picks].sort((x, y) => x.leverage - y.leverage)
}

/**
 * « Levier optimal » (A15): the leverage that maximises the gain expected over the horizon once the liquidation
 * penalty is weighted by its chance, read from the pair's past. Shown folded under the settings; the slider marks it.
 */
export function OptimalLeverageFold({
  optimal,
  pair,
  leverage,
  onApply,
  penaltyNote,
}: {
  optimal: Optimal
  pair: OptimalPair
  /** the slider's leverage */
  leverage: number
  onApply: (leverage: number) => void
  /** how the protocol takes its penalty, one sentence */
  penaltyNote: string
}) {
  if (optimal.state === 'pending')
    return (
      <Fold title="Levier optimal" value={<Skel w={10} />}>
        <Skel w={20} />
      </Fold>
    )
  if (optimal.state === 'none')
    return (
      <Fold title="Levier optimal" value="non calculé">
        <p className="small muted">Calcul impossible : {optimal.reason}.</p>
      </Fold>
    )
  const { result, windows: w, capitalUsd, horizon } = optimal
  const { best, points } = result
  const current = points.reduce((b, p) => (Math.abs(p.leverage - leverage) < Math.abs(b.leverage - leverage) ? p : b), points[0])
  const atBest = Math.abs(current.leverage - best.leverage) < 1e-9
  const years = (w.to - w.from) / (365 * 86_400_000)
  return (
    <Fold
      title="Levier optimal"
      value={`${fmtX(best.leverage, true)} · liquidation ${fmtChance(best.liquidation)} sur ${fmtDays(horizon)} · gain espéré ${fmtGain(best.expectedUsd)}`}
    >
      <div className="metrics">
        <Metric label="Levier optimal" value={fmtX(best.leverage, true)} sub={`HF ${fmtHf(best.healthFactor)}`} />
        <Metric
          label={`Liquidation sur ${fmtDays(horizon)}`}
          value={fmtChance(best.liquidation)}
          tone={liqTone(best.liquidation)}
          sub={`à ${fmtX(best.leverage, true)}`}
        />
        <Metric
          label="Gain espéré"
          value={fmtGain(best.expectedUsd)}
          tone={best.expectedUsd < 0 ? 'bad' : 'good'}
          sub={`perte attendue ${fmtDollars(best.expectedLossUsd)}`}
        />
      </div>
      <div className="actions">
        {!atBest && (
          <button type="button" className="btn small" onClick={() => onApply(best.leverage)}>
            Passer à {fmtX(best.leverage, true)}
          </button>
        )}
        <span className="muted small">
          {atBest
            ? 'Le curseur est sur le levier optimal.'
            : `Au levier choisi (${fmtX(current.leverage, true)}) : ${fmtGain(current.expectedUsd)} espérés, liquidation ${fmtChance(current.liquidation)}, soit ${fmtDollars(best.expectedUsd - current.expectedUsd)} de moins qu’à ${fmtX(best.leverage, true)}.`}
        </span>
      </div>
      <p className="small hf-curve-title">
        Gain espéré sur {fmtDays(horizon)} selon le levier, pour {fmtDollars(capitalUsd, true)}
      </p>
      <LineChart
        points={points.map((p) => ({ t: p.leverage, v: p.expectedUsd }))}
        format={(v) => `${v >= 0 ? '+' : '−'}${fmtDollars(Math.abs(v), true)}`}
        formatX={(x) => fmtX(x, true)}
        tone={(v) => (v < 0 ? 'bad' : undefined)}
        label={`Gain espéré sur ${fmtDays(horizon)} selon le levier, de ${fmtX(points[0].leverage, true)} à ${fmtX(points[points.length - 1].leverage, true)}`}
        mark={best.leverage}
      />
      <table className="reserves optimal">
        <thead>
          <tr>
            <th>Levier</th>
            <th>HF</th>
            <th>Liquidation</th>
            <th className="opt-pen">Pénalité</th>
            <th>Gain espéré</th>
          </tr>
        </thead>
        <tbody>
          {tableRows(points, best, current).map((p) => (
            <tr key={p.leverage} className={p === best ? 'best' : undefined}>
              <td>
                {fmtX(p.leverage, true)}
                {p === best && <span className="tag tag-gap">optimal</span>}
                {p === current && p !== best && <span className="tag tag-gap">choisi</span>}
              </td>
              <td className={hfTone(p.healthFactor, pair.correlated)}>{fmtHf(p.healthFactor)}</td>
              <td className={liqTone(p.liquidation)} title={`historique ${fmtChance(p.history)}, volatilité ${fmtChance(p.volatility)}`}>
                {fmtChance(p.liquidation)}
              </td>
              <td className="opt-pen">{fmtDollars(p.penaltyUsd)}</td>
              <td className={p.expectedUsd < 0 ? 'bad' : undefined}>{fmtGain(p.expectedUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        Liquidation : la plus haute de deux lectures du cours {pair.collateral.symbol} / {pair.debt.symbol} du {fmtDay(w.from)} au {fmtDay(w.to)} (
        {years >= 1 ? `${years.toFixed(1)} ans` : `${Math.round(years * 365)} j`}, prix quotidiens DefiLlama, un prix isolé d’un jour écarté) : la part des{' '}
        {w.lows.length} périodes de {fmtDays(horizon)} où la boucle ouverte à ce levier serait passée sous HF 1, et la même chance tirée de la volatilité du
        cours ({fmtPct(w.sigma * Math.sqrt(365), 1)} par an). Intérêts aux taux actuels. Gain espéré = rendement sur {fmtDays(horizon)}, coûts payés, moins la
        pénalité × sa chance. {penaltyNote} Non comptés : les écarts dans la journée, la perte de cours figée par la vente forcée, un oracle qui lit autrement
        que le marché.
      </p>
    </Fold>
  )
}
