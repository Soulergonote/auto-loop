/**
 * A12 « Meilleur mouvement » on an Aave v3 position card: every move the app can execute (another debt, collateral or
 * eMode, a refinance to Morpho Blue or Aave v4, back to the chosen health factor), ranked by what it earns over the
 * horizon once its estimated cost is paid. « Ouvrir » leads to the Boucle tab of the move, prefilled; that tab quotes
 * it for real before anything is signed. Morpho and v4 are only read once the fold is opened.
 */
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useGasPrice } from 'wagmi'
import { AAVE_V4_CHAINS, MORPHO_NETWORKS, v4NetOfSpoke, wrappedNative, type Market } from '../../config'
import { HORIZONS } from '../../domain/economics'
import { evaluateMove, gasUsd, rankMoves, swapCostUsd, type MoveResult } from '../../domain/bestMove'
import { morphoMarketsQuery } from '../../protocols/morpho/markets'
import { v4ReservesQuery } from '../../protocols/aavev4/reserves'
import type { Snapshot } from '../../protocols/aave/snapshot'
import { morphoCampaignsQuery, type Campaign } from '../../services/merkl'
import { aaveV4SpokeUrl, morphoMarketUrl } from '../../services/links'
import { ExtLink } from '../../ui/ExtLink'
import { Fold, Segmented } from '../../ui/primitives'
import { fmtDays, fmtDollars, fmtHf, fmtPct, fmtX } from '../../ui/format'
import { hfTone } from '../../ui/tone'
import { aaveMoves, earningOf, morphoRefinances, v4Refinances, type MoveCandidate, type MoveExcluded, type MoveKind, type MoveOpen } from './bestMoves'
import { summarizePosition, type Holding } from './positionSummary'

const HORIZON_KEY = 'auto-loop.best-move-horizon'
type Horizon = (typeof HORIZONS)[number]
/** lines shown before « Tout afficher » */
const SHOWN = 6

function loadHorizon(): Horizon {
  try {
    const v = Number(localStorage.getItem(HORIZON_KEY))
    return (HORIZONS as readonly number[]).includes(v) ? (v as Horizon) : 90
  } catch {
    return 90
  }
}
function saveHorizon(h: Horizon) {
  try {
    localStorage.setItem(HORIZON_KEY, String(h))
  } catch {
    // private window: the horizon lasts for this page only
  }
}

/** « Dette → USDT0 », « Morpho 91,5 % de LLTV »… */
export const MOVE_NAMES: Record<MoveKind, (label: string) => string> = {
  debt: (l) => `Dette → ${l}`,
  collateral: (l) => `Collatéral → ${l}`,
  emode: (l) => `eMode → ${l}`,
  leverage: (l) => `Levier → ${l}`,
  morpho: (l) => `Morpho · ${l}`,
  v4: (l) => `Aave v4 · ${l}`,
}
const moveName = (m: { kind: MoveKind; label: string }) => MOVE_NAMES[m.kind](m.label)

/** « liquidité insuffisante (3) · refusé par Aave (12) » */
export function excludedText(excluded: MoveExcluded[]): string {
  const counts = new Map<string, number>()
  for (const x of excluded) counts.set(x.reason, (counts.get(x.reason) ?? 0) + 1)
  return [...counts].map(([reason, n]) => `${reason} (${n})`).join(' · ')
}

/** « aussitôt », « 12 j », « jamais »; « — » for a move that earns the same (an eMode at the same leverage) */
export const paybackText = (r: Pick<MoveResult, 'paybackDays' | 'deltaApy'>) =>
  r.paybackDays <= 0
    ? 'aussitôt'
    : Number.isFinite(r.paybackDays)
      ? fmtDays(Math.max(1, Math.ceil(r.paybackDays)))
      : Math.abs(r.deltaApy) < 1e-6
        ? '—'
        : 'jamais'

/** « +412,30 $ », « −14,06 $ », « 0,00 $ » (never « −0,00 $ ») */
export function signedDollars(usd: number): string {
  const cents = Math.round(usd * 100) / 100
  return `${cents > 0 ? '+' : ''}${fmtDollars(cents === 0 ? 0 : cents)}`
}

type Ranked = MoveCandidate & { result: MoveResult; gasKnown: boolean }

export function BestMove({
  market,
  snapshot,
  holdings,
  healthFactor,
  eModeCategory,
  campaigns,
  correlated,
  hfTarget,
  onOpen,
}: {
  market: Market
  snapshot: Snapshot
  holdings: Holding[]
  healthFactor: number
  eModeCategory: number
  campaigns?: Campaign[]
  correlated: boolean
  hfTarget?: number
  onOpen: (open: MoveOpen) => void
}) {
  const chainId = market.chain.id
  const [opened, setOpened] = useState(false)
  const [all, setAll] = useState(false)
  const [horizon, setHorizonState] = useState<Horizon>(loadHorizon)
  const setHorizon = (h: Horizon) => {
    saveHorizon(h)
    setHorizonState(h)
  }
  // the other venues of the network, read only once the fold is open
  const morphoOn = opened && MORPHO_NETWORKS.some((n) => n.chain.id === chainId)
  const v4On = opened && AAVE_V4_CHAINS.includes(chainId)
  const morphoMarkets = useQuery({ ...morphoMarketsQuery(chainId), enabled: morphoOn })
  const morphoCampaigns = useQuery(morphoCampaignsQuery(chainId, morphoOn))
  const v4Reserves = useQuery({ ...v4ReservesQuery([chainId]), enabled: v4On })
  const gasPrice = useGasPrice({ chainId, query: { staleTime: 60_000 } })
  const native = wrappedNative(
    snapshot.reserves.map((r) => r.token),
    market.chain,
  )
  const nativeUsd = native && Number(snapshot.reserves.find((r) => r.token.address === native.address)?.price ?? 0n) / 1e8

  const { ranked, excluded, equityUsd } = useMemo(() => {
    const input = { snapshot, holdings, healthFactor, eModeCategory, campaigns, hfTarget, correlated, swaps: market.executorVersion !== 1 }
    const sets = [
      aaveMoves(input),
      morphoMarkets.data ? morphoRefinances(input, morphoMarkets.data, morphoCampaigns.data) : undefined,
      v4Reserves.data ? v4Refinances(input, v4Reserves.data, (id, spoke) => !!v4NetOfSpoke(id, spoke)) : undefined,
    ].filter((s) => !!s)
    const summary = summarizePosition(holdings, campaigns, healthFactor)
    const equityUsd = Number(summary.equityBase) / 1e8
    const now = earningOf(summary)
    const ranked: Ranked[] = rankMoves(
      sets
        .flatMap((s) => s.candidates)
        .map((c) => {
          const gas = gasUsd(c.gasUnits, gasPrice.data, nativeUsd)
          const cost = { swapUsd: c.swapKind ? swapCostUsd(c.swapKind, c.swappedUsd) : 0, premiumUsd: c.premiumUsd, gasUsd: gas }
          return { ...c, result: evaluateMove(equityUsd, now, c.after, cost, horizon), gasKnown: gas !== undefined }
        }),
    )
    return { ranked, excluded: sets.flatMap((s) => s.excluded), equityUsd }
  }, [
    snapshot,
    holdings,
    correlated,
    market.executorVersion,
    healthFactor,
    eModeCategory,
    campaigns,
    hfTarget,
    morphoMarkets.data,
    morphoCampaigns.data,
    v4Reserves.data,
    gasPrice.data,
    nativeUsd,
    horizon,
  ])

  const best = ranked[0]
  const worth = best && best.result.netUsd > 0
  const loading = (morphoOn && morphoMarkets.isPending) || (v4On && v4Reserves.isPending)
  const unreadable = [morphoOn && morphoMarkets.isError && 'Morpho', v4On && v4Reserves.isError && 'Aave v4'].filter(Boolean)
  const shown = all ? ranked : ranked.slice(0, SHOWN)
  const link = (o: MoveOpen) =>
    o.venue === 'morpho' ? morphoMarketUrl(chainId, o.market.id) : o.venue === 'v4' ? aaveV4SpokeUrl(o.chainId, o.spoke) : undefined

  return (
    <Fold
      title="Meilleur mouvement"
      value={
        worth
          ? `${moveName(best)} · ${signedDollars(best.result.netUsd)} sur ${fmtDays(horizon)}`
          : ranked.length
            ? 'Rien de mieux qu’aujourd’hui'
            : 'aucun mouvement possible'
      }
      onToggle={(open) => open && setOpened(true)}
    >
      <div className="best-move-head">
        <span className="muted small">Horizon</span>
        <Segmented
          value={String(horizon)}
          onChange={(v) => setHorizon(Number(v) as Horizon)}
          options={HORIZONS.map((h) => ({ value: String(h), label: fmtDays(h) }))}
        />
      </div>
      {ranked.length > 0 ? (
        <table className="reserves cards best-moves">
          <thead>
            <tr>
              <th>Mouvement</th>
              <th className="num">APY après</th>
              <th className="num">HF après</th>
              <th className="num">Coût estimé</th>
              <th className="num">Gain net</th>
              <th className="num">Rembourse en</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((m) => (
              <tr key={m.key}>
                <td className="lead">
                  {moveName(m)}
                  <ExtLink href={link(m.open)} title="Voir le marché" />
                </td>
                <td className="num" data-label="APY après">
                  {fmtPct(m.result.apy)}
                  <div className={`small ${m.result.deltaApy < 0 ? 'bad-text' : m.result.deltaApy > 0 ? 'good-text' : 'muted'}`}>
                    {m.result.deltaApy > 0 ? '+' : ''}
                    {fmtPct(Math.abs(m.result.deltaApy) < 5e-5 ? 0 : m.result.deltaApy)}
                  </div>
                  {/* a campaign ending within the horizon: what the move really earns on average over it */}
                  {Math.abs(m.result.apyOver - m.result.apy) >= 0.001 && (
                    <div className="muted small">
                      moy. {fmtDays(horizon)} {fmtPct(m.result.apyOver)}
                    </div>
                  )}
                </td>
                <td className={`num ${hfTone(m.healthFactor, correlated) ?? ''}`} data-label="HF après">
                  {fmtHf(m.healthFactor)}
                  {m.kind === 'leverage' && m.open.venue === 'aave' && m.open.leverage !== undefined && (
                    <div className="muted small">levier {fmtX(m.open.leverage)}</div>
                  )}
                </td>
                <td className="num" data-label="Coût estimé">
                  {fmtDollars(m.result.costUsd)}
                  {!m.gasKnown && <div className="muted small">+ gas</div>}
                </td>
                <td className={`num ${Math.round(m.result.netUsd * 100) < 0 ? 'bad' : ''}`} data-label={`Gain net ${fmtDays(horizon)}`}>
                  {signedDollars(m.result.netUsd)}
                </td>
                <td className="num" data-label="Rembourse en">
                  {paybackText(m.result)}
                </td>
                <td className="row-action">
                  <button className="btn small" onClick={() => onOpen(m.open)}>
                    Ouvrir
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">Aucun mouvement que l’app sait faire n’est possible sur cette position aujourd’hui.</p>
      )}
      {ranked.length > SHOWN && (
        <button className="btn small" onClick={() => setAll(!all)}>
          {all ? `Garder les ${SHOWN} meilleurs` : `Tout afficher (${ranked.length})`}
        </button>
      )}
      {loading && <p className="muted small">Lecture de Morpho et d’Aave v4 sur ce réseau…</p>}
      {unreadable.length > 0 && <p className="muted small">Illisible pour l’instant : {unreadable.join(', ')}.</p>}
      {excluded.length > 0 && <p className="muted small">Écartés : {excludedText(excluded)}.</p>}
      <p className="muted small">
        Gain net sur {fmtDays(horizon)} pour {fmtDollars(equityUsd)} de valeur nette, chaque bonus Merkl compté jusqu’à sa fin. Mêmes montants et même levier
        qu’aujourd’hui, sauf « Levier → », le retour au HF que propose aussi la carte (ta cible, ou la sécurité hors zone verte). Coûts estimés sans devis (swap
        au coût type de la paire, prime de flash loan au plus, gas du moment) : l’onglet ouvert refait le devis réel, rien ne se signe ici.
      </p>
    </Fold>
  )
}
