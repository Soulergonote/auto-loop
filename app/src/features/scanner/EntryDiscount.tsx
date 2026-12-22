/**
 * A21: the Scanner's « décote » tag and its block in « Détail ». A correlated collateral the market prices under its
 * oracle is bought cheap by the loop: what that brings back at par, and how long past gaps took to close.
 */
import { useQuery } from '@tanstack/react-query'
import type { Address } from 'viem'
import { DEEP_DISCOUNT, annualised, entryDiscount, pastRecoveries, type EntryDiscount, type Recoveries } from '../../domain/discount'
import { despike, ratioPoints, type PricePoint } from '../../domain/riskSignals'
import { llamaQuotes, tokenKey, type TokenRef } from '../../services/yield/copies'
import { fmtDays, fmtDollars, fmtNum, fmtPct, fmtX } from '../../ui/format'
import { Tag } from '../../ui/primitives'

export type DiscountLine = {
  tokens: { chainId: number; collateral: Address; debt: Address }
  /** collateral price in debt units at the protocol's oracle; none where the Scanner does not read it (Morpho) */
  oracleRatio?: number
  leverage: number
  correlated: boolean
  /** a PT's climb to par is already its fixed yield */
  pt: boolean
}

export type LineDiscount = EntryDiscount & { marketRatio: number; oracleRatio: number; leverage: number; recoveries?: Recoveries }

/** Spot prices of the correlated pairs' tokens (DefiLlama), read again every 2 minutes like the Boucle's risk signals. */
export const useSpotPrices = (tokens: TokenRef[]) =>
  useQuery({
    queryKey: ['llama-spot-scan', tokens.map(tokenKey).sort()],
    queryFn: () => llamaQuotes(tokens),
    enabled: tokens.length > 0,
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 1,
  })

/** The line's entry discount today and the recoveries of its 90-day ratio; undefined without one worth showing. */
export function lineDiscount(
  l: DiscountLine,
  spot: Map<string, { price: number }> | undefined,
  charts: Map<string, PricePoint[]> | undefined,
): LineDiscount | undefined {
  if (!l.correlated || l.pt || !l.oracleRatio || !spot) return undefined
  const c = { chainId: l.tokens.chainId, address: l.tokens.collateral }
  const d = { chainId: l.tokens.chainId, address: l.tokens.debt }
  const pc = spot.get(tokenKey(c))?.price
  const pd = spot.get(tokenKey(d))?.price
  if (!pc || !pd) return undefined
  const marketRatio = pc / pd
  const entry = entryDiscount(l.oracleRatio, marketRatio, l.leverage)
  if (!entry) return undefined
  const a = charts?.get(tokenKey(c))
  const b = charts?.get(tokenKey(d))
  let recoveries: Recoveries | undefined
  if (a && b) {
    const pts = ratioPoints(a, b, 12 * 3600)
    const vs = despike(pts.map((p) => p.v))
    recoveries = pastRecoveries(
      pts.map((p, i) => ({ t: p.t, v: vs[i] })),
      entry.discount,
    )
  }
  return { ...entry, marketRatio, oracleRatio: l.oracleRatio, leverage: l.leverage, recoveries }
}

export function DiscountTag({ d }: { d: LineDiscount }) {
  const deep = d.discount >= DEEP_DISCOUNT
  return (
    <Tag tone={deep ? 'warn' : 'good'}>
      <span title={deep ? 'Décote forte : souvent un découplage plutôt qu’une occasion' : 'Le marché vend le collatéral sous le prix de l’oracle'}>
        décote −{fmtPct(d.discount)}
      </span>
    </Tag>
  )
}

/** « Détail »: the gap, the gain at par on the capital, the past recoveries and the yearly rate over that horizon. */
export function DiscountDetail({
  d,
  collateral,
  debt,
  amountUsd,
  days,
}: {
  d: LineDiscount
  collateral: string
  debt: string
  amountUsd?: number
  days: number
}) {
  const r = d.recoveries
  const horizon = r?.median
  const yearly = annualised(d.gain, horizon)
  const plus = (x: number) => `+${fmtPct(x)}`
  const leverage = d.leverage
  return (
    <div className="apy-detail entry-discount">
      <div className="apy-detail-title">Entrée sous l’oracle · levier {fmtX(leverage, true)}</div>
      <div className="contribs" role="table" aria-label="Entrée sous l’oracle">
        <div role="row">
          <span role="rowheader">
            Prix de {collateral} en {debt}
          </span>
          <span role="cell" className="num muted">
            {fmtNum(d.marketRatio)} / oracle {fmtNum(d.oracleRatio)}
          </span>
          <span role="cell" className="num">
            −{fmtPct(d.discount)}
          </span>
        </div>
        <div role="row">
          <span role="rowheader">Gain au retour au pair</span>
          <span role="cell" className="num muted">
            {fmtPct(d.upside)} × {fmtX(leverage, true)}
          </span>
          <span role="cell" className="num good">
            {plus(d.gain)}
          </span>
        </div>
        {d.gainHeld > 0 && (
          <div role="row">
            <span role="rowheader">Capital déjà en {collateral}</span>
            <span role="cell" className="num muted">
              {fmtPct(d.upside)} × {fmtX(leverage - 1, true)}
            </span>
            <span role="cell" className="num good">
              {plus(d.gainHeld)}
            </span>
          </div>
        )}
        {amountUsd !== undefined && (
          <div role="row">
            <span role="rowheader">Sur {fmtDollars(amountUsd, true)} de capital</span>
            <span role="cell" />
            <span role="cell" className="num good">
              {fmtDollars(amountUsd * d.gain, true)}
            </span>
          </div>
        )}
        <div role="row">
          <span role="rowheader">Retour au pair estimé</span>
          <span role="cell" className="num muted">
            {r === undefined ? '' : r.days.length ? `${r.days.length} décote${r.days.length > 1 ? 's' : ''} sur ${days} j` : ''}
          </span>
          <span role="cell" className="num">
            {horizon !== undefined ? fmtDays(horizon) : <span className="na">—</span>}
          </span>
        </div>
        {yearly !== undefined && (
          <div role="row" className="total">
            <span role="rowheader">Si retour en {fmtDays(horizon!)}, par an</span>
            <span role="cell" />
            <span role="cell" className="num good">
              {plus(yearly)}
            </span>
          </div>
        )}
      </div>
      <p className="muted small">
        {r === undefined
          ? `Historique de prix indisponible : délai de retour inconnu.`
          : r.ongoing !== undefined
            ? `Décote en cours depuis ${fmtDays(Math.max(1, r.ongoing))}${horizon === undefined ? `, aucun retour au pair de cette taille sur ${days} j` : ''}.`
            : horizon === undefined
              ? `Le ratio de prix n’est jamais descendu de ${fmtPct(d.discount)} sous son plus haut sur ${days} j : décote durable plutôt que passagère, délai de retour inconnu.`
              : `Délai médian des décotes au moins aussi fortes sur ${days} j ; « par an » s’ajoute à l’APY net.`}{' '}
        Prix de marché DefiLlama : le devis de la Boucle fait foi. Une décote qui dure ou se creuse se perd à la sortie.
      </p>
      {d.discount >= DEEP_DISCOUNT && (
        <p className="small warn-text">Décote forte : plus souvent un découplage qu’une occasion. Vérifier la cause avant d’entrer.</p>
      )}
    </div>
  )
}
