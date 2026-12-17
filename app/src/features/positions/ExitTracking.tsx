/**
 * A13 « Sortie suivie » on a position card: a tag when not all of it can go today, and a fold with the share
 * closable within 0.5 % of loss, the route, and its curve over 90 days (the browser's readings and the daily ones).
 * Shown only: no alert, no notification.
 */
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { EXIT_MAX_LOSS, EXIT_ROUNDS, exitTone } from '../../domain/exitDepth'
import { roundSignificant } from '../../domain/math'
import { exitKey, measureExit, type ExitTarget } from '../../services/exitDepth'
import { dailyPoints, exitRow, mergeExitPoints, withReading, type BrowserExits, type ExitPoint, type ExitsFile } from '../../services/exitHistory'
import { fmtDate, fmtPct } from '../../ui/format'
import { LineChart } from '../../ui/LineChart'
import { Fold, Tag } from '../../ui/primitives'

const STORE_KEY = 'auto-loop.exits'
/** a reading stays valid an hour: the page does not re-quote every aggregator at each visit */
const FRESH_MS = 60 * 60_000

function loadStore(): BrowserExits {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') as BrowserExits
  } catch {
    return {}
  }
}
function saveStore(s: BrowserExits) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s))
  } catch {
    // private window, or full: the reading is shown, not kept
  }
}

/** `exits.json` beside the site; none before the first daily reading or in a local build. */
const exitsFileQuery = {
  queryKey: ['exits-file'],
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<ExitsFile | null> => {
    const res = await fetch(`${import.meta.env.BASE_URL}exits.json`, { signal, cache: 'no-cache' })
    if (!res.ok) return null
    return (await res.json().catch(() => null)) as ExitsFile | null
  },
  staleTime: FRESH_MS,
  retry: false,
}

export type ExitTracking = ReturnType<typeof useExitTracking>

/** Measures the position's exit (once an hour), keeps the day's reading in the browser, merges it with the daily ones. */
export function useExitTracking(target: ExitTarget | undefined) {
  const key = target && exitKey(target)
  // the debt rounded to 2 digits: interest accruing does not start a new measurement
  const size = target ? roundSignificant(target.debtBase, 2).toString() : undefined
  const measure = useQuery({
    queryKey: ['exit', key, size, target?.taker, target?.hubs.map((h) => h.address).join()],
    queryFn: ({ signal }) => measureExit(target!, signal),
    enabled: !!target && target.debtBase > 0n,
    staleTime: FRESH_MS,
    gcTime: FRESH_MS,
    refetchOnWindowFocus: false,
    retry: false,
  })
  const file = useQuery(exitsFileQuery)
  const [store, setStore] = useState(loadStore)
  const { data, dataUpdatedAt } = measure
  useEffect(() => {
    if (!data || !key) return
    const next = withReading(loadStore(), exitRow(key, data), dataUpdatedAt)
    saveStore(next)
    setStore(next)
  }, [data, dataUpdatedAt, key])
  const history = useMemo(() => (key ? mergeExitPoints(store[key] ?? [], dailyPoints(file.data ?? undefined, key)) : []), [store, file.data, key])
  return { target, depth: data, pending: measure.isPending && measure.fetchStatus !== 'idle', error: measure.error, history, daily: !!file.data }
}

const share = (x: number) => fmtPct(x, 0)
/** a loss under 0.01 % (a stablecoin swap that gains a little) reads as none */
const lossText = (loss: number) => (loss < 0.0001 ? 'sans perte' : `en perdant ${fmtPct(loss, 2)}`)
/** a share of 0 means under the smallest size tried (1/16), not none at all */
const shareLabel = (x: number) => (x > 0 ? share(x) : `moins de ${share(1 / 2 ** EXIT_ROUNDS)}`)

/** The card's tag: only when part of the position cannot go today (or none of it). */
export function ExitTag({ exit }: { exit: ExitTracking }) {
  const d = exit.depth
  if (!d || d.share >= 1) return null
  return <Tag tone={d.share >= 0.5 ? 'warn' : 'bad'}>Sortie {shareLabel(d.share)}</Tag>
}

/** « Sortie suivie »: today's share, its route, the full exit's loss and the curve. */
export function ExitFold({ exit }: { exit: ExitTracking }) {
  const { depth: d, target: t } = exit
  if (!t || t.debtBase <= 0n) return null
  const limit = fmtPct(EXIT_MAX_LOSS, 1)
  const value = exit.pending ? (
    'mesure…'
  ) : !d ? (
    'non mesurée'
  ) : d.share >= 1 ? (
    <span className="good-text">100 % fermable aujourd’hui</span>
  ) : d.share > 0 ? (
    <span className={`${exitTone(d.share)}-text`}>au moins {share(d.share)} fermable</span>
  ) : (
    <span className="bad-text">{shareLabel(0)} fermable</span>
  )
  return (
    <Fold title="Sortie suivie" value={value}>
      {d && (
        <p className="small">
          {d.share >= 1 ? (
            <>
              Fermer toute la position aujourd’hui vend {t.collateral.symbol} contre {t.debt.symbol} {lossText(d.full.loss ?? 0)} au prix de l’oracle, via{' '}
              {d.full.route}.
            </>
          ) : d.share > 0 ? (
            <>
              Au moins {share(d.share)} de la position se ferme aujourd’hui en perdant au plus {limit} (via {d.at?.route}).{' '}
              {d.full.loss !== undefined
                ? `Tout fermer perdrait ${fmtPct(d.full.loss, 1)} (via ${d.full.route}).`
                : `Tout fermer : aucune route (${d.full.error ?? 'aucun devis'}).`}
            </>
          ) : (
            <>
              Pas même {share(1 / 2 ** EXIT_ROUNDS)} de la position ne se ferme aujourd’hui à moins de {limit} de perte
              {d.full.loss !== undefined ? ` : tout fermer perdrait ${fmtPct(d.full.loss, 1)} (via ${d.full.route}).` : ` (${d.full.error ?? 'aucun devis'}).`}
            </>
          )}
        </p>
      )}
      {!d && !exit.pending && (
        <p className="muted small">
          Mesure impossible pour l’instant{exit.error instanceof Error ? ` : ${exit.error.message}` : ''}. Elle sera refaite à la prochaine visite.
        </p>
      )}
      <ExitCurve points={exit.history} />
      <p className="muted small">
        Routes comparées, les mêmes que « Fermer » : agrégateurs en direct, GSM pour le GHO, Pendle pour un PT (vente, ou rachat à l’échéance) et 2 étapes par
        un stablecoin ou WETH. Part trouvée en coupant la sortie en deux 4 fois (à 1/16 près).{' '}
        {exit.daily
          ? 'Un point par jour : le relevé quotidien en ligne et celui de ce navigateur.'
          : 'Un point par jour où Positions est ouvert dans ce navigateur (pas de relevé quotidien en ligne pour cette adresse).'}
      </p>
    </Fold>
  )
}

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`)

function ExitCurve({ points }: { points: ExitPoint[] }) {
  if (points.length < 2) return <p className="muted small">La courbe apparaît à partir de deux jours relevés.</p>
  return (
    <LineChart
      points={points.map((p) => ({ t: dayMs(p.day), v: p.share }))}
      format={share}
      formatX={(t) => fmtDate(t / 1000)}
      tone={(v) => exitTone(v)}
      label="Part de la position fermable à moins de 0,5 % de perte, par jour"
      reference={{ value: 1, label: 'toute la position' }}
    />
  )
}
