import { useId, useState, type PointerEvent } from 'react'

/**
 * Rates by maturity, as dots (A19): today's floating rates in the first column, fixed rates at their maturity. Lending
 * side filled in ink, borrowing side a ring in the theme colour, so the two read apart without colour too. A rate far
 * above the others is pinned to the top edge with an arrow (its value in the tooltip), so it does not crush the rest.
 * Hover or touch shows the nearest dot; every value is also in a table for screen readers.
 */
export type CurveDot = {
  key: string
  /** days to maturity, 0 for a floating rate */
  days: number
  apy: number
  side: 'lend' | 'borrow'
  /** first line of the tooltip and of the table: what the rate is */
  title: string
  /** second line: where, how much */
  sub?: string
}

type Props = {
  dots: CurveDot[]
  format: (v: number) => string
  /** names the chart for screen readers */
  label: string
}

const H = 220
/** hover reach, px */
const REACH = 28
const MONTH = 365 / 12
/** where today's column sits, % of the plot width */
const TODAY_PCT = 4

/** Top of the scale: the highest rate, unless a few stand far above the rest (more than twice the 90th percentile). */
export function curveTop(values: number[]): number {
  if (values.length === 0) return 0.1
  const sorted = [...values].sort((a, b) => a - b)
  const max = sorted[sorted.length - 1]
  const p90 = sorted[Math.floor((sorted.length - 1) * 0.9)]
  const top = max > 2 * p90 && p90 > 0 ? p90 * 1.6 : max
  return Math.max(top * 1.08, 0.01)
}

/** Month ticks of an axis of `days`: every 1, 3 or 6 months so that 3 to 6 ticks show, « 1 an » for 12 months. */
export function monthTicks(days: number): { days: number; label: string }[] {
  const months = days / MONTH
  const step = months <= 4 ? 1 : months <= 13 ? 3 : 6
  const out: { days: number; label: string }[] = []
  for (let m = step; m * MONTH <= days + 1; m += step) out.push({ days: m * MONTH, label: m === 12 ? '1 an' : m % 12 === 0 ? `${m / 12} ans` : `${m} mois` })
  return out
}

export function RateCurve({ dots, format, label }: Props) {
  const [hover, setHover] = useState<string>()
  const id = useId()
  if (dots.length === 0) return null
  const maxDays = Math.max(30, ...dots.map((d) => d.days)) * 1.04
  const top = curveTop(dots.map((d) => d.apy))
  const bottom = Math.min(0, ...dots.map((d) => d.apy))
  // today's column stands off the axis, its lending and borrowing dots side by side; maturities start after it
  const xPct = (days: number) => TODAY_PCT + (days / maxDays) * (100 - TODAY_PCT)
  const dotLeft = (d: CurveDot) => (d.days === 0 ? `calc(${TODAY_PCT}% ${d.side === 'lend' ? '-' : '+'} 7px)` : `${xPct(d.days)}%`)
  const yPct = (apy: number) => (1 - (Math.min(apy, top) - bottom) / (top - bottom)) * 100
  const ticks = monthTicks(maxDays)
  const yTicks = [bottom, bottom + (top - bottom) / 2, top / 1.08]
  const h = dots.find((d) => d.key === hover)

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    let best: CurveDot | undefined
    let dist = REACH
    for (const d of dots) {
      const dx = (xPct(d.days) / 100) * r.width + (d.days === 0 ? (d.side === 'lend' ? -7 : 7) : 0) - (e.clientX - r.left)
      const dy = (yPct(d.apy) / 100) * r.height - (e.clientY - r.top)
      const dd = Math.hypot(dx, dy)
      if (dd < dist) {
        dist = dd
        best = d
      }
    }
    setHover(best?.key)
  }

  // lending dots first, borrowing rings over them; the hovered dot last, on top
  const ordered = [...dots.filter((d) => d.side === 'lend'), ...dots.filter((d) => d.side === 'borrow')].filter((d) => d.key !== hover)
  if (h) ordered.push(h)

  return (
    <figure className="ratecurve" aria-labelledby={`${id}-cap`}>
      <div className="ratecurve-keys small">
        <span>
          <span className="ratecurve-dot lend key" aria-hidden="true" /> prêter ou épargner
        </span>
        <span>
          <span className="ratecurve-dot borrow key" aria-hidden="true" /> emprunter
        </span>
      </div>
      <div className="ratecurve-plot" style={{ height: H }} onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(undefined)}>
        {yTicks.map((v) => (
          <span key={v} className="ratecurve-grid" style={{ top: `${yPct(v)}%` }} aria-hidden="true">
            <span className="ratecurve-y">{format(v)}</span>
          </span>
        ))}
        <span className="ratecurve-today" style={{ left: `${TODAY_PCT}%` }} aria-hidden="true" />
        {ordered.map((d) => (
          <span
            key={d.key}
            className={`ratecurve-dot ${d.side} ${d.apy > top ? 'clipped' : ''} ${d.key === hover ? 'on' : ''}`}
            style={{ left: dotLeft(d), top: `${yPct(d.apy)}%` }}
            aria-hidden="true"
          />
        ))}
        {h && (
          <div
            className={`ratecurve-tip ${xPct(h.days) > 55 ? 'left' : ''} ${yPct(h.apy) > 60 ? 'up' : ''}`}
            style={{ left: dotLeft(h), top: `${yPct(h.apy)}%` }}
          >
            <b>{h.title}</b>
            {h.sub && <div className="muted">{h.sub}</div>}
            <div>
              {h.side === 'lend' ? 'prêter' : 'emprunter'} <b>{format(h.apy)}</b>
            </div>
          </div>
        )}
      </div>
      <div className="ratecurve-x small muted" aria-hidden="true">
        <span style={{ left: `${TODAY_PCT}%` }}>aujourd’hui</span>
        {ticks.map((t) => (
          <span key={t.days} style={{ left: `${xPct(t.days)}%` }}>
            {t.label}
          </span>
        ))}
      </div>
      <figcaption id={`${id}-cap`} className="sr-only">
        {label}
      </figcaption>
      <table className="sr-only">
        <thead>
          <tr>
            <th scope="col">Taux</th>
            <th scope="col">Échéance (jours)</th>
            <th scope="col">Côté</th>
            <th scope="col">APY</th>
          </tr>
        </thead>
        <tbody>
          {dots.map((d) => (
            <tr key={d.key}>
              <th scope="row">
                {d.title}
                {d.sub && ` (${d.sub})`}
              </th>
              <td>{Math.round(d.days)}</td>
              <td>{d.side === 'lend' ? 'prêter' : 'emprunter'}</td>
              <td>{format(d.apy)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}
