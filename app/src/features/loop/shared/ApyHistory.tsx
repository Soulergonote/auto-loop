import { useState } from 'react'
import {
  HISTORY_WINDOWS,
  apyRegime,
  dailyExtra,
  lastDays,
  loopApyHistory,
  loopNativeByDay,
  seriesStats,
  type HistoryWindow,
  type RatePoint,
} from '../../../domain/apyHistory'
import type { Address } from 'viem'
import type { NativeYield } from '../../../services/yield/nativeYield'
import { homeKey, useTokenYieldHistory, type TokenYieldHistory, type YieldHistoryInput, type YieldHistorySource } from '../../../services/yield/yieldHistory'
import { LineChart } from '../../../ui/LineChart'
import { Fold, Segmented, Skel } from '../../../ui/primitives'
import { fmtDate, fmtPct, fmtX } from '../../../ui/format'
import { apyTone } from '../../../ui/tone'
import { Backtest, type ReplayPair } from './Backtest'

/** A token of the loop whose own yield has a daily history to read (A4); `homeKey` names it in the home history. */
export type HistoryToken = { symbol: string; input: YieldHistoryInput; homeKey: string }

/** An Aave reserve's token for the history (A4): its CAPO adapter is found through the market's pool. */
export const historyToken = (
  market: { chain: { id: number }; pool: Address },
  token: { address: Address; symbol: string },
  current: NativeYield,
): HistoryToken => ({
  symbol: token.symbol,
  input: { chainId: market.chain.id, token: token.address, current, pool: market.pool },
  homeKey: homeKey.aave(market.chain.id, token.address),
})

const SOURCE_TEXT: Record<YieldHistorySource, string> = { onchain: 'on-chain', pendle: 'API Pendle', home: 'historique maison' }
const sourcesText = (hs: (TokenYieldHistory | undefined)[]) => [...new Set(hs.flatMap((h) => h?.sources ?? []))].map((s) => SOURCE_TEXT[s]).join(', ')

type Props = {
  /** daily borrow rate of the debt */
  borrow?: RatePoint[]
  /** daily lending rate of the collateral; undefined when it earns none (Morpho) */
  supply?: RatePoint[]
  leverage: number
  /** token yield and Merkl of the loop, already levered, at today's level */
  extra: number
  /** A4: the collateral (and the debt) earning a yield of its own, whose history replaces today's level day by day */
  tokens?: { collateral?: HistoryToken; debt?: HistoryToken }
  pending: boolean
  /** where the rates come from, for the note */
  source: string
  /** the pair, to replay the loop over 90 days (A1) */
  replay?: ReplayPair
}

const fmtDay = (t: number) => fmtDate(t / 1000)

/**
 * 30 or 90-day history of the loop's net APY at today's leverage (I3): tells a two-day spike from a regime. Nothing
 * when the source has no history for the pair (SparkLend, a market the API does not follow).
 */
export function ApyHistory({ borrow, supply, leverage, extra, tokens, pending, source, replay }: Props) {
  const [window, setWindow] = useState<HistoryWindow>(30)
  const coll = useTokenYieldHistory(tokens?.collateral?.input, tokens?.collateral?.homeKey)
  const debt = useTokenYieldHistory(tokens?.debt?.input, tokens?.debt?.homeKey)
  if (pending)
    return (
      <Fold title="Historique" value={<Skel w={10} />}>
        <Skel w={20} />
      </Fold>
    )
  if (!borrow?.length || !Number.isFinite(leverage)) return null
  const today = (t?: HistoryToken) => (t?.input.current?.source === 'pt' ? 0 : (t?.input.current?.apy ?? 0))
  const native = loopNativeByDay(
    leverage,
    { today: today(tokens?.collateral), history: coll.history?.points },
    { today: today(tokens?.debt), history: debt.history?.points },
  )
  const todayNative = today(tokens?.collateral) * leverage - today(tokens?.debt) * (leverage - 1)
  const read = !!(coll.history || debt.history)
  const all = loopApyHistory(borrow, supply, leverage, read ? dailyExtra(extra, todayNative, native) : extra)
  const points = lastDays(all, window)
  const stats = seriesStats(points)
  const month = seriesStats(lastDays(all, 30))
  if (!stats || !month || points.length < 2) return null
  const regime = apyRegime(month)
  return (
    <Fold
      title="Historique"
      value={
        <>
          moyenne 30 j <span className={apyTone(month.average)}>{fmtPct(month.average)}</span>
          {regime === 'spike' ? ' · pic du jour' : regime === 'dip' ? ' · creux du jour' : ''}
        </>
      }
    >
      <div className="linechart-range">
        <Segmented
          value={String(window) as `${HistoryWindow}`}
          options={HISTORY_WINDOWS.map((w) => ({ value: String(w) as `${HistoryWindow}`, label: `${w} j` }))}
          onChange={(v) => setWindow(Number(v) as HistoryWindow)}
        />
      </div>
      <LineChart
        points={points}
        format={(v) => fmtPct(v, 1)}
        formatX={fmtDay}
        tone={apyTone}
        label={`APY net de la boucle à ${fmtX(leverage)}, par jour, sur ${window} jours`}
        reference={{ value: stats.average, label: `moyenne ${fmtPct(stats.average, 1)}` }}
      />
      <p className="small">
        Sur {stats.days} j : moyenne <span className={apyTone(stats.average)}>{fmtPct(stats.average)}</span>, plus bas{' '}
        <span className={apyTone(stats.min.v)}>{fmtPct(stats.min.v)}</span> ({fmtDay(stats.min.t)}), plus haut{' '}
        <span className={apyTone(stats.max.v)}>{fmtPct(stats.max.v)}</span> ({fmtDay(stats.max.t)}).
        {regime === 'spike' && <> L’APY du jour dépasse nettement sa moyenne sur 30 jours : c’est un pic, pas un régime.</>}
        {regime === 'dip' && <> L’APY du jour est nettement sous sa moyenne sur 30 jours.</>}
      </p>
      {coll.history && tokens?.collateral && <TokenLine token={tokens.collateral} history={coll.history} window={window} />}
      {debt.history && tokens?.debt && <TokenLine token={tokens.debt} history={debt.history} window={window} />}
      <p className="small muted">
        Taux de chaque jour ({source}) au levier de la boucle ({fmtX(leverage)}).
        {read ? (
          <TokenNote points={points} known={native.known} histories={[coll.history, debt.history]} merkl={extra - todayNative !== 0} />
        ) : coll.pending || debt.pending ? (
          ' Rendement du token compté à son niveau du jour, le temps de lire son historique…'
        ) : (
          extra !== 0 && ' Rendement du token et Merkl comptés à leur niveau du jour : leur historique n’est pas lu.'
        )}
      </p>
      {replay && <Backtest pair={replay} borrow={borrow} supply={supply} leverage={leverage} />}
    </Fold>
  )
}

/** Where the token yield of each day comes from, and on how many of the shown days (A4). */
function TokenNote({
  points,
  known,
  histories,
  merkl,
}: {
  points: RatePoint[]
  known: (t: number) => boolean
  histories: (TokenYieldHistory | undefined)[]
  merkl: boolean
}) {
  const n = points.filter((p) => known(p.t)).length
  return (
    <>
      {' '}
      Rendement du token de chaque jour ({sourcesText(histories)}){n < points.length ? `, sur ${n} des ${points.length} jours ; niveau du jour avant` : ''}.
      {merkl && ' Merkl compté à son niveau du jour : son historique n’est pas lu.'}
    </>
  )
}

/** The token's own yield over the window: average and extremes, next to today's figure (A4). */
function TokenLine({ token, history, window }: { token: HistoryToken; history: TokenYieldHistory; window: HistoryWindow }) {
  const s = seriesStats(lastDays(history.points, window))
  const now = token.input.current?.apy
  if (!s || s.days < 2) return null
  return (
    <p className="small">
      Rendement propre de {token.symbol} sur {s.days} j : moyenne {fmtPct(s.average)}, de {fmtPct(s.min.v)} ({fmtDay(s.min.t)}) à {fmtPct(s.max.v)} (
      {fmtDay(s.max.t)}){now !== undefined && <>, aujourd’hui {fmtPct(now)}</>}.
    </p>
  )
}
