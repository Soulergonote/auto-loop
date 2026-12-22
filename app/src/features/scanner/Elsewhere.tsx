/**
 * D6 « Ailleurs, en lecture seule »: the pairs of Euler, Fluid, Silo, Dolomite, HyperLend, HypurrFi and Kamino under
 * the Scanner's table, at its health factor and filters, and per protocol whether an executor would pay: its best
 * lines against the best line the app can open. Nothing here opens in the Boucle.
 */
import { Fragment, useEffect, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { ELSEWHERE_SOURCES, elsewhereQuery, intrinsicQuery, type ElsewhereProtocol } from '../../protocols/elsewhere'
import { apyLines } from '../../domain/apyParts'
import { ExtLink } from '../../ui/ExtLink'
import { Place } from '../../ui/Logo'
import { Card, Fold, Skel, Tag } from '../../ui/primitives'
import { fmtDollars, fmtPct, fmtX } from '../../ui/format'
import { BEAT_CAPACITY_USD, BEAT_MARGIN, intrinsicLookup, leadOver, scanElsewhere, verdicts, type ElsewhereRow, type Here, type Verdict } from './elsewhereScan'

const ROWS = 20
const LOW_CAPACITY_USD = 50_000

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
const signedPts = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${fmtPct(Math.abs(x))}`

function VerdictTag({ v }: { v: Verdict }) {
  if (v.level === 'unknown') return <span className="na">—</span>
  const what = v.item ? `exécuteur ${v.item}` : 'aucun exécuteur prévu'
  if (v.level === 'worth') return <Tag tone="good">{what} : vaut la peine</Tag>
  if (v.level === 'watch') return <Tag tone="warn">{what} : à surveiller</Tag>
  return <Tag>{what} : pas la peine</Tag>
}

function Detail({ r }: { r: ElsewhereRow }) {
  const { lines, total } = apyLines(r.parts, { lends: true })
  const signed = (x: number) => `${x > 0 ? '+' : ''}${fmtPct(x)}`
  return (
    <div className="apy-detail">
      <div className="apy-detail-title">Décomposition de l’APY net · levier {fmtX(r.leverage, true)}</div>
      <div className="contribs" role="table" aria-label="Décomposition de l’APY net">
        {lines.map((c) => (
          <div role="row" key={c.label}>
            <span role="rowheader">{c.label === 'Bonus Merkl' ? 'Bonus du protocole' : c.label}</span>
            <span role="cell" className="num muted">
              {c.rate !== undefined && c.factor !== undefined && `${fmtPct(c.rate)} × ${fmtX(c.factor, true)}`}
            </span>
            <span role="cell" className={`num ${c.value < 0 ? 'bad' : c.value > 0 ? 'good' : ''}`}>
              {signed(c.value)}
            </span>
          </div>
        ))}
        <div role="row" className="total">
          <span role="rowheader">APY net</span>
          <span role="cell" />
          <span role="cell" className={`num ${total < 0 ? 'bad' : 'good'}`}>
            {fmtPct(total)}
          </span>
        </div>
      </div>
      <p className="muted small">
        LTV max {fmtPct(r.source.maxLtv, 1)}, liquidation à {fmtPct(r.source.liquidationLtv, 1)}, health factor {r.healthFactor.toFixed(2)}.
        {r.source.note && ` ${r.source.note[0].toUpperCase()}${r.source.note.slice(1)}.`}
      </p>
    </div>
  )
}

export function Elsewhere({
  ready,
  targetHf,
  filter,
  showNegative,
  words,
  minCapacity,
  here,
}: {
  /** the Scanner's own lines are read: start reading these */
  ready: boolean
  targetHf: number
  filter: 'correlated' | 'stable' | 'all'
  showNegative: boolean
  words: string[]
  minCapacity: number
  here: Here
}) {
  // read once the Scanner's lines are in, then kept (a filter change does not stop it)
  const [started, setStarted] = useState(ready)
  useEffect(() => {
    if (ready) setStarted(true)
  }, [ready])
  const sources = useQueries({ queries: ELSEWHERE_SOURCES.map((s) => elsewhereQuery(s, started)) })
  const intrinsic = useQuery(intrinsicQuery(started))
  const [only, setOnly] = useState<ElsewhereProtocol>()
  const [opened, setOpened] = useState<string>()
  const [all, setAll] = useState(false)

  const pairs = sources.flatMap((q) => q.data ?? [])
  const dataKey = sources.map((q) => q.dataUpdatedAt).join() + intrinsic.dataUpdatedAt
  const rows = useMemo(
    () => scanElsewhere(pairs, { targetHf, native: intrinsicLookup(intrinsic.data ?? []), lowCapacityUsd: LOW_CAPACITY_USD }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dataKey, targetHf],
  )
  const matching = rows.filter(
    (r) =>
      (filter === 'all' || (filter === 'stable' ? r.stable : r.correlated)) &&
      (showNegative || r.apy > 0) &&
      (r.capacityUsd === undefined || r.capacityUsd >= minCapacity) &&
      words.every((w) => `${r.pair} ${r.place}`.toLowerCase().includes(w)),
  )
  const table = verdicts(matching, here)
  const listed = only ? matching.filter((r) => r.source.protocol === only) : matching
  const shown = all ? listed : listed.slice(0, ROWS)

  const pending = started && sources.some((q) => q.isPending)
  const silent = ELSEWHERE_SOURCES.filter((_, i) => sources[i].isError).map((s) => s.name)
  const readAt = Math.max(0, ...sources.map((q) => q.dataUpdatedAt))
  const status = [
    readAt > 0 && `${pairs.length} paires lues à ${hhmm(readAt)}`,
    pending && 'lecture en cours',
    silent.length > 0 && `sans réponse : ${silent.join(', ')}`,
  ]
    .filter(Boolean)
    .join(' · ')
  const hereText = (['stable', 'correlated', 'other'] as const)
    .filter((k) => here[k])
    .map((k) => `${k === 'stable' ? 'stables' : k === 'correlated' ? 'corrélées' : 'autres'} ${fmtPct(here[k]!.apy)} (${here[k]!.pair}, ${here[k]!.place})`)
    .join(' · ')

  return (
    <Card title="Ailleurs, en lecture seule" aside={status && <span className="scan-status">{status}</span>}>
      <p className="muted small">
        Euler, Fluid, Silo, Dolomite, HyperLend, HypurrFi et Kamino, bouclés sur le papier au même health factor ({targetHf.toFixed(2)}) et avec les mêmes
        filtres. Aucune de ces lignes ne s’ouvre ici : il faudrait un exécuteur pour chaque protocole.
      </p>

      <h3 className="small">Un exécuteur vaut-il la peine ?</h3>
      <table className="reserves scan cards">
        <thead>
          <tr>
            <th>Protocole</th>
            <th className="num">Paires</th>
            <th>Meilleure boucle</th>
            <th className="num">vs ici</th>
            <th className="num">Au-dessus</th>
            <th>Verdict</th>
          </tr>
        </thead>
        <tbody>
          {table.map((v) => {
            const on = only === v.protocol
            return (
              <tr
                key={v.protocol}
                className={`${v.pairs > 0 ? 'clickable' : 'dim'} ${on ? 'open' : ''}`}
                onClick={() => v.pairs > 0 && setOnly(on ? undefined : v.protocol)}
                aria-selected={on}
              >
                <td className="lead">
                  <b>{v.protocol}</b>
                  <div className="muted small">{v.networks.length > 0 ? v.networks.join(', ') : pending ? 'en lecture' : 'rien de lu'}</div>
                </td>
                <td data-label="Paires" className="num">
                  {v.pairs}
                </td>
                <td data-label="Meilleure boucle">
                  {v.best ? (
                    <>
                      <strong className={v.best.apy < 0 ? 'bad' : 'good'}>{fmtPct(v.best.apy)}</strong> · {v.best.pair}
                      <div className="muted small">
                        {v.best.source.network} · {fmtX(v.best.leverage, true)}
                      </div>
                    </>
                  ) : pending ? (
                    <Skel w={8} />
                  ) : (
                    <span className="na">—</span>
                  )}
                </td>
                <td data-label="vs ici" className={`num ${v.lead !== undefined && v.lead > 0 ? 'good' : ''}`}>
                  {v.lead !== undefined ? signedPts(v.lead) : <span className="na">—</span>}
                </td>
                <td data-label="Au-dessus" className="num">
                  {v.beat}
                  {v.beat > 0 && <div className="muted small">{fmtDollars(v.beatCapacityUsd, true)}</div>}
                </td>
                <td data-label="Verdict">
                  <VerdictTag v={v} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="muted small scan-status">
        {hereText
          ? `Meilleure boucle exécutable du tableau au-dessus : ${hereText}. `
          : 'Aucune boucle exécutable dans le tableau au-dessus : rien à comparer. '}
        « Au-dessus » compte les paires qui rapportent au moins {fmtPct(BEAT_MARGIN, 0)} de plus que la meilleure de leur type ici, avec au moins{' '}
        {fmtDollars(BEAT_CAPACITY_USD, true)} de capacité : trois ou plus, l’exécuteur vaut la peine. Cliquer un protocole pour ne voir que ses paires.
      </p>

      <h3 className="small">
        {only ? `Paires ${only}` : 'Toutes les paires'} · {listed.length}
        {only && (
          <>
            {' '}
            <button type="button" className="link" onClick={() => setOnly(undefined)}>
              Tous les protocoles
            </button>
          </>
        )}
      </h3>
      {shown.length > 0 || pending ? (
        <table className="reserves scan cards">
          <thead>
            <tr>
              <th>Paire</th>
              <th className="num">Levier</th>
              <th className="num">APY net</th>
              <th className="num detail">Écart</th>
              <th className="num detail">Bonus</th>
              <th className="num">vs ici</th>
              <th className="num">Capacité</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const open = opened === r.source.key
              const lead = leadOver(r, here)
              return (
                <Fragment key={r.source.key}>
                  <tr className={`clickable ${open ? 'open' : ''}`} onClick={() => setOpened(open ? undefined : r.source.key)}>
                    <td className="lead">
                      <b className="scan-pair">
                        {r.pair}
                        <ExtLink href={r.source.url} title={`Paire sur ${r.source.protocol}`} />
                      </b>
                      <div className="tags">
                        <span className="scan-place">
                          <Place text={r.place} />
                        </span>
                        <Tag>pas exécutable ici</Tag>
                        {r.flags.includes('nativeUnknown') && <Tag>rendement du token non compté</Tag>}
                        {r.flags.includes('lowCapacity') && <Tag tone="warn">presque plein</Tag>}
                        <button
                          type="button"
                          className="link"
                          aria-expanded={open}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpened(open ? undefined : r.source.key)
                          }}
                        >
                          {open ? 'Masquer le détail' : 'Détail'}
                        </button>
                      </div>
                    </td>
                    <td data-label="Levier" className="num">
                      {fmtX(r.leverage, true)}
                    </td>
                    <td data-label="APY net" className={`num ${r.apy < 0 ? 'bad' : 'good'}`}>
                      <strong>{fmtPct(r.apy)}</strong>
                    </td>
                    <td data-label="Écart" className={`num detail ${r.spread < 0 ? 'bad' : ''}`}>
                      {fmtPct(r.spread)}
                    </td>
                    <td data-label="Bonus" className="num detail">
                      {r.rewardsApy > 0 ? fmtPct(r.rewardsApy) : <span className="na">—</span>}
                    </td>
                    <td data-label="vs ici" className={`num ${lead !== undefined && lead >= BEAT_MARGIN ? 'good' : ''}`}>
                      {lead !== undefined ? signedPts(lead) : <span className="na">—</span>}
                    </td>
                    <td data-label="Capacité" className="num">
                      {r.capacityUsd !== undefined ? fmtDollars(r.capacityUsd, true) : <span className="na">—</span>}
                    </td>
                  </tr>
                  {open && (
                    <tr className="scan-detail">
                      <td colSpan={7}>
                        <Detail r={r} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            {pending &&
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
        <p className="muted">{started ? 'Aucune paire ne correspond à ces filtres.' : 'Lecture après celle du tableau au-dessus.'}</p>
      )}
      {listed.length > ROWS && (
        <div className="actions">
          <span className="muted small">
            {shown.length} paires sur {listed.length}.
          </span>
          <button className="btn small" onClick={() => setAll(!all)}>
            {all ? `Afficher les ${ROWS} premières` : 'Afficher toutes les paires'}
          </button>
        </div>
      )}
      <Fold title="Méthode" value="mêmes règles que le tableau, sources publiques des protocoles">
        <p className="muted small">
          Chaque paire est bouclée au levier qui donne le health factor visé avec la LTV de liquidation de la paire, plafonné à 95 % du levier que permet la LTV
          max, à 15x au plus, comme le tableau au-dessus. « Écart » = rendement du collatéral (taux de dépôt + rendement propre du token) moins coût de
          l’emprunt ; « Bonus » = récompenses de dépôt au levier et d’emprunt au levier moins un ; « Capacité » = ce qui reste empruntable divisé par le levier
          moins un. Le rendement propre d’un token (wstETH, sUSDe, sUSDai, kHYPE…) vient de la liste d’Euler (même réseau, sinon même symbole) ; sans source,
          l’étiquette « rendement du token non compté » le signale.
        </p>
        <p className="muted small">
          Sources : Euler v2 par son API publique (coffres visibles pour l’emprunt et collatéraux acceptés, LTV d’emprunt et de liquidation, campagnes Merkl) ;
          Fluid par son API (vaults simples à un collatéral et une dette, facteur de collatéral et seuil de liquidation, bonus) ; Silo v2 par son API, marchés
          de la liste blanche seulement ; Dolomite, HyperLend, HypurrFi et Kamino par l’API yields de DefiLlama, chaque collatéral avec chaque actif empruntable
          du même marché. DefiLlama ne donne qu’une LTV, prise aussi comme LTV de liquidation, et pas l’eMode : le levier y est un peu sous-estimé.
        </p>
        <p className="muted small">
          Taux variables du jour, sans l’effet du montant sur les taux, sans coûts d’entrée ni de sortie. Le filtre de réseau et de protocole du tableau ne
          s’applique pas ici ; le type de paire, la recherche, les APY négatifs et la capacité min. oui (une capacité inconnue ne masque pas la ligne).
        </p>
      </Fold>
    </Card>
  )
}
