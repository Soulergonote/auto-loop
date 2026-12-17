import { useMemo } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import type { Address } from 'viem'
import { NO_SIMULATION, networkName, type Market } from '../../config'
import type { Campaign } from '../../services/merkl'
import type { RiskChange } from '../../protocols/aave/changes'
import { proposalTitleQuery, proposalsQuery, upcomingQuery } from '../../protocols/aave/changesRead'
import { replayQuery } from '../../protocols/aave/changesSimulate'
import { ExtLink } from '../../ui/ExtLink'
import { fmtDate, fmtPct } from '../../ui/format'
import { Fold, Notice } from '../../ui/primitives'
import { changeEffect, hfMove, type ChangeEffect } from './upcomingEffect'
import type { Holding } from './positionSummary'

export type UpcomingRow = { change: RiskChange; effect?: ChangeEffect; failed?: boolean }

export type UpcomingState = {
  /** every change still to come on the network, with its effect on the position once replayed */
  rows: UpcomingRow[]
  /** the first change that touches the position, for the collapsed card */
  first?: UpcomingRow
  loading: boolean
  /** why nothing could be replayed, when so */
  noReplay?: string
  /** sources that could not be read */
  failed: string[]
  ungoverned: boolean
}

/** The Aave changes still to come on a market and what each does to a position (A14). */
export function useUpcomingChanges(
  market: Market,
  user: Address,
  holdings: Holding[],
  eModeCategory: number,
  emodeLabel: string | undefined,
  campaigns: Campaign[] | undefined,
): UpcomingState {
  const proposals = useQuery(proposalsQuery())
  // without the proposals (Ethereum unreachable), queued payloads, Edge and the Risk Council still count
  const upcoming = useQuery(upcomingQuery(market, proposals.data ?? (proposals.isError ? [] : undefined)))
  const simulable = !NO_SIMULATION.has(market.chain.id)
  const assets = useMemo(() => holdings.map((h) => h.reserve.token.address), [holdings])
  const replay = useQuery({
    ...replayQuery(market, user, { assets, eModeCategory }, upcoming.data?.changes),
    enabled: simulable && !!upcoming.data?.changes.length,
  })
  return useMemo(() => {
    const changes = upcoming.data?.changes ?? []
    const steps = replay.data?.steps
    const rows: UpcomingRow[] = changes.map((change, i) => {
      const step = steps?.[i]
      if (!step || !replay.data) return { change }
      const prev = i === 0 ? replay.data.before : steps[i - 1].after
      return { change, effect: changeEffect(prev, step.after, holdings, { emodeLabel, campaigns }), failed: !step.ok }
    })
    const noReplay = !simulable
      ? `le RPC public de ${networkName(market.label)} ne sait pas rejouer une transaction (eth_simulateV1)`
      : replay.isError
        ? 'la simulation a échoué'
        : undefined
    return {
      rows,
      first: rows.find((r) => r.effect?.touches),
      loading: proposals.isPending || upcoming.isPending || (simulable && changes.length > 0 && replay.isPending),
      noReplay,
      failed: [...(proposals.isError ? ['propositions'] : []), ...(upcoming.isError ? ['changements'] : []), ...(upcoming.data?.failed ?? [])],
      ungoverned: !!upcoming.data?.ungoverned,
    }
  }, [
    upcoming.data,
    upcoming.isPending,
    upcoming.isError,
    replay.data,
    replay.isPending,
    replay.isError,
    proposals.isPending,
    proposals.isError,
    holdings,
    emodeLabel,
    campaigns,
    simulable,
    market.label,
  ])
}

/** When a change happens, in words: « le 17 déc. à 18:51 », « vote jusqu’au 18 déc. », « en attente de signatures (1/2) ». */
export function changeWhen(c: RiskChange, nowSeconds = Date.now() / 1000): string {
  const hour = (s: number) => new Date(s * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  switch (c.status) {
    case 'queued':
      return c.at! <= nowSeconds ? 'exécutable dès maintenant' : `le ${fmtDate(c.at!)} à ${hour(c.at!)}`
    case 'voting':
      return c.at ? `en vote jusqu’au ${fmtDate(c.at)}` : 'vote pas encore ouvert'
    case 'voted':
      return 'vote passé, en route vers le réseau'
    case 'pending':
      return 'en cours d’application'
    case 'signing':
      return `en attente de signatures (${c.detail})`
  }
}

/** Short label for the collapsed card: « Aave change le 17 déc. », « Aave : changement en vote »… */
export function changeTag(c: RiskChange): string {
  if (c.status === 'queued' && c.at) return `Aave change le ${fmtDate(c.at)}`
  if (c.status === 'voting') return 'Aave : changement en vote'
  if (c.status === 'voted') return 'Aave : changement voté'
  return 'Aave : changement imminent'
}

const SOURCE: Record<RiskChange['source'], string> = { governance: 'Gouvernance', edge: 'Edge', council: 'Risk Council' }

/** The fold of a position card: the changes that touch the position, the others counted. */
export function UpcomingChanges({ state, network }: { state: UpcomingState; network: string }) {
  const { rows, loading, noReplay, failed, ungoverned } = state
  const proposals = useQuery(proposalsQuery())
  // titles of the proposals behind the payloads shown (IPFS)
  const ids = [...new Set(rows.map((r) => r.change.proposal).filter((x): x is number => x !== undefined))]
  const titles = useQueries({ queries: ids.map((id) => proposalTitleQuery(proposals.data?.find((p) => p.id === id))) })
  const titleOf = (c: RiskChange) => (c.proposal !== undefined ? titles[ids.indexOf(c.proposal)]?.data : undefined) ?? c.title
  if (ungoverned) return null
  // replayed: only what touches the position; not replayed: everything, as we cannot tell
  const shown = noReplay ? rows : rows.filter((r) => !r.effect || r.effect.touches || r.failed)
  const others = rows.length - shown.length
  const value = loading
    ? 'lecture…'
    : rows.length === 0
      ? 'aucun'
      : noReplay
        ? `${rows.length} sur ${network}, effet non calculé`
        : shown.length === 0
          ? `${rows.length} sur ${network}, sans effet ici`
          : `${shown.length} touche${shown.length > 1 ? 'nt' : ''} cette position`
  return (
    <Fold title="Changements Aave à venir" value={value} open={!!state.first?.effect?.liquidates}>
      {failed.length > 0 && <p className="muted small">Non lu : {failed.join(', ')}.</p>}
      {noReplay && rows.length > 0 && <p className="muted small">Effet sur la position non calculé : {noReplay}.</p>}
      {shown.length > 0 && (
        <ul className="changes">
          {shown.map(({ change: c, effect: e, failed: f }) => (
            <li key={c.key}>
              <div>
                <b>{changeWhen(c)}</b> · {SOURCE[c.source]} ·{' '}
                <ExtLink href={c.link} title={`Proposition ${c.proposal} sur vote.onaave.com`}>
                  {titleOf(c)}
                </ExtLink>
              </div>
              {f && <p className="muted small">Simulation en échec : effet incertain.</p>}
              {e && e.lines.length > 0 && (
                <ul className="change-lines">
                  {e.lines.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              )}
              {e && (
                <div className={`small ${e.liquidates ? 'bad-text' : ''}`}>
                  FS {hfMove(e)} · APY net {fmtPct(e.apyBefore)} → {fmtPct(e.apyAfter)}
                </div>
              )}
              {e?.liquidates && <Notice tone="bad">Après ce changement, la position serait liquidable : réduire le levier avant.</Notice>}
            </li>
          ))}
        </ul>
      )}
      {others > 0 && (
        <p className="muted small">
          {others} autre{others > 1 ? 's' : ''} changement{others > 1 ? 's' : ''} sur {network}, sans effet sur cette position.
        </p>
      )}
      <p className="muted small">
        Rejoués en simulation sur l’état actuel du réseau (rien n’est signé) : payloads de gouvernance en file ou en vote, mises à jour Edge et transactions du
        Risk Council en attente.
      </p>
    </Fold>
  )
}
