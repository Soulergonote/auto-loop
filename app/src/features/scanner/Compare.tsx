import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ExtLink } from '../../ui/ExtLink'
import { Card, Skel } from '../../ui/primitives'
import { Place } from '../../ui/Logo'
import { fmtDate, fmtDays, fmtDollars, fmtPct, fmtX } from '../../ui/format'
import {
  bestIndexes,
  COMPARE_DEFAULT_USD,
  COMPARE_LETTERS,
  compareFigures,
  MAX_COMPARED,
  type CompareFigures,
  type CompareInput,
  type Compared,
} from './compare'
import { CompareChart, LineKey } from './CompareChart'
import './compare.css'

/** A Scanner line as the comparator shows it. */
export type CompareLine = CompareInput & {
  pair: string
  place: string
  tags: ReactNode[]
  links: { href?: string; title: string }[]
  open?: () => void
}

type Row = {
  label: string
  /** shown under the label */
  hint?: string
  value: (f: CompareFigures, l: CompareLine) => ReactNode
  /** the figure the best column is chosen on, and whether more is better */
  best?: { of: (f: CompareFigures) => number | undefined; high: boolean }
  tone?: (f: CompareFigures) => 'good' | 'bad' | undefined
}

const na = <span className="na">—</span>
const signedTone = (v: number | undefined) => (v === undefined ? undefined : v < 0 ? 'bad' : undefined)

/**
 * A7: two or three Scanner pairs side by side. Columns in the order chosen, named A, B, C as their lines in the chart;
 * the best value of each row on a pale ground. Shown above the list while a pair is chosen.
 */
export function Compare({
  items,
  lines,
  amountUsd,
  hf,
  reading,
  onRemove,
  onClear,
}: {
  items: Compared[]
  /** the line of each item, undefined while read (or gone from the filters' networks) */
  lines: (CompareLine | undefined)[]
  amountUsd?: number
  hf: string
  /** some network is still read: a missing line may come */
  reading: boolean
  onRemove: (group: string) => void
  onClear: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(true)
  const shown = items.length > 0
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { rootMargin: '0px 0px -120px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [shown])
  if (!shown) return null

  const equity = amountUsd ?? 0
  const capital = amountUsd ?? COMPARE_DEFAULT_USD
  const figures = lines.map((l) => (l ? compareFigures(l, capital) : undefined))
  // at the targeted health factor the loop is liquidated once the collateral loses this much against the debt
  const margin = 1 - 1 / Number(hf)
  const anyDated = lines.some((l) => l?.rewardsEnd !== undefined)
  const anyBonus = lines.some((l) => (l?.rewardsApy ?? 0) > 0)
  const dated = (l: CompareLine) => (l.rewardsEnd !== undefined ? `jusqu’au ${fmtDate(l.rewardsEnd)}` : undefined)

  const sections: { title: string; note?: ReactNode; rows: Row[] }[] = [
    {
      title: 'Rendement',
      rows: [
        {
          label: 'APY net',
          value: (f) => <strong className="compare-apy">{fmtPct(f.apy)}</strong>,
          best: { of: (f) => f.apy, high: true },
          tone: (f) => (f.apy < 0 ? 'bad' : 'good'),
        },
        ...(anyDated
          ? [
              {
                label: 'Après le bonus',
                hint: 'campagnes Merkl datées finies',
                value: (f: CompareFigures, l: CompareLine) => (
                  <>
                    {fmtPct(f.apyAfter)}
                    {dated(l) && <div className="muted small">{dated(l)}</div>}
                  </>
                ),
                best: { of: (f: CompareFigures) => f.apyAfter, high: true },
                tone: (f: CompareFigures) => signedTone(f.apyAfter),
              },
            ]
          : []),
        {
          label: 'Moy. 30\u00a0j',
          value: (f) => (f.average !== undefined ? fmtPct(f.average) : na),
          best: { of: (f) => f.average, high: true },
          tone: (f) => signedTone(f.average),
        },
        {
          label: 'Plus bas 30\u00a0j',
          value: (f) => (f.minApy !== undefined ? fmtPct(f.minApy) : na),
          best: { of: (f) => f.minApy, high: true },
          tone: (f) => signedTone(f.minApy),
        },
        {
          label: 'Stabilité',
          hint: 'écart-type sur 30 j',
          value: (f) => (f.deviation !== undefined ? `±\u00a0${fmtPct(f.deviation)}` : na),
          best: { of: (f) => f.deviation, high: false },
        },
        {
          label: 'Écart',
          hint: 'collatéral − emprunt, sans levier',
          value: (f) => fmtPct(f.spread),
          best: { of: (f) => f.spread, high: true },
          tone: (f) => signedTone(f.spread),
        },
        ...(anyBonus
          ? [{ label: 'Bonus Merkl', value: (f: CompareFigures) => (f.rewardsApy > 0 ? fmtPct(f.rewardsApy) : na), tone: () => 'good' as const }]
          : []),
      ],
    },
    {
      title: 'Risque',
      note: (
        <>
          Au HF visé {hf}, la liquidation vient après une baisse de {fmtPct(margin, 1)} du collatéral face à la dette.
        </>
      ),
      rows: [
        { label: 'Levier', value: (f) => fmtX(f.leverage, true) },
        {
          label: 'Recul max 90\u00a0j',
          hint: 'du prix collatéral / dette',
          value: (f) =>
            f.drawdown !== undefined ? (
              <>
                {f.drawdown >= 0.0005 ? `−${fmtPct(f.drawdown, 1)}` : fmtPct(0, 1)}
                {f.drawdown >= margin && <div className="small bad">aurait liquidé</div>}
              </>
            ) : (
              na
            ),
          best: { of: (f) => f.drawdown, high: false },
          tone: (f) => (f.drawdown !== undefined && f.drawdown >= margin ? 'bad' : undefined),
        },
        {
          label: 'Signaux',
          value: (_f, l) => (l.tags.some(Boolean) ? <div className="tags">{l.tags}</div> : na),
        },
      ],
    },
    {
      title: amountUsd !== undefined ? `Taille et coût · ${fmtDollars(capital, true)}` : `Taille et coût · pour ${fmtDollars(capital, true)}`,
      rows: [
        {
          label: 'Capacité',
          value: (f) => (f.fits ? fmtDollars(f.capacityUsd, true) : <span className="warn-text">{fmtDollars(f.capacityUsd, true)}</span>),
          best: { of: (f) => f.capacityUsd, high: true },
        },
        {
          label: 'Gain / an',
          value: (f) => (f.fits ? fmtDollars(f.gainUsd, true) : na),
          best: { of: (f) => (f.fits ? f.gainUsd : undefined), high: true },
          tone: (f) => (f.fits ? signedTone(f.gainUsd) : undefined),
        },
        {
          label: 'Coût d’entrée',
          hint: 'swaps d’entrée et de sortie estimés',
          value: (f) => fmtDollars(f.entryCostUsd, true),
          best: { of: (f) => f.entryCostUsd, high: false },
        },
        {
          label: 'Rentable en',
          value: (f) => (f.paybackDays !== undefined ? fmtDays(Math.max(1, Math.ceil(f.paybackDays))) : na),
          best: { of: (f) => f.paybackDays, high: false },
        },
      ],
    },
  ]

  const cols = items.length
  const scrollTo = () => ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  return (
    <div ref={ref} className="compare-anchor">
      <Card
        className="compare"
        title={`Comparateur · ${cols} paire${cols > 1 ? 's' : ''} sur ${MAX_COMPARED}`}
        aside={
          <button type="button" className="link" onClick={onClear}>
            Tout retirer
          </button>
        }
      >
        <div className="compare-scroll">
          <table className={`compare-table cols-${cols}`}>
            <colgroup>
              <col className="compare-label-col" />
              {items.map((it) => (
                <col key={it.group} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="compare-corner">
                  <span className="sr-only">Paire</span>
                </th>
                {items.map((it, i) => {
                  const l = lines[i]
                  return (
                    <th scope="col" key={it.group} className="compare-head">
                      <div className="compare-head-top">
                        <span className="compare-letter">{COMPARE_LETTERS[i]}</span>
                        <LineKey index={i} />
                        <button
                          type="button"
                          className="compare-remove"
                          aria-label={`Retirer ${it.pair} du comparateur`}
                          title="Retirer"
                          onClick={() => onRemove(it.group)}
                        >
                          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                            <path d="M2 2l8 8M10 2l-8 8" />
                          </svg>
                        </button>
                      </div>
                      <b className="compare-pair">
                        {it.pair}
                        {l?.links.map((x) => (
                          <ExtLink key={x.title} href={x.href} title={x.title} />
                        ))}
                      </b>
                      <span className="compare-place">
                        <Place text={it.place} />
                      </span>
                      {!l && !reading && <span className="compare-place">non lue : réseau ou protocole hors des filtres</span>}
                      {l?.open && (
                        <button type="button" className="btn small" onClick={l.open}>
                          Ouvrir
                        </button>
                      )}
                    </th>
                  )
                })}
              </tr>
            </thead>
            {sections.map((s) => (
              <tbody key={s.title}>
                <tr className="compare-section">
                  <th scope="rowgroup" colSpan={cols + 1}>
                    {s.title}
                    {s.note && <span className="compare-note">{s.note}</span>}
                  </th>
                </tr>
                {s.rows.map((r) => {
                  const best = r.best
                    ? bestIndexes(
                        figures.map((f) => (f ? r.best!.of(f) : undefined)),
                        r.best.high,
                      )
                    : []
                  return (
                    <tr key={r.label}>
                      <th scope="row">
                        {r.label}
                        {r.hint && <span className="compare-hint">{r.hint}</span>}
                      </th>
                      {items.map((it, i) => {
                        const f = figures[i]
                        const l = lines[i]
                        return (
                          <td key={it.group} className={`num ${f && r.tone?.(f) ? r.tone(f) : ''} ${best.includes(i) ? 'best' : ''}`}>
                            {f && l ? r.value(f, l) : reading ? <Skel w={5} /> : na}
                            {best.includes(i) && <span className="sr-only"> (meilleur)</span>}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            ))}
          </table>
        </div>
        {cols < 2 && <p className="muted small">Ajouter une autre paire avec « Comparer » dans la liste, jusqu’à {MAX_COMPARED}.</p>}
        <div className="compare-chart-block">
          <div className="compare-chart-title">
            APY net sur 30 jours
            <span className="compare-legend">
              {items.map((it, i) => (
                <span key={it.group}>
                  <span className="compare-letter small">{COMPARE_LETTERS[i]}</span>
                  <LineKey index={i} />
                </span>
              ))}
            </span>
          </div>
          {lines.some((l) => (l?.points?.length ?? 0) >= 2) ? (
            <CompareChart series={lines.map((l) => l?.points)} names={items.map((it) => it.pair)} />
          ) : (
            <p className="muted small">
              {reading && lines.some((l) => !l) ? 'Historique en lecture.' : 'Pas d’historique pour ces paires (SparkLend, Aave v4 ou Morpho lu on-chain).'}
            </p>
          )}
          {lines.some((l) => l && !l.points?.length) && lines.some((l) => (l?.points?.length ?? 0) >= 2) && (
            <p className="muted small">
              Sans courbe :{' '}
              {items
                .filter((_, i) => lines[i] && !lines[i]!.points?.length)
                .map((it) => `${COMPARE_LETTERS[items.indexOf(it)]} ${it.pair}`)
                .join(', ')}{' '}
              (pas d’historique de taux).
            </p>
          )}
        </div>
        <p className="muted small">
          Fond pâle : meilleure valeur de la ligne. Taux variables du jour ; la courbe garde le rendement du token et Merkl au niveau du jour.{' '}
          {equity === 0 && `Sans montant saisi, taille et coût sont calculés pour ${fmtDollars(capital, true)}.`}
        </p>
      </Card>
      {!inView && (
        <div className="compare-tray" role="region" aria-label="Paires à comparer">
          <span className="compare-tray-list">
            {items.map((it, i) => (
              <span key={it.group} className="compare-tray-item">
                <span className="compare-letter small">{COMPARE_LETTERS[i]}</span>
                <span className="compare-tray-pair">{it.pair}</span>
              </span>
            ))}
          </span>
          <button type="button" className="btn small primary" onClick={scrollTo}>
            {cols > 1 ? 'Voir la comparaison' : 'Voir'}
          </button>
        </div>
      )}
    </div>
  )
}

/** The « Comparer » toggle of a Scanner row: its letter once chosen, refused at three. */
export function CompareToggle({ index, full, pair, onClick }: { index: number; full: boolean; pair: string; onClick: () => void }) {
  const on = index >= 0
  return (
    <button
      type="button"
      className={`compare-toggle ${on ? 'on' : ''}`}
      aria-pressed={on}
      disabled={!on && full}
      title={on ? 'Retirer du comparateur' : full ? `Déjà ${MAX_COMPARED} paires dans le comparateur` : 'Ajouter au comparateur'}
      aria-label={on ? `Retirer ${pair} du comparateur` : `Comparer ${pair}`}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      {on ? (
        <>
          <span className="compare-letter small">{COMPARE_LETTERS[index]}</span> Comparée
        </>
      ) : (
        'Comparer'
      )}
    </button>
  )
}
