/**
 * Fiches de risque des stables (A20): one line per USD stable the app reads, with what backs it, how to get out, its
 * worst fall over a year and how Aave and Morpho price it; a grade A to D sums the first facts up, and its yearly
 * haircut is what the Scanner's « Ajusté risque » takes off. Read-only: nothing here signs anything.
 */
import { Fragment, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { MARKETS, MORPHO_NETWORKS, getMarket, marketPlace } from '../../config'
import {
  EXIT_TEXT,
  HAIRCUT,
  ORACLE_FOLLOWS,
  ORACLE_TEXT,
  RESERVE_TEXT,
  fallTone,
  gradeOf,
  gradeTone,
  morphoOracleKind,
  oracleMix,
  worstFall,
  type OracleKind,
} from '../../domain/stableRisk'
import { despike } from '../../domain/riskSignals'
import { snapshotQuery } from '../../protocols/aave/snapshot'
import { aaveOraclesQuery, type AaveOracleSource } from '../../protocols/aave/oracleSources'
import { morphoMarketsQuery } from '../../protocols/morpho/markets'
import { morphoOraclesQuery } from '../../protocols/morpho/oracleFeeds'
import { priceChartsQuery } from '../../services/priceHistory'
import { withData } from '../../services/queryData'
import { tokenKey } from '../../services/yield/copies'
import { Place } from '../../ui/Logo'
import { fmtPct } from '../../ui/format'
import { Card, Fold, Segmented, Skel, Tag } from '../../ui/primitives'
import { collectStables, otherSpellings, sortStables, type StableEntry } from './collect'

const AAVE_MARKETS = MARKETS.filter((m) => !m.soon).map((m) => getMarket(m.id))
/** window of the measured fall */
export const FALL_DAYS = 365

type Show = 'sheet' | 'all'
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
const usd = (x: number) => `${x.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 3 }).replace(',', '.')}\u00a0$`

/** « prix de marché plafonné » with its count when several kinds share the stable */
function OracleCell({ kinds, none }: { kinds: OracleKind[]; none: string }) {
  if (kinds.length === 0) return <span className="na">{none}</span>
  const mix = oracleMix(kinds)
  const main = mix[0]
  const follows = ORACLE_FOLLOWS[main.kind]
  return (
    <>
      {ORACLE_TEXT[main.kind]}
      <div className="muted small">
        {mix.length > 1
          ? `${main.count} marchés sur ${kinds.length}`.replace(/^1 marchés/, '1 marché')
          : `${kinds.length} marché${kinds.length > 1 ? 's' : ''}`}
        {follows !== undefined && ` · ${follows ? 'suit son marché' : 'ignore son marché'}`}
      </div>
    </>
  )
}

export function StableSheets() {
  const [show, setShow] = useState<Show>('sheet')
  const [search, setSearch] = useState('')
  const [opened, setOpened] = useState<string>()

  const { queries: aaveQs, data: aaveData } = useQueries({ queries: AAVE_MARKETS.map((m) => snapshotQuery(m)), combine: withData })
  const { queries: morphoQs, data: morphoData } = useQueries({
    queries: MORPHO_NETWORKS.map((n) => morphoMarketsQuery(n.chain.id, false)),
    combine: withData,
  })
  const all = useMemo(
    () =>
      sortStables(
        collectStables(
          aaveData.flatMap((s, i) => (s ? [{ snapshot: s, place: marketPlace(AAVE_MARKETS[i]) }] : [])),
          morphoData.flatMap((list, i) => (list ? [{ chainId: MORPHO_NETWORKS[i].chain.id, network: MORPHO_NETWORKS[i].label, markets: list }] : [])),
        ),
      ),
    [aaveData, morphoData],
  )

  // how each Aave market prices its stables, one read per market
  const aaveAssets = useMemo(
    () => AAVE_MARKETS.map((m) => all.flatMap((e) => e.aave.filter((p) => p.marketId === m.id).map((p) => ({ address: p.asset, symbol: p.symbol })))),
    [all],
  )
  const { queries: aaveOracleQs, data: aaveOracles } = useQueries({
    queries: AAVE_MARKETS.map((m, i) => aaveOraclesQuery(m.chain.id, m.pool, aaveAssets[i])),
    combine: withData,
  })
  // what each Morpho oracle reads, for the markets where a stable is the collateral
  const morphoOracleList = useMemo(
    () => MORPHO_NETWORKS.map((n) => all.flatMap((e) => e.morpho.filter((p) => p.chainId === n.chain.id && p.collateral).map((p) => p.oracle))),
    [all],
  )
  const { queries: morphoOracleQs, data: morphoParts } = useQueries({
    queries: MORPHO_NETWORKS.map((n, i) => morphoOraclesQuery(n.chain.id, morphoOracleList[i])),
    combine: withData,
  })
  const aaveSource = (e: StableEntry): (AaveOracleSource & { place: string })[] =>
    e.aave.flatMap((p) => {
      const src = aaveOracles[AAVE_MARKETS.findIndex((m) => m.id === p.marketId)]?.get(p.asset.toLowerCase())
      return src ? [{ ...src, place: p.place }] : []
    })
  const morphoKinds = (e: StableEntry): OracleKind[] =>
    e.morpho
      .filter((p) => p.collateral)
      .flatMap((p) => {
        const parts = morphoParts[MORPHO_NETWORKS.findIndex((n) => n.chain.id === p.chainId)]
        return parts ? [morphoOracleKind(p.symbol, parts.get(p.oracle.toLowerCase()))] : []
      })

  const words = search.trim().toLowerCase()
  const shown = all.filter(
    (e) => (show === 'all' || e.sheet) && (!words || [e.key, ...e.symbols, e.sheet?.issuer ?? ''].some((s) => s.toLowerCase().includes(words))),
  )
  const withSheet = all.filter((e) => e.sheet).length

  // a year of daily prices for the stables shown, one DefiLlama request per token
  const priceTokens = useMemo(() => shown.flatMap((e) => (e.history ? [e.history] : [])), [shown])
  const charts = useQuery(priceChartsQuery(priceTokens, { days: FALL_DAYS, period: '1d' }))
  const fallOf = (e: StableEntry) => {
    const pts = e.history && charts.data?.get(tokenKey(e.history))
    return pts ? worstFall(despike(pts.map((p) => p.price))) : undefined
  }

  const pending = [...aaveQs, ...morphoQs].filter((q) => q.isPending).length
  const failed = [
    ...AAVE_MARKETS.filter((_, i) => aaveQs[i].isError).map((m) => marketPlace(m)),
    ...MORPHO_NETWORKS.filter((_, i) => morphoQs[i].isError).map((n) => `Morpho · ${n.label}`),
  ]
  const readAt = Math.max(0, ...aaveQs.map((q) => q.dataUpdatedAt), ...morphoQs.map((q) => q.dataUpdatedAt))
  const status = [
    readAt > 0 && `lu à ${hhmm(readAt)}`,
    pending > 0 && `${pending} source${pending > 1 ? 's' : ''} en cours`,
    failed.length > 0 && `sans réponse : ${failed.join(', ')}`,
    charts.isError && 'sans réponse : DefiLlama',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <Card title="Fiches de risque des stables" aside={status && <span className="scan-status">{status}</span>}>
      <p className="muted small rates-lead">
        Chaque stable en dollars lu sur Aave et Morpho : ce qui le garantit, comment en sortir, sa pire baisse sur un an et comment les marchés le valorisent.
        La note résume la réserve et la sortie ; sa décote annuelle est ce que le tri « Ajusté risque » du Scanner retire de l’APY.
      </p>
      <div className="scan-filters">
        <div className="field">
          <span>Stables</span>
          <Segmented
            value={show}
            onChange={setShow}
            options={[
              { value: 'sheet' as Show, label: `Avec fiche (${withSheet})` },
              { value: 'all' as Show, label: `Tous (${all.length})` },
            ]}
          />
        </div>
      </div>
      <div className="scan-inputs">
        <input
          type="search"
          className="scan-search"
          aria-label="Rechercher un stable ou un émetteur"
          placeholder="Stable ou émetteur (USDe, Maple…)"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {shown.length > 0 || pending > 0 ? (
        <table className="reserves scan cards stables">
          <thead>
            <tr>
              <th>Stable</th>
              <th className="num">Note</th>
              <th>Réserve</th>
              <th>Sortie</th>
              <th className="num">Pire écart 1 an</th>
              <th>Oracle Aave</th>
              <th>Oracle Morpho</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((e) => {
              const open = opened === e.key
              const fall = fallOf(e)
              const sources = aaveSource(e)
              const mkinds = morphoKinds(e)
              const spellings = otherSpellings(e)
              const morphoCount = new Set(e.morpho.map((p) => `${p.chainId}:${p.id}`)).size
              const { reasons } = gradeOf(e.sheet)
              return (
                <Fragment key={e.key}>
                  <tr className={`clickable ${open ? 'open' : ''}`} onClick={() => setOpened(open ? undefined : e.key)}>
                    <td className="lead">
                      <b className="scan-pair">{e.key}</b>
                      <div className="tags">
                        <span className="scan-place">{e.sheet ? e.sheet.issuer : 'non renseigné'}</span>
                        {spellings.map((s) => (
                          <Tag key={s}>{s}</Tag>
                        ))}
                        {e.sheet?.bridged && <Tag tone="warn">copie pontée</Tag>}
                        {e.sheet?.toConfirm && <Tag>à confirmer</Tag>}
                        <button
                          type="button"
                          className="link"
                          aria-expanded={open}
                          onClick={(ev) => {
                            ev.stopPropagation()
                            setOpened(open ? undefined : e.key)
                          }}
                        >
                          {open ? 'Masquer le détail' : 'Détail'}
                        </button>
                      </div>
                    </td>
                    <td data-label="Note" className="num">
                      <Tag tone={gradeTone(e.grade)}>{e.grade}</Tag>
                      <div className="muted small nowrap">−{fmtPct(HAIRCUT[e.grade], 1)}/an</div>
                    </td>
                    <td data-label="Réserve">{e.sheet ? RESERVE_TEXT[e.sheet.reserve] : <span className="na">—</span>}</td>
                    <td data-label="Sortie">{e.sheet ? EXIT_TEXT[e.sheet.exit] : <span className="na">—</span>}</td>
                    <td data-label="Pire écart 1 an" className={`num ${fall !== undefined && fallTone(fall) === 'bad' ? 'bad' : ''}`}>
                      {fall !== undefined ? (
                        fall < 0.0005 ? (
                          'aucun'
                        ) : (
                          `−${fmtPct(fall, 1)}`
                        )
                      ) : charts.isPending && e.history ? (
                        <Skel w={3} />
                      ) : (
                        <span className="na">—</span>
                      )}
                      {e.sheet?.history && (
                        <div className="muted small">
                          {usd(e.sheet.history.low)} {e.sheet.history.when}
                        </div>
                      )}
                    </td>
                    <td data-label="Oracle Aave">
                      {e.aave.length > 0 && sources.length === 0 && aaveOracleQs.some((q) => q.isPending) ? (
                        <Skel w={5} />
                      ) : (
                        <OracleCell kinds={sources.map((s) => s.kind)} none={e.aave.length > 0 ? 'non lu' : 'non listé'} />
                      )}
                    </td>
                    <td data-label="Oracle Morpho">
                      {mkinds.length === 0 && e.morpho.some((p) => p.collateral) && morphoOracleQs.some((q) => q.isPending) ? (
                        <Skel w={5} />
                      ) : (
                        <OracleCell kinds={mkinds} none={morphoCount > 0 ? 'prêté seulement' : 'non listé'} />
                      )}
                    </td>
                  </tr>
                  {open && (
                    <tr className="scan-detail">
                      <td colSpan={7}>
                        <div className="stable-detail">
                          {e.sheet ? (
                            <dl className="stable-facts">
                              <dt>Réserve</dt>
                              <dd>{e.sheet.reserveText}</dd>
                              <dt>Sortie</dt>
                              <dd>{e.sheet.exitText}</dd>
                              {e.sheet.history && (
                                <>
                                  <dt>Pire écart connu</dt>
                                  <dd>
                                    {usd(e.sheet.history.low)} {e.sheet.history.when}
                                    {e.sheet.history.text && ` (${e.sheet.history.text})`}.
                                  </dd>
                                </>
                              )}
                              <dt>Note {e.grade}</dt>
                              <dd>
                                {reasons.map((r) => `${r.label} ${r.points > 0 ? `+${r.points}` : '0'}`).join(' · ')} ; décote de {fmtPct(HAIRCUT[e.grade], 1)}{' '}
                                par an.
                              </dd>
                            </dl>
                          ) : (
                            <p className="muted small">
                              Pas de fiche pour ce stable : réserve et sortie non renseignées, note D par défaut. Seuls l’écart et les oracles sont mesurés.
                            </p>
                          )}
                          {sources.length > 0 && (
                            <ul className="stable-sources" aria-label="Oracles Aave">
                              {sources.map((s) => (
                                <li key={`${s.place}-${s.source}`}>
                                  <span className="stable-source-place">
                                    <Place text={s.place} />
                                  </span>
                                  <span>{ORACLE_TEXT[s.kind]}</span>
                                  <span className="muted small">
                                    {[s.description ?? 'sans description', s.under && `sur ${s.under}`].filter(Boolean).join(' ')}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                          {mkinds.length > 0 && (
                            <p className="muted small">
                              Morpho, {mkinds.length} marché{mkinds.length > 1 ? 's' : ''} où {e.key} est le collatéral :{' '}
                              {oracleMix(mkinds)
                                .map((m) => `${ORACLE_TEXT[m.kind]} ×${m.count}`)
                                .join(', ')}
                              .
                            </p>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            {pending > 0 &&
              shown.length < 5 &&
              Array.from({ length: 5 - shown.length }, (_, i) => (
                <tr key={`skel-${i}`}>
                  <td className="lead" colSpan={7}>
                    <Skel w={16} />
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Aucun stable ne correspond à cette recherche.</p>
      )}
      <Fold title="Méthode" value="fiches rédigées en décembre 2026, écart DefiLlama, oracles lus on-chain">
        <p className="muted small">
          Réserve et sortie viennent de la documentation des émetteurs, résumées à la main en décembre 2026 ; « à confirmer » marque un point que cette
          documentation laisse flou. Une copie (USDT0, USDC.e) ou un PT partage la fiche de son original ; « copie pontée » ajoute le risque du pont. La note
          additionne des points : réserve (liquidités et bons du Trésor 0, cryptos ou panier 1, base perp ou crédit 2), sortie (rachat on-chain 0, KYC ou file
          1, DEX seul 2), pont 1 ; A jusqu’à 1, B à 2, C à 3, D au-delà ou sans fiche. Sa décote annuelle (A 0.1 %, B 0.3 %, C 0.8 %, D 2 %) est un repère de
          perte attendue, pas une probabilité.
        </p>
        <p className="muted small">
          « Pire écart 1 an » : pour un stable à 1 $, le plus bas sous 1 $ ; pour un stable qui rapporte (sUSDe, syrupUSDC), la plus forte baisse depuis son
          plus haut. Cours DefiLlama par jour sur {FALL_DAYS} jours, un point isolé écarté (médiane glissante) ; le token d’Ethereum quand il y est listé. Le
          pire écart connu, plus ancien, est rappelé dessous.
        </p>
        <p className="muted small">
          Oracle : ce que lit le marché pour valoriser ce stable comme collatéral. « Prix de marché » (plafonné ou non) suit son cours : un décrochage peut
          liquider une boucle. « Prix d’un autre stable » (USDe au prix de l’USDT), « prix fixe » et « décote linéaire du PT » l’ignorent : pas de liquidation
          sur un décrochage, mais une perte à la sortie et un risque de mauvaise dette pour le marché. « Taux de change × sous-jacent » dépend de l’oracle du
          sous-jacent (détail). Sur Morpho, seuls les oracles au format Chainlink de Morpho sont lus ; les autres sont « sur mesure ».
        </p>
      </Fold>
    </Card>
  )
}
