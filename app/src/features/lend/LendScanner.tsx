import { Fragment, useEffect, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { AAVE_V4_CHAINS, MARKETS, MORPHO_NETWORKS, getMarket, networkName } from '../../config'
import { snapshotQuery } from '../../protocols/aave/snapshot'
import { morphoMarketsQuery } from '../../protocols/morpho/markets'
import { v4ReservesQuery } from '../../protocols/aavev4/reserves'
import { merklQuery, morphoCampaignsQuery } from '../../services/merkl'
import { withData } from '../../services/queryData'
import { Card, Notice, Segmented, Tag, useSlow } from '../../ui/primitives'
import { Picker } from '../../ui/Picker'
import { Logo, Place } from '../../ui/Logo'
import { ExtLink } from '../../ui/ExtLink'
import { fmtBonusEnd, fmtDate, fmtDollars, fmtPct } from '../../ui/format'
import { useDebounced } from '../../ui/useDebounced'
import { parseAmountUsd } from '../scanner/sizing'
import { groupLines } from '../scanner/scanGroups'
import { networkProgress, sourceStatus } from '../scanner/sources'
import { LOCKED, SATURATED, aaveLendLines, morphoLendLines, stablesOf, v4LendLines, vaultLendLines, type LendLine } from './lendScan'
import { morphoVaultsQuery } from './vaults'
import { LEND_SIZES, LEND_SIZE_USD, loadLend, saveLend, type LendPrefs } from './prefs'

type Protocol = LendPrefs['protocol']
type SortKey = 'symbol' | 'apy' | 'borrowApy' | 'utilization' | 'withdrawableUsd' | 'sizeUsd' | 'gainUsd'
const ROWS = 20
/** other places of a stable shown in its detail before « Afficher » */
const VARIANTS = 8

const AAVE_MARKETS = MARKETS.filter((m) => !m.soon)

/** Networks the protocol filter leaves, one per chain. */
function networksOf(protocol: Protocol): { chainId: number; label: string }[] {
  const all = [
    ...(protocol === 'morpho' ? [] : AAVE_MARKETS.map((m) => ({ chainId: m.chain.id, label: networkName(m.label) }))),
    ...(protocol === 'aave' ? [] : MORPHO_NETWORKS.map((n) => ({ chainId: n.chain.id, label: n.label }))),
  ]
  return all.filter((n, i) => all.findIndex((x) => x.chainId === n.chainId) === i)
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

const VENUE: Record<LendLine['venue'], string> = { v3: 'Aave v3', v4: 'Aave v4', market: 'Marché Morpho', vault: 'Coffre Morpho' }

/** Saturated markets pay the most but may not let lenders out: say so on the line. */
function utilizationTags(l: LendLine) {
  if (l.utilization === undefined || l.utilization < SATURATED) return null
  return l.utilization >= LOCKED ? (
    <Tag key="locked" tone="warn">
      retrait bloqué
    </Tag>
  ) : (
    <Tag key="saturated" tone="warn">
      saturé
    </Tag>
  )
}

function LendBreakdown({ line: l }: { line: LendLine }) {
  const rows: { label: string; value: number; links?: string[] }[] = [
    { label: l.venue === 'vault' ? 'Rendement du coffre' : 'Taux de prêt', value: l.supplyApy },
    ...(l.nativeApy ? [{ label: 'Rendement du token', value: l.nativeApy }] : []),
    ...(l.rewardsApy ? [{ label: 'Bonus Merkl', value: l.rewardsApy, links: l.bonusUrls }] : []),
  ]
  return (
    <div className="apy-detail">
      <div className="apy-detail-title">
        Décomposition de l’APY · {VENUE[l.venue]} · {l.where}
      </div>
      <div className="contribs" role="table" aria-label="Décomposition de l’APY de prêt">
        {rows.map((c) => (
          <div role="row" key={c.label}>
            <span role="rowheader">
              {c.label}
              {c.links?.map((u) => (
                <ExtLink key={u} href={u} title="Bonus sur Merkl" />
              ))}
            </span>
            <span role="cell" />
            <span role="cell" className="num good">
              +{fmtPct(c.value)}
            </span>
          </div>
        ))}
        <div role="row" className="total">
          <span role="rowheader">APY de prêt</span>
          <span role="cell" />
          <span role="cell" className="num good">
            {fmtPct(l.apy)}
          </span>
        </div>
        {l.rewardsEnd !== undefined && (
          <div role="row">
            <span role="rowheader">Sans bonus après le {fmtDate(l.rewardsEnd)}</span>
            <span role="cell" />
            <span role="cell" className="num">
              {fmtPct(l.apyAfterRewards)}
            </span>
          </div>
        )}
        {l.borrowApy !== undefined && (
          <div role="row">
            <span role="rowheader">Payé par les emprunteurs</span>
            <span role="cell" className="num muted">
              {l.utilization !== undefined && `utilisé à ${fmtPct(l.utilization, 1)}`}
            </span>
            <span role="cell" className="num">
              {fmtPct(l.borrowApy)}
            </span>
          </div>
        )}
        {l.withdrawableUsd !== undefined && (
          <div role="row">
            <span role="rowheader">Retirable maintenant</span>
            <span role="cell" />
            <span role="cell" className="num">
              {fmtDollars(l.withdrawableUsd, true)}
            </span>
          </div>
        )}
        {l.roomUsd !== undefined && (
          <div role="row">
            <span role="rowheader">Dépôt encore possible</span>
            <span role="cell" />
            <span role="cell" className={`num ${l.roomUsd <= 0 ? 'bad' : ''}`}>
              {fmtDollars(l.roomUsd, true)}
            </span>
          </div>
        )}
      </div>
      <p className="muted small">
        {l.venue === 'vault'
          ? 'Taux DefiLlama du coffre, frais du curateur déduits ; le coffre répartit les dépôts entre plusieurs marchés.'
          : l.venue === 'market'
            ? 'Taux variable du jour, frais Morpho déduits. Le prêteur porte le risque de ce seul collatéral.'
            : 'Taux variable du jour, sans levier ni liquidation.'}
        {l.utilization !== undefined && l.utilization >= SATURATED && ' Marché saturé : les retraits attendent que des emprunteurs remboursent.'}
      </p>
    </div>
  )
}

/**
 * M18 « Prêter » : the best plain lending APY of every USD stablecoin (Aave v3 reserve, Aave v4 spoke, Morpho market
 * or vault, Merkl bonus included). A saturated market pays its lenders more than a loop earns, with no liquidation.
 * Read-only.
 */
export function LendScanner() {
  const [initial] = useState(loadLend)
  const [protocol, setProtocol] = useState<Protocol>(initial.protocol)
  const [scope, setScope] = useState<number | 'all'>(initial.scope)
  const [size, setSize] = useState(initial.size)
  const [noBonus, setNoBonus] = useState(initial.noBonus)
  useEffect(() => saveLend({ protocol, scope, size, noBonus }), [protocol, scope, size, noBonus])
  const [search, setSearch] = useState('')
  const [amountText, setAmountText] = useState('')
  const amountUsd = useDebounced(parseAmountUsd(amountText), 400)
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'apy', desc: true })
  const [all, setAll] = useState(false)
  const [opened, setOpenedState] = useState<string>()
  const [allVariants, setAllVariants] = useState(false)
  const setOpened = (g: string | undefined) => {
    setOpenedState(g)
    setAllVariants(false)
  }

  const networks = networksOf(protocol)
  const chain = networks.some((n) => n.chainId === scope) ? scope : 'all'
  const markets = useMemo(
    () => (protocol === 'morpho' ? [] : AAVE_MARKETS.filter((m) => chain === 'all' || m.chain.id === chain)).map((m) => getMarket(m.id)),
    [protocol, chain],
  )
  const morphoNets = useMemo(() => (protocol === 'aave' ? [] : MORPHO_NETWORKS.filter((n) => chain === 'all' || n.chain.id === chain)), [protocol, chain])
  const v4Chains = useMemo(() => (protocol === 'morpho' ? [] : AAVE_V4_CHAINS.filter((id) => chain === 'all' || id === chain)), [protocol, chain])
  const chainIds = useMemo(() => [...new Set(markets.map((m) => m.chain.id))], [markets])

  // the Loop Scanner's own queries and keys: what one read, the other shows at once
  const { queries: snapshots, data: snapshotData } = useQueries({ queries: markets.map((m) => snapshotQuery(m)), combine: withData })
  const { queries: merkl, data: merklData } = useQueries({ queries: chainIds.map((id) => merklQuery(id)), combine: withData })
  const { queries: morphoLists, data: morphoListData } = useQueries({
    queries: morphoNets.map((n) => morphoMarketsQuery(n.chain.id, false)),
    combine: withData,
  })
  const { queries: morphoMerklQs, data: morphoMerklData } = useQueries({ queries: morphoNets.map((n) => morphoCampaignsQuery(n.chain.id)), combine: withData })
  const v4 = useQuery(v4ReservesQuery(v4Chains))
  const vaults = useQuery(morphoVaultsQuery(morphoNets.length > 0))

  const lines = useMemo(() => {
    const opts = { amountUsd }
    const out: LendLine[] = []
    for (const s of snapshotData) if (s) out.push(...aaveLendLines(s, merklData[chainIds.indexOf(s.market.chain.id)], opts))
    if (v4.data) out.push(...v4LendLines(v4.data, opts))
    morphoNets.forEach((n, i) => {
      const list = morphoListData[i]
      if (!list) return
      out.push(...morphoLendLines(list, n.label, morphoMerklData[i], opts))
      if (vaults.data)
        out.push(
          ...vaultLendLines(
            vaults.data.filter((v) => v.chainId === n.chain.id),
            n.label,
            stablesOf(list),
          ),
        )
    })
    return out
  }, [snapshotData, merklData, chainIds, v4.data, morphoNets, morphoListData, morphoMerklData, vaults.data, amountUsd])

  const words = search
    .trim()
    .toLowerCase()
    .split(/[\s/]+/)
    .filter(Boolean)
  const minSize = LEND_SIZE_USD[size]
  const apyOf = (l: LendLine) => (noBonus ? l.apyAfterRewards : l.apy)
  const fits = (l: LendLine) => amountUsd === undefined || l.roomUsd === undefined || l.roomUsd >= amountUsd
  const shown = lines.filter(
    (l) => (protocol === 'all' || l.protocol === protocol) && l.sizeUsd >= minSize && words.every((w) => `${l.symbol} ${l.where}`.toLowerCase().includes(w)),
  )
  const value = (l: LendLine, key: SortKey): number =>
    key === 'apy' || key === 'gainUsd' ? apyOf(l) : key === 'symbol' ? 0 : ((l[key] as number | undefined) ?? -Infinity)
  const groups = groupLines(shown, (l) => (fits(l) ? 0 : -1e9) + apyOf(l)).sort((x, y) => {
    const a = x.head
    const b = y.head
    if (fits(a) !== fits(b)) return fits(a) ? -1 : 1
    const d = sort.key === 'symbol' ? a.symbol.localeCompare(b.symbol) || apyOf(b) - apyOf(a) : value(a, sort.key) - value(b, sort.key)
    return sort.desc ? -d : d
  })
  const visible = all ? groups : groups.slice(0, ROWS)
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== 'symbol' }))
  const head = (key: SortKey, text: string, num = true, detail = false, title?: string) => (
    <th
      title={title}
      className={`sortable ${num ? 'num' : ''} ${detail ? 'detail' : ''}`}
      aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : undefined}
    >
      <button onClick={() => sortBy(key)}>
        {text}
        {sort.key === key && <span aria-hidden="true">{sort.desc ? ' ↓' : ' ↑'}</span>}
      </button>
    </th>
  )

  const loading = snapshots.filter((q) => q.isPending).length + morphoLists.filter((q) => q.isPending).length
  const slow = useSlow(loading > 0)
  const failed = [
    ...markets.filter((_, i) => snapshots[i].isError).map((m) => m.label),
    ...morphoNets.filter((_, i) => morphoLists[i].isError).map((n) => `Morpho · ${n.label}`),
  ]
  const retry = () => [...snapshots, ...morphoLists].forEach((q) => (q.isError || q.isPending) && void q.refetch())
  const merklFailed = merkl.some((q) => q.isError) || morphoMerklQs.some((q) => q.isError)
  const progress = networkProgress([
    ...markets.map((m, i) => ({ label: networkName(m.label), pending: snapshots[i].isPending, failed: snapshots[i].isError })),
    ...morphoNets.map((n, i) => ({ label: n.label, pending: morphoLists[i].isPending, failed: morphoLists[i].isError })),
  ])
  const status = sourceStatus({
    networks: progress,
    readAt: Math.max(0, ...snapshots.map((q) => q.dataUpdatedAt), ...morphoLists.map((q) => q.dataUpdatedAt)),
    silent: [v4.isError && 'Aave v4', vaults.isError && 'coffres Morpho', merklFailed && 'Merkl'],
  })
  const cols = amountUsd !== undefined ? 8 : 7

  return (
    <>
      <Card title="Filtres">
        <div className="scan-filters">
          <div className="field">
            <span>Protocole</span>
            <Segmented
              value={protocol}
              onChange={setProtocol}
              options={[
                { value: 'all' as Protocol, label: 'Tous' },
                { value: 'aave' as Protocol, label: 'Aave' },
                { value: 'morpho' as Protocol, label: 'Morpho' },
              ]}
            />
          </div>
          <Picker
            label="Réseau"
            value={String(chain)}
            onChange={(v) => setScope(v === 'all' ? 'all' : Number(v))}
            options={[
              { value: 'all', label: 'Tous les réseaux' },
              ...networks.map((n) => ({ value: String(n.chainId), label: n.label, icon: <Logo name={n.label} /> })),
            ]}
          />
          <div className="field">
            <span>Taille min.</span>
            <Segmented
              value={size}
              onChange={setSize}
              options={LEND_SIZES.map((s) => ({ value: s, label: s === '0' ? 'Toutes' : fmtDollars(LEND_SIZE_USD[s], true) }))}
            />
          </div>
        </div>
        <div className="scan-inputs">
          <input
            type="search"
            className="scan-search"
            aria-label="Rechercher un stable"
            placeholder="Rechercher un stable (USDC, GHO…)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <input
            type="text"
            inputMode="decimal"
            className="scan-amount"
            aria-label="Montant à prêter en dollars"
            placeholder="Montant en $ (ex. 25k)"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
          />
        </div>
        <label className="check" title="Classe sur l’APY une fois finies les campagnes Merkl dont la date de fin est connue">
          <input type="checkbox" checked={noBonus} onChange={(e) => setNoBonus(e.target.checked)} /> Trier sans le bonus Merkl
        </label>
      </Card>
      <Card title="Meilleurs prêts · stables USD" aside={status && <span className="scan-status">{status}</span>}>
        <p className="muted small lend-intro">
          Simple dépôt, sans levier ni liquidation. Là où les boucleurs empruntent beaucoup, le prêteur touche ce qu’ils paient ; un marché saturé paie le plus,
          mais ses retraits peuvent attendre.
        </p>
        {failed.length > 0 && loading === 0 && (
          <Notice>
            <span>Illisible depuis ce navigateur : {failed.join(', ')} (RPC public ou API Morpho qui ne répond pas).</span>
            <button className="btn" onClick={retry}>
              Réessayer
            </button>
          </Notice>
        )}
        {slow && (
          <Notice>
            <span>
              {loading} marché{loading > 1 ? 's' : ''} encore en lecture : RPC publics lents.
            </span>
            <button className="btn" onClick={retry}>
              Réessayer
            </button>
          </Notice>
        )}
        {loading > 0 && (
          <p className="scan-progress small" aria-live="polite">
            {progress.map((n, i) => (
              <Fragment key={n.label}>
                {i > 0 && ' · '}
                <span className={n.state === 'failed' ? 'warn-text' : n.state === 'pending' ? 'muted' : undefined}>
                  {n.label} {n.state === 'failed' ? 'échec' : n.state === 'pending' ? 'en cours' : 'lu'}
                </span>
              </Fragment>
            ))}
          </p>
        )}
        {visible.length > 0 || loading > 0 ? (
          <table className="reserves scan cards lend">
            <thead>
              <tr>
                {head('symbol', 'Stable', false)}
                {head('apy', 'APY')}
                <th className="num detail">Bonus Merkl</th>
                {head('borrowApy', 'Emprunt', true, false, 'Taux payé par les emprunteurs, dont les boucleurs')}
                {head('utilization', 'Utilisation')}
                {head('withdrawableUsd', 'Retirable')}
                {head('sizeUsd', 'Taille')}
                {amountUsd !== undefined && head('gainUsd', 'Gain / an')}
              </tr>
            </thead>
            <tbody>
              {visible.map(({ head: l, variants }) => {
                const open = opened === l.group
                const ok = fits(l)
                return (
                  <Fragment key={l.group}>
                    <tr className={`clickable ${ok ? '' : 'dim'} ${open ? 'open' : ''}`} onClick={() => setOpened(open ? undefined : l.group)}>
                      <td className="lead">
                        <b className="scan-pair">
                          {l.symbol}
                          {l.links.map((x) => (
                            <ExtLink key={x.title} href={x.href} title={x.title} />
                          ))}
                        </b>
                        <div className="tags">
                          <span className="scan-place">
                            <Place text={l.place} />
                          </span>
                          <Tag>{lower(l.where)}</Tag>
                          {utilizationTags(l)}
                          {l.conditional && <Tag>conditions Merkl</Tag>}
                          {!ok && <Tag tone="warn">plafond atteint pour ce montant</Tag>}
                          {variants.length > 0 && (
                            <Tag>
                              + {variants.length} endroit{variants.length > 1 ? 's' : ''}
                            </Tag>
                          )}
                          <button
                            type="button"
                            className="link"
                            aria-expanded={open}
                            onClick={(e) => {
                              e.stopPropagation()
                              setOpened(open ? undefined : l.group)
                            }}
                          >
                            {open ? 'Masquer le détail' : 'Détail'}
                          </button>
                        </div>
                      </td>
                      <td data-label="APY" className="num good">
                        <strong>{fmtPct(l.apy)}</strong>
                        {l.apyBefore !== undefined && Math.abs(l.apyBefore - l.apy) >= 0.001 && (
                          <div className="muted small" title="APY avant l’effet de ce dépôt sur le taux">
                            avant : {fmtPct(l.apyBefore)}
                          </div>
                        )}
                        {l.rewardsEnd !== undefined && <div className="muted small">{fmtBonusEnd(l.rewardsEnd, l.apyAfterRewards)}</div>}
                      </td>
                      <td data-label="Bonus Merkl" className="num detail">
                        {l.rewardsApy > 0 ? fmtPct(l.rewardsApy) : <span className="na">—</span>}
                      </td>
                      <td data-label="Emprunt" className="num">
                        {l.borrowApy !== undefined ? fmtPct(l.borrowApy) : <span className="na">—</span>}
                      </td>
                      <td data-label="Utilisation" className="num">
                        {l.utilization !== undefined ? fmtPct(l.utilization, 1) : <span className="na">—</span>}
                      </td>
                      <td data-label="Retirable" className="num">
                        {l.withdrawableUsd !== undefined ? fmtDollars(l.withdrawableUsd, true) : <span className="na">—</span>}
                      </td>
                      <td data-label="Taille" className="num">
                        {fmtDollars(l.sizeUsd, true)}
                      </td>
                      {amountUsd !== undefined && (
                        <td data-label="Gain / an" className="num">
                          {ok ? fmtDollars(l.apy * amountUsd, true) : <span className="na">—</span>}
                        </td>
                      )}
                    </tr>
                    {open && (
                      <tr className="scan-detail">
                        <td colSpan={cols}>
                          <LendBreakdown line={l} />
                          {variants.length > 0 && (
                            <table className="reserves variants">
                              <thead>
                                <tr>
                                  <th>Autres endroits</th>
                                  <th className="num">APY</th>
                                  <th className="num">Emprunt</th>
                                  <th className="num">Utilisation</th>
                                  <th className="num">Retirable</th>
                                  <th className="num">Taille</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(allVariants ? variants : variants.slice(0, VARIANTS)).map((v) => (
                                  <tr key={v.key}>
                                    <td className="lead">
                                      <div className="tags">
                                        <span className="scan-place">
                                          <Place text={v.place} />
                                        </span>
                                        {utilizationTags(v)}
                                        {v.rewardsApy > 0 && <Tag tone="good">Merkl +{fmtPct(v.rewardsApy)}</Tag>}
                                      </div>
                                      <div className="muted small">
                                        {v.where}
                                        {v.links.map((x) => (
                                          <ExtLink key={x.title} href={x.href} title={x.title} />
                                        ))}
                                      </div>
                                    </td>
                                    <td data-label="APY" className="num">
                                      {fmtPct(v.apy)}
                                    </td>
                                    <td data-label="Emprunt" className="num">
                                      {v.borrowApy !== undefined ? fmtPct(v.borrowApy) : <span className="na">—</span>}
                                    </td>
                                    <td data-label="Utilisation" className="num">
                                      {v.utilization !== undefined ? fmtPct(v.utilization, 1) : <span className="na">—</span>}
                                    </td>
                                    <td data-label="Retirable" className="num">
                                      {v.withdrawableUsd !== undefined ? fmtDollars(v.withdrawableUsd, true) : <span className="na">—</span>}
                                    </td>
                                    <td data-label="Taille" className="num">
                                      {fmtDollars(v.sizeUsd, true)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                          {variants.length > VARIANTS && (
                            <button type="button" className="link small" onClick={() => setAllVariants(!allVariants)}>
                              {allVariants ? `Afficher les ${VARIANTS} meilleurs` : `Afficher les ${variants.length} endroits`}
                            </button>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {loading > 0 && visible.length === 0 && (
                <tr>
                  <td colSpan={cols} className="muted">
                    Lecture des marchés…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        ) : (
          <p className="muted">Aucun prêt de stable avec ces filtres.</p>
        )}
        {groups.length > ROWS && (
          <div className="actions">
            <span className="muted small">
              {visible.length} stables sur {groups.length}.
            </span>
            <button className="btn small" onClick={() => setAll(!all)}>
              {all ? `Afficher les ${ROWS} premiers` : 'Afficher tous les stables'}
            </button>
          </div>
        )}
      </Card>
    </>
  )
}
