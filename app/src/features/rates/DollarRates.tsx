/**
 * Taux du dollar (A19): every dollar rate the app reads on one page, floating and fixed, to see at a glance the gaps
 * between networks, between stables, and between floating and fixed. Read-only: nothing here signs anything.
 */
import { useEffect, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { AAVE_V4_CHAINS, MARKETS, MORPHO_NETWORKS, PENDLE_ROUTER_STATIC, getMarket } from '../../config'
import {
  MIN_SIZES,
  assetsByCount,
  curvePoints,
  filterRates,
  firstDesc,
  landmarks,
  networksOf,
  rateGrid,
  sortRates,
  type DollarRate,
  type RateFilters,
  type RateSortKey,
} from '../../domain/dollarRates'
import { snapshotQuery } from '../../protocols/aave/snapshot'
import { v4ReservesQuery } from '../../protocols/aavev4/reserves'
import { morphoMarketsQuery } from '../../protocols/morpho/markets'
import { midnightRatesQuery } from '../../protocols/morpho/midnight'
import { dollarPtsQuery } from '../../protocols/pendle/api'
import { withData } from '../../services/queryData'
import { readOnchainRates } from '../../services/yield/tokenYield'
import { ExtLink } from '../../ui/ExtLink'
import { Logo, Place } from '../../ui/Logo'
import { Picker } from '../../ui/Picker'
import { RateCurve, type CurveDot } from '../../ui/RateCurve'
import { fmtDate, fmtDays, fmtDollars, fmtPct } from '../../ui/format'
import { Card, Metric, NA, Notice, Segmented, Skel } from '../../ui/primitives'
import { loadRateFilters, saveRateFilters } from './prefs'
import { aaveRows, midnightRows, morphoRows, ptRows, savingsRows, v4Rows } from './rows'

const AAVE_MARKETS = MARKETS.filter((m) => !m.soon).map((m) => getMarket(m.id))
const PENDLE_CHAINS = Object.keys(PENDLE_ROUTER_STATIC).map(Number)
/** stables shown as columns of the grid when no stable is picked */
const GRID_ASSETS = 5
const ROWS = 30

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
const where = (r: DollarRate) => `${r.protocol} · ${r.network}`
const daysLeft = (r: DollarRate, now: number) => (r.maturity !== undefined ? Math.max(0, Math.round((r.maturity - now) / 86_400)) : 0)

/** « variable », « épargne », or the maturity with the time left. */
function Term({ row, now }: { row: DollarRate; now: number }) {
  if (row.kind === 'variable') return <span className="muted">variable</span>
  if (row.kind === 'savings') return <span className="muted">épargne</span>
  return (
    <>
      {fmtDate(row.maturity!)}
      <div className="muted small">dans {fmtDays(daysLeft(row, now))}</div>
    </>
  )
}

const rate = (v: number | undefined) => (v === undefined ? <span className="na">—</span> : fmtPct(v))

export function DollarRates() {
  const [filters, setFilters] = useState<RateFilters>(loadRateFilters)
  useEffect(() => saveRateFilters(filters), [filters])
  const set = (f: Partial<RateFilters>) => setFilters((was) => ({ ...was, ...f }))
  const [sort, setSort] = useState<{ key: RateSortKey; desc: boolean }>({ key: 'lend', desc: true })
  const [all, setAll] = useState(false)

  const { queries: aave, data: aaveData } = useQueries({ queries: AAVE_MARKETS.map((m) => snapshotQuery(m)), combine: withData })
  const { queries: morpho, data: morphoData } = useQueries({ queries: MORPHO_NETWORKS.map((n) => morphoMarketsQuery(n.chain.id, false)), combine: withData })
  const { queries: pendle, data: pendleData } = useQueries({ queries: PENDLE_CHAINS.map((id) => dollarPtsQuery(id)), combine: withData })
  const v4 = useQuery(v4ReservesQuery(AAVE_V4_CHAINS))
  const savings = useQuery({ queryKey: ['savings-rates'], queryFn: readOnchainRates, staleTime: 600_000 })
  const midnight = useQuery(midnightRatesQuery())

  const fixedRows = useMemo(
    () => (midnight.data ? midnightRows(midnight.data.rates, midnight.data.tokens, filters.minUsd) : []),
    [midnight.data, filters.minUsd],
  )
  const rows = useMemo(
    () => [
      ...aaveData.flatMap((s) => (s ? aaveRows(s) : [])),
      ...(v4.data ? v4Rows(v4.data) : []),
      ...morphoData.flatMap((list, i) => (list ? morphoRows(MORPHO_NETWORKS[i].chain.id, list) : [])),
      ...(savings.data ? savingsRows(savings.data) : []),
      ...pendleData.flatMap((pts) => (pts ? ptRows(pts) : [])),
      ...fixedRows,
    ],
    [aaveData, v4.data, morphoData, savings.data, pendleData, fixedRows],
  )
  // the stable and network lists come from every row, so a filter never hides its own options
  const sized = useMemo(() => filterRates(rows, { asset: 'all', chainId: 'all', minUsd: filters.minUsd }), [rows, filters.minUsd])
  const assets = useMemo(() => assetsByCount(sized), [sized])
  const networks = useMemo(() => networksOf(sized), [sized])
  // a stable kept from an earlier visit stays pickable while its rates load
  const assetOptions = filters.asset !== 'all' && !assets.includes(filters.asset) ? [filters.asset, ...assets] : assets
  const shown = useMemo(() => filterRates(rows, filters), [rows, filters])
  const sorted = useMemo(() => sortRates(shown, sort.key, sort.desc), [shown, sort])
  const marks = useMemo(() => landmarks(shown), [shown])
  const grid = useMemo(() => {
    const floating = shown.filter((r) => r.kind !== 'fixed')
    return rateGrid(floating, filters.asset === 'all' ? assetsByCount(floating).slice(0, GRID_ASSETS) : [filters.asset])
  }, [shown, filters.asset])
  const now = Date.now() / 1000
  const dots = useMemo<CurveDot[]>(
    () =>
      curvePoints(shown, now).map((p) => ({
        key: `${p.row.key}-${p.side}`,
        days: p.days,
        apy: p.apy,
        side: p.side,
        title: `${p.row.asset} · ${where(p.row)}`,
        sub: [
          p.row.detail,
          p.row.kind === 'fixed' ? `échéance ${fmtDate(p.row.maturity!)}` : p.row.kind === 'savings' ? 'épargne' : 'variable',
          p.row.sizeUsd !== undefined && fmtDollars(p.row.sizeUsd, true),
        ]
          .filter(Boolean)
          .join(' · '),
      })),
    // `now` moves every render; the dots follow the rows
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown],
  )

  const sources = [
    { label: 'Aave', qs: aave },
    { label: 'Morpho', qs: morpho },
    { label: 'Aave v4', qs: [v4] },
    { label: 'épargne', qs: [savings] },
    { label: 'Pendle', qs: pendle },
    { label: 'Midnight', qs: [midnight] },
  ]
  const pending = sources.filter((s) => s.qs.some((q) => q.isPending)).map((s) => s.label)
  const failed = sources.filter((s) => s.qs.length > 0 && s.qs.every((q) => q.isError)).map((s) => s.label)
  const partial = sources.filter((s) => !failed.includes(s.label) && s.qs.some((q) => q.isError)).map((s) => s.label)
  const readAt = Math.max(0, ...sources.flatMap((s) => s.qs.map((q) => q.dataUpdatedAt)))
  const status = [
    readAt > 0 && `lu à ${hhmm(readAt)}`,
    pending.length > 0 && `en cours : ${pending.join(', ')}`,
    failed.length > 0 && `sans réponse : ${failed.join(', ')}`,
    partial.length > 0 && `en partie : ${partial.join(', ')}`,
  ]
    .filter(Boolean)
    .join(' · ')

  const sortBy = (key: RateSortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: firstDesc(key) }))
  const head = (key: RateSortKey, text: string, num = true) => (
    <th className={`sortable ${num ? 'num' : ''}`} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
      <button onClick={() => sortBy(key)}>
        {text}
        {sort.key === key && <span aria-hidden="true">{sort.desc ? ' ↓' : ' ↑'}</span>}
      </button>
    </th>
  )
  const landmark = (label: string, r: DollarRate | undefined, side: 'lend' | 'borrow') => (
    <Metric
      label={label}
      value={r ? fmtPct(r[side]!) : rows.length === 0 ? undefined : NA}
      sub={r && `${r.asset} · ${where(r)}${r.kind === 'fixed' ? ` · ${fmtDate(r.maturity!)}` : ''}`}
    />
  )
  const loading = rows.length === 0 && pending.length > 0

  return (
    <>
      <Card title="Taux du dollar" aside={status && <span className="scan-status">{status}</span>}>
        <p className="muted small rates-lead">
          Tous les taux en dollars que l’app lit, en APY : dépôt et emprunt variables, épargne au taux fixé par son émetteur, taux fixes jusqu’à une échéance
          (PT Pendle, Morpho Midnight). Taux des protocoles, hors bonus Merkl.
        </p>
        <div className="scan-filters">
          <Picker
            label="Stable"
            value={filters.asset}
            onChange={(v) => set({ asset: v })}
            options={[{ value: 'all', label: 'Tous les stables' }, ...assetOptions.map((a) => ({ value: a, label: a }))]}
          />
          <Picker
            label="Réseau"
            value={String(filters.chainId)}
            onChange={(v) => set({ chainId: v === 'all' ? 'all' : Number(v) })}
            options={[
              { value: 'all', label: 'Tous les réseaux' },
              ...networks.map((n) => ({ value: String(n.chainId), label: n.network, icon: <Logo name={n.network} /> })),
              ...(filters.chainId !== 'all' && !networks.some((n) => n.chainId === filters.chainId)
                ? [{ value: String(filters.chainId), label: `Réseau ${filters.chainId}` }]
                : []),
            ]}
          />
          <div className="field">
            <span>Taille min.</span>
            <Segmented
              value={String(filters.minUsd)}
              onChange={(v) => set({ minUsd: Number(v) })}
              options={MIN_SIZES.map((s) => ({ value: String(s), label: s === 0 ? 'Toutes' : fmtDollars(s, true) }))}
            />
          </div>
        </div>
        <div className="metrics rates-marks">
          {landmark('Meilleur dépôt', marks.lend, 'lend')}
          {landmark('Emprunt le moins cher', marks.borrow, 'borrow')}
          {landmark('Meilleur taux fixe', marks.fixedLend, 'lend')}
          {landmark('Emprunt fixe le moins cher', marks.fixedBorrow, 'borrow')}
        </div>
      </Card>

      <Card title="Courbe des taux">
        {loading ? (
          <p className="muted">
            <Skel w={12} />
          </p>
        ) : dots.length > 0 ? (
          <RateCurve dots={dots} format={(v) => fmtPct(v, 1)} label="Taux en dollars selon l’échéance : variables aujourd’hui, fixes jusqu’à leur date" />
        ) : (
          <p className="muted">Aucun taux avec ces filtres.</p>
        )}
        <p className="muted small">
          À gauche les taux variables et l’épargne d’aujourd’hui ; à droite les taux fixes, placés à leur échéance. Survoler ou toucher un point pour sa source.
        </p>
      </Card>

      <Card title="Écarts entre réseaux">
        {grid.networks.length > 0 ? (
          <div className="table-scroll">
            <table className="reserves rates-grid">
              <thead>
                <tr>
                  <th>Réseau</th>
                  {grid.assets.map((a) => (
                    <th key={a} className="num">
                      {a}
                      <div className="muted small">dépôt · emprunt</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.networks.map((n, i) => (
                  <tr key={n.chainId}>
                    <th scope="row">
                      <span className="with-logo">
                        <Logo name={n.network} />
                        {n.network}
                      </span>
                    </th>
                    {grid.cells[i].map((c, j) => (
                      <td key={grid.assets[j]} className="num">
                        {c.lend || c.borrow ? (
                          <>
                            <span className={c.lend && c.lend === grid.top[j].lend ? 'best' : undefined} title={c.lend && where(c.lend)}>
                              {rate(c.lend?.lend)}
                            </span>
                            {' · '}
                            <span className={c.borrow && c.borrow === grid.top[j].borrow ? 'best' : undefined} title={c.borrow && where(c.borrow)}>
                              {rate(c.borrow?.borrow)}
                            </span>
                          </>
                        ) : (
                          <span className="na">—</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : loading ? (
          <Skel w={12} />
        ) : (
          <p className="muted">Aucun taux variable avec ces filtres.</p>
        )}
        <p className="muted small">
          Taux variables et épargne seulement : le meilleur dépôt et l’emprunt le moins cher de chaque stable sur chaque réseau, tous protocoles confondus. En
          gras, le meilleur réseau de la colonne.
        </p>
      </Card>

      <Card title={`Tous les taux${shown.length > 0 ? ` · ${shown.length}` : ''}`}>
        {pending.length === 0 && failed.length > 0 && <Notice>Sans réponse : {failed.join(', ')}. Les autres sources sont affichées.</Notice>}
        {sorted.length > 0 ? (
          <table className="reserves rates cards">
            <thead>
              <tr>
                {head('asset', 'Stable', false)}
                {head('source', 'Source', false)}
                {head('maturity', 'Échéance', false)}
                {head('lend', 'Prêter')}
                {head('borrow', 'Emprunter')}
                {head('size', 'Taille')}
              </tr>
            </thead>
            <tbody>
              {(all ? sorted : sorted.slice(0, ROWS)).map((r) => (
                <tr key={r.key}>
                  <td className="lead">
                    <b>{r.asset}</b>
                  </td>
                  <td data-label="Source">
                    <div>
                      <Place text={where(r)} />
                      {r.href && <ExtLink href={r.href} title={`${r.protocol} · ${r.network}`} />}
                      {r.detail && <div className="muted small">{r.detail}</div>}
                    </div>
                  </td>
                  <td data-label="Échéance">
                    <div>
                      <Term row={r} now={now} />
                    </div>
                  </td>
                  <td data-label="Prêter" className="num">
                    {rate(r.lend)}
                  </td>
                  <td data-label="Emprunter" className="num">
                    {rate(r.borrow)}
                  </td>
                  <td data-label="Taille" className="num">
                    {r.sizeUsd !== undefined ? fmtDollars(r.sizeUsd, true) : <span className="na">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : loading ? (
          <Skel w={12} />
        ) : (
          <p className="muted">Aucun taux avec ces filtres.</p>
        )}
        {sorted.length > ROWS && (
          <button className="btn" onClick={() => setAll((a) => !a)}>
            {all ? 'Voir moins' : `Voir tout (${sorted.length})`}
          </button>
        )}
        <p className="muted small">
          Taille : dépôts du marché (Aave, Morpho), liquidité du hub (Aave v4), du pool (Pendle) ou de l’offre (Midnight). Aave v4 : taux d’emprunt de base,
          avant la prime de risque du collatéral. Morpho : marchés listés d’un même stable, taux du dollar médian (médiane pondérée). Midnight : la meilleure
          offre au moins égale à la taille min., avec les collatéraux de son carnet.
        </p>
      </Card>
    </>
  )
}
