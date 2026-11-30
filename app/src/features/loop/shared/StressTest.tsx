/**
 * A2: the combined stress test of the « Risques » fold. Four shocks picked at once (oracle price, borrow rate, how
 * long, market decoupling), then what is left: the health factor right after and at the end, the days before
 * interest liquidates, and what closing the loop then brings back (domain/stress.ts).
 */
import { useState } from 'react'
import { STRESS_DAYS, STRESS_DEPEGS, STRESS_DROPS, stressTest, type StressPosition } from '../../../domain/stress'
import { fmtDays, fmtDollars, fmtHf, fmtPct } from '../../../ui/format'
import { Segmented } from '../../../ui/primitives'
import { apyTone, hfTone } from '../../../ui/tone'

type RateChoice = 'now' | 'x2' | 'x3' | 'cap'

const pctLabel = (x: number) => (x === 0 ? '0' : `−${fmtPct(x, 0)}`)

export function StressTest(p: {
  position: StressPosition
  collateral: string
  debt: string
  correlated: boolean
  /** borrow APY of the debt today (the protocol's rate), and its curve's highest when known */
  borrowApy: number
  maxBorrowApy?: number
  /** yield of a yield-bearing debt, which the debt accrues on top of the borrow rate */
  debtNativeApy: number
}) {
  const [drop, setDrop] = useState('0.02')
  const [rate, setRate] = useState<RateChoice>('x2')
  const [days, setDays] = useState('30')
  const [depeg, setDepeg] = useState('0')
  const cap = p.maxBorrowApy !== undefined && p.maxBorrowApy > p.borrowApy ? p.maxBorrowApy : undefined
  const choice = rate === 'cap' && cap === undefined ? 'x2' : rate
  const borrow = choice === 'now' ? p.borrowApy : choice === 'x2' ? 2 * p.borrowApy : choice === 'x3' ? 3 * p.borrowApy : cap!
  const n = Number(days)
  const r = stressTest(p.position, { drop: Number(drop), debtApy: borrow + p.debtNativeApy, days: n, depeg: Number(depeg) })
  const hfClass = (hf: number) => (hf < 1 ? 'bad' : hfTone(hf, p.correlated))
  const rates: { value: RateChoice; label: string }[] = [
    { value: 'now', label: 'actuel' },
    { value: 'x2', label: '×2' },
    { value: 'x3', label: '×3' },
    ...(cap !== undefined ? [{ value: 'cap' as const, label: 'plafond' }] : []),
  ]
  return (
    <div className="stress">
      <p className="small hf-curve-title">Stress test</p>
      <div className="stress-fields">
        <div className="field">
          <span>
            Prix oracle de {p.collateral} face à {p.debt}
          </span>
          <Segmented value={drop} onChange={setDrop} options={STRESS_DROPS.map((d) => ({ value: String(d), label: pctLabel(d) }))} />
        </div>
        <div className="field">
          <span>
            Taux d’emprunt {p.debt} : {fmtPct(borrow, 1)}
          </span>
          <Segmented value={choice} onChange={setRate} options={rates} />
        </div>
        <div className="field">
          <span>Pendant</span>
          <Segmented value={days} onChange={setDays} options={STRESS_DAYS.map((d) => ({ value: String(d), label: fmtDays(d) }))} />
        </div>
        <div className="field">
          <span>Décote de marché à la sortie</span>
          <Segmented value={depeg} onChange={setDepeg} options={STRESS_DEPEGS.map((d) => ({ value: String(d), label: pctLabel(d) }))} />
        </div>
      </div>
      <table className="reserves risk">
        <tbody>
          <tr>
            <th>HF après le choc</th>
            <th>HF dans {fmtDays(n)}</th>
            <th>HF 1 dans</th>
            <th>Résultat sur {fmtDays(n)}</th>
          </tr>
          <tr>
            <td className={hfClass(r.hfAfterShock)}>{r.hfAfterShock < 1 ? 'liquidé' : fmtHf(r.hfAfterShock)}</td>
            <td className={hfClass(r.hfAtEnd)}>{r.hfAfterShock < 1 ? '—' : r.hfAtEnd < 1 ? 'liquidé' : fmtHf(r.hfAtEnd)}</td>
            <td className={r.liquidated ? 'bad' : undefined}>
              {r.hfAfterShock < 1
                ? 'tout de suite'
                : Number.isFinite(r.daysToLiquidation)
                  ? r.daysToLiquidation > 3650
                    ? 'plus de 10 ans'
                    : `${Math.floor(r.daysToLiquidation)} j`
                  : 'jamais'}
            </td>
            <td className={r.resultUsd === undefined ? 'bad' : apyTone(r.resultUsd)}>
              {r.resultUsd === undefined ? 'liquidation' : `${fmtDollars(r.resultUsd)} (${fmtPct(r.resultShare!, 1)})`}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="muted small">
        Résultat : fermeture au bout de la durée, capital déduit, sans les coûts de swap ; récompenses gardées au taux du jour. La décote ne touche pas le
        health factor : l’oracle ne la voit pas.
      </p>
    </div>
  )
}
