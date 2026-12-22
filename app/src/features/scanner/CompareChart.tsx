import { useId, useState, type PointerEvent } from 'react'
import type { RatePoint } from '../../domain/apyHistory'
import { fmtPct } from '../../ui/format'
import { alignSeries, COMPARE_LETTERS } from './compare'

/** solid, dashed, dotted: the charte keeps chart lines in ink, so the pairs are told apart by the stroke and their letter */
export const COMPARE_DASHES = ['', '7 5', '1.5 4'] as const

const W = 600
const H = 160
const dayFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' })
const fmtDay = (t: number) => dayFmt.format(new Date(t))

/** the letters at the ends of the lines, pushed apart so that close ends stay readable (18 px of the 160 px plot) */
function endLabels(series: (RatePoint[] | undefined)[], y: (v: number) => number) {
  const gap = (18 / 160) * H
  const ends = series.flatMap((s, i) => (s && s.length >= 2 ? [{ i, t: s[s.length - 1].t, y: y(s[s.length - 1].v) }] : [])).sort((a, b) => a.y - b.y)
  for (let k = 1; k < ends.length; k++) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + gap)
  // pushed under the plot: shift the whole stack back up
  const over = ends.length ? ends[ends.length - 1].y - H : 0
  if (over > 0) for (const e of ends) e.y -= over
  return ends
}

/** Overlaid 30-day net APY of the compared pairs (A7): ink lines, crosshair with every pair's value, letters at the ends. */
export function CompareChart({ series, names }: { series: (RatePoint[] | undefined)[]; names: string[] }) {
  const [hover, setHover] = useState<number>()
  const id = useId()
  const days = alignSeries(series)
  const drawn = series.filter((s) => (s?.length ?? 0) >= 2).length
  if (days.length < 2 || drawn === 0) return null
  const t0 = days[0].t
  const t1 = days[days.length - 1].t
  const values = series.flatMap((s) => (s ?? []).map((p) => p.v))
  let lo = Math.min(...values)
  let hi = Math.max(...values)
  const crossesZero = lo < 0 && hi > 0
  if (lo > 0 && lo < hi * 0.5) lo = 0
  const pad = (hi - lo || Math.abs(hi) || 0.01) * 0.08
  lo -= pad
  hi += pad
  const x = (t: number) => ((t - t0) / (t1 - t0)) * W
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H
  const pct = (v: number) => `${((y(v) / H) * 100).toFixed(2)}%`
  const h = hover !== undefined ? days[hover] : undefined

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0)
    let best = 0
    for (let i = 1; i < days.length; i++) if (Math.abs(days[i].t - t) < Math.abs(days[best].t - t)) best = i
    setHover(best)
  }

  return (
    <figure className="linechart compare-chart" aria-labelledby={`${id}-cap`}>
      <div className="linechart-plot" onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(undefined)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <line className="linechart-grid" x1={0} x2={W} y1={0.5} y2={0.5} />
          <line className="linechart-grid" x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} />
          {crossesZero && <line className="linechart-zero" x1={0} x2={W} y1={y(0)} y2={y(0)} />}
          {series.map((s, i) =>
            s && s.length >= 2 ? (
              <path
                key={i}
                className="linechart-line"
                strokeDasharray={COMPARE_DASHES[i] || undefined}
                d={s.map((p, j) => `${j ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('')}
              />
            ) : null,
          )}
          {h && <line className="linechart-cross" x1={x(h.t)} x2={x(h.t)} y1={0} y2={H} />}
        </svg>
        <span className="linechart-y" style={{ top: 0 }}>
          {fmtPct(hi - pad)}
        </span>
        <span className="linechart-y" style={{ top: '100%', transform: 'translateY(-100%)' }}>
          {fmtPct(lo + pad)}
        </span>
        {crossesZero && y(0) > H * 0.12 && y(0) < H * 0.88 && (
          <span className="linechart-y" style={{ top: pct(0), transform: 'translateY(-50%)' }}>
            0
          </span>
        )}
        {endLabels(series, y).map((e) => (
          <span key={e.i} className="compare-end" style={{ left: `${(x(e.t) / W) * 100}%`, top: `${((e.y / H) * 100).toFixed(2)}%` }} aria-hidden="true">
            {COMPARE_LETTERS[e.i]}
          </span>
        ))}
        {h &&
          h.v.map((v, i) =>
            v === undefined ? null : <span key={i} className="linechart-dot" style={{ left: `${(x(h.t) / W) * 100}%`, top: pct(v) }} aria-hidden="true" />,
          )}
        {h && (
          <div className={`linechart-tip compare-tip ${x(h.t) > W / 2 ? 'left' : ''}`} style={{ left: `${(x(h.t) / W) * 100}%` }}>
            <span className="muted">{fmtDay(h.t)}</span>
            {h.v.map((v, i) => (
              <span key={i} className="compare-tip-row">
                <span className="compare-letter small">{COMPARE_LETTERS[i]}</span>
                <b className={v !== undefined && v < 0 ? 'bad' : undefined}>{v === undefined ? '—' : fmtPct(v)}</b>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="linechart-x small muted">
        <span>{fmtDay(t0)}</span>
        <span>{fmtDay(t1)}</span>
      </div>
      <figcaption id={`${id}-cap`} className="sr-only">
        APY net sur 30 jours de {names.map((n, i) => `${COMPARE_LETTERS[i]} ${n}`).join(', ')}
      </figcaption>
      <table className="sr-only">
        <thead>
          <tr>
            <th>Jour</th>
            {names.map((n, i) => (
              <th key={i}>{n}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.t}>
              <th scope="row">{fmtDay(d.t)}</th>
              {d.v.map((v, i) => (
                <td key={i}>{v === undefined ? '—' : fmtPct(v)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}

/** The key of a compared pair's line: a short stroke in its dash, as in the chart. */
export function LineKey({ index }: { index: number }) {
  return (
    <svg className="compare-key" width="22" height="8" viewBox="0 0 22 8" aria-hidden="true">
      <line x1="1" x2="21" y1="4" y2="4" stroke="var(--ink)" strokeWidth="2" strokeLinecap="round" strokeDasharray={COMPARE_DASHES[index] || undefined} />
    </svg>
  )
}
