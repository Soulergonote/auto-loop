/**
 * A18 « Plan »: for an amount in dollars, the split between stable loops, PTs, savings tokens and plain lending that
 * earns the most over the horizon (domain/allocation.ts on the candidates of candidates.ts), as a list of orders to
 * pass one by one. Read-only: a loop opens in the Boucle with its amount and leverage, the others link to where they
 * are done.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { allocate, type Unplaced } from '../../domain/allocation'
import { fmtDate, fmtDays, fmtDollars, fmtMaturity, fmtPct, fmtX } from '../../ui/format'
import { Card, Metric, Notice, Segmented, Skel, Tag, useSlow } from '../../ui/primitives'
import { ExtLink } from '../../ui/ExtLink'
import { Logo, Place } from '../../ui/Logo'
import { Picker } from '../../ui/Picker'
import { Shares } from '../../ui/Shares'
import { useDebounced } from '../../ui/useDebounced'
import type { MorphoMarket } from '../../protocols/morpho/markets'
import type { Pick } from '../scanner/Scanner'
import type { MorphoTab } from '../loop/morpho/MorphoView'
import type { V4Seed } from '../loop/aavev4/V4View'
import { SCAN_HFS } from '../scanner/prefs'
import { parseAmountUsd, tokensForUsd } from '../scanner/sizing'
import { sourceStatus } from '../scanner/sources'
import { SCANNABLE, SCANNABLE_MORPHO } from '../scanner/snapshotPlan'
import { useScanSources } from '../scanner/useScanSources'
import { networkName } from '../../config'
import { planCandidates, type PlanCandidate } from './candidates'
import { PLAN_CAPS, PLAN_HORIZONS, PLAN_LIQUID, clearDone, loadDone, loadPlan, savePlan, toggleDone, type PlanPrefs } from './prefs'

const KIND_LABEL: Record<PlanCandidate['kind'], string> = { loop: 'Boucle', pt: 'PT', savings: 'Épargne', lending: 'Prêt' }

const UNPLACED_TEXT: Record<Unplaced['reason'], string> = {
  noLiquid: 'gardé en portefeuille : aucun prêt retirable tout de suite pour la part liquide',
  full: 'capacités des marchés ou plafond par stable atteints',
  unprofitable: 'plus aucune ligne ne rapporte sur cet horizon',
}

/** every network the Scanner reads, once per chain */
const NETWORKS = (() => {
  const all = [
    ...SCANNABLE.map((m) => ({ chainId: m.chain.id, label: networkName(m.label) })),
    ...SCANNABLE_MORPHO.map((n) => ({ chainId: n.chain.id, label: n.label })),
  ]
  return all.filter((n, i) => all.findIndex((x) => x.chainId === n.chainId) === i)
})()

export function Plan({
  onPick,
  onPickMorpho,
  onPickV4,
}: {
  onPick: (p: Pick) => void
  onPickMorpho: (m: MorphoMarket, tab?: MorphoTab, leverage?: number, opts?: { amount?: string }) => void
  onPickV4: (p: Omit<V4Seed, 'nonce'>) => void
}) {
  const [prefs, setPrefs] = useState<PlanPrefs>(loadPlan)
  useEffect(() => savePlan(prefs), [prefs])
  const set =
    <K extends keyof PlanPrefs>(key: K) =>
    (value: PlanPrefs[K]) =>
      setPrefs((p) => ({ ...p, [key]: value }))
  const amountUsd = useDebounced(parseAmountUsd(prefs.amount), 400)
  const chain = NETWORKS.some((n) => n.chainId === prefs.scope) ? prefs.scope : 'all'
  const src = useScanSources('all', chain)
  const { loading, failed, merklFailed, retry, progress } = src.reading
  const slow = useSlow(loading > 0)
  const targetHf = Number(prefs.hf)
  const horizonDays = Number(prefs.horizon)

  const { snapshotData, chainIds, merklData, morphoNets, morphoListData, morphoPts, morphoMerklData, v4Data, depths } = src
  const candidates = useMemo(
    () =>
      amountUsd !== undefined
        ? planCandidates(
            { snapshotData, chainIds, merklData, morphoNets, morphoListData, morphoPts, morphoMerklData, v4Data, depths },
            { amountUsd, targetHf, horizonDays },
          )
        : [],
    [snapshotData, chainIds, merklData, morphoNets, morphoListData, morphoPts, morphoMerklData, v4Data, depths, amountUsd, targetHf, horizonDays],
  )
  const plan = useMemo(
    () =>
      amountUsd !== undefined
        ? allocate(candidates, { amountUsd, liquidShare: Number(prefs.liquid) / 100, familyCap: Number(prefs.cap) / 100, horizonDays })
        : undefined,
    [candidates, amountUsd, prefs.liquid, prefs.cap, horizonDays],
  )

  // orders ticked as done, kept while they stay in the plan
  const [done, setDone] = useState(loadDone)
  const keys = plan?.lines.map((l) => l.candidate.key) ?? []
  const flip = (key: string) => setDone((d) => toggleDone(d, key, keys))

  // the parent's handlers are new at every render: the rows call the latest ones
  const picks = useRef({ onPick, onPickMorpho, onPickV4 })
  useEffect(() => {
    picks.current = { onPick, onPickMorpho, onPickV4 }
  })
  const openLoop = (c: PlanCandidate, usd: number) => {
    const o = c.open
    if (!o) return
    if (o.protocol === 'aave')
      picks.current.onPick({
        marketId: o.marketId,
        collateral: o.collateral,
        debt: o.debt,
        emode: o.emode,
        leverage: o.leverage,
        amount: tokensForUsd(usd, o.price),
      })
    else if (o.protocol === 'morpho')
      picks.current.onPickMorpho(o.market, 'open', o.leverage, { amount: tokensForUsd(usd, BigInt(Math.round(o.market.collateralUsd * 1e8))) })
    else
      picks.current.onPickV4({
        chainId: o.chainId,
        spoke: o.spoke,
        collateralId: o.collateralId,
        debtId: o.debtId,
        tab: 'open',
        leverage: o.leverage,
        amount: tokensForUsd(usd, o.price),
      })
  }

  const status = sourceStatus({
    snapshot: src.reading.snapshot,
    networks: progress,
    readAt: src.reading.readAt,
    silent: [src.reading.pendleFailed && 'Pendle', src.reading.v4Failed && 'Aave v4'],
  })
  const unplacedUsd = plan?.unplaced.reduce((s, u) => s + u.usd, 0) ?? 0

  return (
    <>
      <Card title="Plan d’allocation">
        <p className="muted">
          Pour un montant en dollars, la répartition qui rapporte le plus sur l’horizon entre boucles stables, PT, épargne et prêt simple, avec un plafond par
          émetteur et une part retirable tout de suite. Rien n’est signé ici : chaque boucle s’ouvre dans la Boucle, déjà remplie.
        </p>
        <div className="scan-inputs">
          <input
            type="text"
            inputMode="decimal"
            className="scan-amount"
            aria-label="Montant à placer en dollars"
            placeholder="Montant en $ (ex. 250k)"
            value={prefs.amount}
            onChange={(e) => set('amount')(e.target.value)}
          />
        </div>
        <div className="scan-filters">
          <Picker
            label="Réseau"
            value={String(chain)}
            onChange={(v) => set('scope')(v === 'all' ? 'all' : Number(v))}
            options={[
              { value: 'all', label: 'Tous les réseaux' },
              ...NETWORKS.map((n) => ({ value: String(n.chainId), label: n.label, icon: <Logo name={n.label} /> })),
            ]}
          />
          <div className="field">
            <span>Part liquide</span>
            <Segmented value={prefs.liquid} onChange={set('liquid')} options={PLAN_LIQUID.map((v) => ({ value: v, label: `${v} %` }))} />
          </div>
          <div className="field">
            <span>Plafond par stable</span>
            <Segmented value={prefs.cap} onChange={set('cap')} options={PLAN_CAPS.map((v) => ({ value: v, label: v === '100' ? 'Aucun' : `${v} %` }))} />
          </div>
          <div className="field">
            <span>Horizon</span>
            <Segmented
              value={prefs.horizon}
              onChange={set('horizon')}
              options={PLAN_HORIZONS.map((v) => ({ value: v, label: v === '365' ? '1 an' : `${v} j` }))}
            />
          </div>
          <div className="field">
            <span>Health factor des boucles</span>
            <Segmented value={prefs.hf} onChange={set('hf')} options={SCAN_HFS.map((h) => ({ value: h, label: h }))} />
          </div>
        </div>
      </Card>

      {amountUsd === undefined ? (
        <Card>
          <p className="muted">Saisir un montant pour obtenir un plan.</p>
        </Card>
      ) : (
        <Card title={`Plan pour ${fmtDollars(amountUsd, true)}`} aside={status && <span className="scan-status">{status}</span>}>
          {failed.length > 0 && loading === 0 && (
            <Notice>
              <span>Illisible depuis ce navigateur : {failed.join(', ')}. Le plan se fait sans ces marchés.</span>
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
          {merklFailed.length > 0 && <Notice>Merkl indisponible pour {merklFailed.map(src.reading.chainLabel).join(', ')} : bonus non comptés là-bas.</Notice>}
          {loading > 0 && (
            <p className="scan-progress small" aria-live="polite">
              Plan provisoire, en attendant :{' '}
              {progress
                .filter((n) => n.state !== 'read')
                .map((n, i) => (
                  <Fragment key={n.label}>
                    {i > 0 && ' · '}
                    <span className={n.state === 'failed' ? 'warn-text' : 'muted'}>{n.label}</span>
                  </Fragment>
                ))}
            </p>
          )}
          {plan && (
            <div className="metrics">
              <Metric
                label="APY du plan"
                value={plan.lines.length > 0 || loading === 0 ? fmtPct(plan.apy) : undefined}
                tone={plan.apy > 0 ? 'good' : undefined}
                sub="sur tout le montant"
              />
              <Metric
                label="Gain sur un an"
                value={plan.lines.length > 0 || loading === 0 ? fmtDollars(plan.gainYearUsd, true) : undefined}
                sub="aux taux du jour"
              />
              <Metric
                label="Coûts estimés"
                value={plan.lines.length > 0 || loading === 0 ? fmtDollars(plan.costUsd, true) : undefined}
                sub={plan.paybackDays !== undefined ? `remboursés en ${fmtDays(Math.max(1, Math.ceil(plan.paybackDays)))}` : 'entrée et sortie'}
              />
              <Metric
                label="Non placé"
                value={plan.lines.length > 0 || loading === 0 ? (unplacedUsd > 0 ? fmtDollars(unplacedUsd, true) : '0 $') : undefined}
                tone={unplacedUsd > 0 ? 'warn' : undefined}
                sub={unplacedUsd > 0 ? fmtPct(unplacedUsd / amountUsd, 0) + ' du montant' : 'tout est placé'}
              />
            </div>
          )}
          {plan && plan.exposure.length > 0 && (
            <div className="split-grid">
              <Shares title="Par émetteur" shares={plan.exposure.map((e) => ({ label: e.family, usd: e.usd, share: e.share }))} cap={Number(prefs.cap) / 100} />
            </div>
          )}
          {plan && plan.lines.length > 0 ? (
            <table className="reserves scan cards plan">
              <thead>
                <tr>
                  <th>Ordre</th>
                  <th className="num">Montant</th>
                  <th className="num">APY</th>
                  <th className="num">Gain / an</th>
                  <th className="num detail">Coût</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {plan.lines.map((l, i) => {
                  const c = l.candidate
                  const isDone = done.includes(c.key)
                  return (
                    <tr key={c.key} className={isDone ? 'dim' : undefined}>
                      <td className="lead">
                        <label className="plan-order">
                          <input type="checkbox" checked={isDone} onChange={() => flip(c.key)} aria-label={`Ordre ${i + 1} fait`} />
                          <b className="scan-pair">
                            {i + 1}. {c.label}
                          </b>
                        </label>
                        <div className="tags">
                          <Tag>{KIND_LABEL[c.kind]}</Tag>
                          <span className="scan-place">
                            <Place text={c.place} />
                          </span>
                          {c.leverage !== undefined && <Tag>levier {fmtX(c.leverage, true)}</Tag>}
                          {c.maturity !== undefined && <Tag>échéance {fmtMaturity(c.maturity)}</Tag>}
                          {c.notes.map((n) => (
                            <Tag key={n}>{n}</Tag>
                          ))}
                          {c.rewardsEnd !== undefined && <Tag>bonus jusqu’au {fmtDate(c.rewardsEnd)}</Tag>}
                          {l.liquidUsd > 0 && <Tag tone="good">liquide {fmtDollars(l.liquidUsd, true)}</Tag>}
                        </div>
                      </td>
                      <td data-label="Montant" className="num">
                        <strong>{fmtDollars(l.usd, true)}</strong>
                        <div className="muted small">{fmtPct(l.usd / amountUsd, 0)}</div>
                      </td>
                      <td data-label="APY" className={`num ${l.apy < 0 ? 'bad' : 'good'}`}>
                        <strong>{fmtPct(l.apy)}</strong>
                        {Math.abs(c.apyToday - l.apy) >= 0.001 && (
                          <div className="muted small" title="APY avant l’effet de ce montant sur les taux">
                            avant : {fmtPct(c.apyToday)}
                          </div>
                        )}
                      </td>
                      <td data-label="Gain / an" className="num">
                        {fmtDollars(l.gainYearUsd, true)}
                      </td>
                      <td data-label="Coût" className="num detail">
                        {l.costUsd > 0 ? fmtDollars(l.costUsd, true) : <span className="na">—</span>}
                      </td>
                      <td className="row-action">
                        {c.open ? (
                          <button className="btn small" onClick={() => openLoop(c, l.usd)}>
                            Ouvrir dans la Boucle
                          </button>
                        ) : c.url ? (
                          <span className="plan-link">
                            {c.kind === 'pt' ? 'Acheter sur Pendle' : 'Déposer sur Aave'}
                            <ExtLink href={c.url} title={c.kind === 'pt' ? 'Marché du PT sur Pendle' : 'Marché sur Aave'} />
                          </span>
                        ) : (
                          <span className="muted small">par swap ou chez l’émetteur</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : loading > 0 ? (
            <p>
              <Skel w={16} />
            </p>
          ) : (
            <p className="muted">Aucun placement ne rapporte sur cet horizon avec ces réglages.</p>
          )}
          {plan?.unplaced.map((u) => (
            <p key={u.reason} className="muted small scan-status">
              {fmtDollars(u.usd, true)} non placés : {UNPLACED_TEXT[u.reason]}.
            </p>
          ))}
          <p className="muted small scan-status">
            Taux variables du jour, coûts estimés sans devis (glissement par défaut de la paire). Les bonus Merkl datés comptent jusqu’à leur fin, un PT jusqu’à
            son échéance. Pas de coffres Morpho dans ce plan. Vérifier chaque boucle dans la Boucle avant de signer.
            {done.length > 0 && (
              <>
                {' '}
                <button className="link" onClick={() => setDone(() => (clearDone(), []))}>
                  Décocher tous les ordres
                </button>
              </>
            )}
          </p>
        </Card>
      )}
    </>
  )
}
