import type { Share } from '../domain/portfolio'
import { fmtDollars, fmtPct } from './format'
import { Logo } from './Logo'

/** Where the net value sits (J5): one row per group, a bar for its share, its value. Palette colours only. `cap`: a mark at that share (A18's cap per issuer). */
export function Shares({ title, shares, cap }: { title: string; shares: Share[]; cap?: number }) {
  if (shares.length === 0) return null
  return (
    <div className="split">
      <div className="metric-label">{title}</div>
      {shares.map((s) => (
        <div className="share-row" key={s.label}>
          <span className="share-label">
            <Logo name={s.label} />
            {s.label}
          </span>
          <span className="share-track" role="img" aria-label={`${s.label} : ${fmtPct(s.share, 0)}${cap !== undefined ? `, plafond ${fmtPct(cap, 0)}` : ''}`}>
            <span className="share-fill" style={{ width: `${(s.share * 100).toFixed(2)}%` }} />
            {cap !== undefined && cap < 1 && <span className="share-cap" style={{ left: `${(cap * 100).toFixed(2)}%` }} />}
          </span>
          <span className="num">{fmtPct(s.share, 0)}</span>
          <span className="num muted">{fmtDollars(s.usd, true)}</span>
        </div>
      ))}
    </div>
  )
}
