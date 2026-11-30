import { breakEvenBorrowApy, daysToLiquidationByInterest, hfAfterDays, hfAfterDrop } from '../../../domain/economics'
import { fmtHf, fmtPct } from '../../../ui/format'
import { apyTone, hfTone } from '../../../ui/tone'
import { WINDOWS, type Window } from '../../../protocols/aave/rateHistory'
import { Fold } from '../../../ui/primitives'
import { LineChart } from '../../../ui/LineChart'
import { hfAtPriceMove } from '../../../domain/positionBar'
import type { RiskSignal } from '../../../domain/riskSignals'
import { RiskSignalList } from './RiskSignals'
import { StressTest } from './StressTest'

const DROPS = [0.01, 0.02, 0.05, 0.1]

type Props = {
  collateral: string
  debt: string
  healthFactor: number
  leverage: number
  /** collateral yield: Aave rate plus the token's intrinsic yield */
  supplyApy: number
  /** Aave borrow rate of the debt asset */
  borrowApy: number
  /** intrinsic yield of a yield-bearing debt asset, which the debt also accrues */
  debtNativeApy?: number
  rewardsApy: number
  correlated: boolean
  /** net APY today, and priced on the 7- and 30-day average Aave rates when they could be read */
  apy?: number
  averageApy?: Partial<Record<Window, number>>
  /** a Pendle PT: days to maturity and the health factor then (Aave's PT price at par, debt grown) */
  maturity?: { days: number; healthFactor: number }
  /** facts on the pair (domain/riskSignals.ts), shown first */
  signals?: RiskSignal[]
  /** A2: the capital of the loop (USD) and the highest borrow APY of the debt's curve, for the stress test */
  capitalUsd?: number
  maxBorrowApy?: number
}

/** Price moves of the collateral against the debt on the curve: −20 % to +10 %, by 1 %. */
const PRICE_MOVES = Array.from({ length: 31 }, (_, i) => (i - 20) / 100)
const fmtMove = (m: number) => (Math.abs(m) < 1e-9 ? 'prix du jour' : `${m > 0 ? '+' : '−'}${Math.round(Math.abs(m) * 100)} %`)

/** What would hurt the loop: a price move, a rate rise, or simply time while interest accrues. */
export function RiskPanel({
  collateral,
  debt,
  healthFactor,
  leverage,
  supplyApy,
  borrowApy,
  debtNativeApy = 0,
  rewardsApy,
  correlated,
  apy,
  averageApy = {},
  maturity,
  signals = [],
  capitalUsd,
  maxBorrowApy,
}: Props) {
  const hfClass = (hf: number) => hfTone(hf, correlated)
  if (!Number.isFinite(healthFactor)) return null
  // the thresholds are on the Aave borrow rate: the debt's own yield is already a cost on top of it
  const zeroWith = breakEvenBorrowApy(leverage, supplyApy, rewardsApy) - debtNativeApy
  const zeroWithout = breakEvenBorrowApy(leverage, supplyApy) - debtNativeApy
  const debtGrowth = borrowApy + debtNativeApy
  const liqDays = daysToLiquidationByInterest(healthFactor, supplyApy, debtGrowth)
  // the summary names the worst signal that is not green
  const worst = signals.find((s) => s.tone === 'bad') ?? signals.find((s) => s.tone === 'warn')
  return (
    <Fold
      title="Risques"
      value={`${worst ? `${worst.label.toLowerCase()} ${worst.value} · ` : ''}${collateral} −5 % : ${hfAfterDrop(healthFactor, 0.05) < 1 ? 'liquidé' : `HF ${fmtHf(hfAfterDrop(healthFactor, 0.05))}`} · APY nul si emprunt à ${fmtPct(zeroWith)}`}
    >
      <RiskSignalList signals={signals} />
      {/* scenario chips: ink text, amber when the drop leads to the amber zone, red fill when it ends liquidated */}
      <div className="scen">
        <span className="scen-label">
          HF si {collateral} baisse (aujourd’hui {fmtHf(healthFactor)})
        </span>
        {DROPS.map((d) => {
          const hf = hfAfterDrop(healthFactor, d)
          return (
            <span key={d} className={`scen-chip ${hf < 1 ? 'bad' : (hfClass(hf) ?? '')}`}>
              −{fmtPct(d, 0)} : {hf < 1 ? 'liquidé' : fmtHf(hf)}
            </span>
          )
        })}
      </div>
      <table className="reserves risk">
        <tbody>
          <tr>
            <th colSpan={DROPS.length + 1}>
              Taux d’emprunt {debt} qui rend l’APY nul (aujourd’hui {fmtPct(borrowApy)})
            </th>
          </tr>
          <tr>
            <td colSpan={2} className={zeroWith <= borrowApy ? 'bad' : undefined}>
              avec Merkl : {fmtPct(zeroWith)}
            </td>
            <td colSpan={3} className={zeroWithout <= borrowApy ? 'bad' : undefined}>
              sans Merkl : {fmtPct(zeroWithout)}
            </td>
          </tr>
          {apy !== undefined && WINDOWS.some((w) => averageApy[w] !== undefined) && (
            <>
              <tr>
                <th colSpan={DROPS.length + 1}>APY net aux taux moyens d’Aave (aujourd’hui {fmtPct(apy)})</th>
              </tr>
              <tr>
                {WINDOWS.map((w, i) => (
                  <td key={w} colSpan={i === 0 ? 2 : 3} className={apyTone(averageApy[w])}>
                    sur {w} j : {averageApy[w] !== undefined ? fmtPct(averageApy[w]!) : 'non lu'}
                  </td>
                ))}
              </tr>
            </>
          )}
          {maturity && (
            <>
              <tr>
                <th colSpan={DROPS.length + 1}>Health factor à l’échéance du PT, prix Aave au pair et dette aux taux actuels</th>
              </tr>
              <tr>
                <td colSpan={DROPS.length + 1} className={hfClass(maturity.healthFactor)}>
                  dans {Math.max(0, Math.floor(maturity.days))} j : {fmtHf(maturity.healthFactor)}
                </td>
              </tr>
            </>
          )}
          <tr>
            <th colSpan={DROPS.length + 1}>Health factor avec le temps, aux taux actuels, sans réclamer les récompenses</th>
          </tr>
          <tr>
            <td colSpan={2} className={hfClass(hfAfterDays(healthFactor, supplyApy, debtGrowth, 30))}>
              dans 30 j : {fmtHf(hfAfterDays(healthFactor, supplyApy, debtGrowth, 30))}
            </td>
            <td colSpan={2} className={hfClass(hfAfterDays(healthFactor, supplyApy, debtGrowth, 365))}>
              dans 1 an : {fmtHf(Math.max(0, hfAfterDays(healthFactor, supplyApy, debtGrowth, 365)))}
            </td>
            <td className={liqDays < 365 ? 'bad' : undefined}>
              {Number.isFinite(liqDays) ? `liquidation dans ${liqDays > 3650 ? 'plus de 10 ans' : `${Math.floor(liqDays)} j`}` : 'pas d’érosion'}
            </td>
          </tr>
        </tbody>
      </table>
      {capitalUsd !== undefined && capitalUsd > 0 && Number.isFinite(leverage) && (
        <StressTest
          position={{ healthFactor, leverage, capitalUsd, supplyApy, rewardsApy }}
          collateral={collateral}
          debt={debt}
          correlated={correlated}
          borrowApy={borrowApy}
          maxBorrowApy={maxBorrowApy}
          debtNativeApy={debtNativeApy}
        />
      )}
      <p className="small hf-curve-title">
        Health factor selon le prix de {collateral} face à {debt}
      </p>
      <LineChart
        points={PRICE_MOVES.map((m) => ({ t: m, v: hfAtPriceMove(healthFactor, m) }))}
        format={fmtHf}
        formatX={fmtMove}
        tone={hfClass}
        label={`Health factor selon le prix de ${collateral} face à ${debt}, de −20 % à +10 %`}
        reference={{ value: 1, label: 'liquidation (HF 1)', tone: 'bad' }}
        mark={0}
      />
      <p className="muted small">
        Le health factor ne suit que les prix oracle d’Aave. Sur une paire de stablecoins, l’oracle peut ignorer une baisse du prix de marché : le risque est
        alors celui de l’émetteur du token.
      </p>
    </Fold>
  )
}
