/**
 * The Plan's settings (A18) and the orders ticked as done, kept in this browser. Storage can be missing or hold
 * anything: every read is checked and falls back to the default.
 */
import { SCAN_HFS, loadScanner, readJson, writeJson } from '../scanner/prefs'

export const PLAN_LIQUID = ['0', '10', '20', '30'] as const
export const PLAN_CAPS = ['25', '33', '50', '100'] as const
export const PLAN_HORIZONS = ['30', '90', '180', '365'] as const

export type PlanPrefs = {
  /** the amount as typed (« 250k ») */
  amount: string
  /** share kept withdrawable, percent */
  liquid: (typeof PLAN_LIQUID)[number]
  /** most on one issuer, percent */
  cap: (typeof PLAN_CAPS)[number]
  /** days */
  horizon: (typeof PLAN_HORIZONS)[number]
  hf: (typeof SCAN_HFS)[number]
  /** chain id, or all networks */
  scope: number | 'all'
}

const KEY = 'auto-loop.plan'
const DONE_KEY = 'auto-loop.plan.done'

const pick = <T extends string>(list: readonly T[], v: unknown): T | undefined => ((list as readonly unknown[]).includes(v) ? (v as T) : undefined)

/** keeps only what is valid; the health factor defaults to the Scanner's */
export function cleanPlan(raw: Partial<Record<keyof PlanPrefs, unknown>> | undefined, scannerHf: PlanPrefs['hf']): PlanPrefs {
  const r = raw ?? {}
  return {
    amount: typeof r.amount === 'string' ? r.amount.slice(0, 32) : '',
    liquid: pick(PLAN_LIQUID, r.liquid) ?? '10',
    cap: pick(PLAN_CAPS, r.cap) ?? '33',
    horizon: pick(PLAN_HORIZONS, r.horizon) ?? '180',
    hf: pick(SCAN_HFS, r.hf) ?? scannerHf,
    scope: typeof r.scope === 'number' && Number.isInteger(r.scope) && r.scope > 0 ? r.scope : 'all',
  }
}

export const loadPlan = (): PlanPrefs => cleanPlan(readJson(KEY) as Partial<Record<keyof PlanPrefs, unknown>>, loadScanner('').hf)
export const savePlan = (p: PlanPrefs) => writeJson(KEY, p)

/** keys of the orders ticked as done */
export function loadDone(): string[] {
  const raw = readJson(DONE_KEY)
  return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string').slice(0, 100) : []
}

/** ticks or unticks an order; only the keys still in the plan are kept, so the list does not grow */
export function toggleDone(done: string[], key: string, inPlan: string[]): string[] {
  const next = done.includes(key) ? done.filter((k) => k !== key) : [...done, key]
  const kept = next.filter((k) => inPlan.includes(k))
  writeJson(DONE_KEY, kept)
  return kept
}

export const clearDone = () => writeJson(DONE_KEY, [])
