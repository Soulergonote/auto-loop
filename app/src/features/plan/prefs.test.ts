import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanPlan, clearDone, loadDone, loadPlan, savePlan, toggleDone } from './prefs'

const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
})
afterEach(() => void delete (globalThis as { localStorage?: unknown }).localStorage)

describe('plan settings (A18)', () => {
  it('falls back to the defaults, the health factor to the Scanner’s', () => {
    expect(cleanPlan(undefined, '1.2')).toEqual({ amount: '', liquid: '10', cap: '33', horizon: '180', hf: '1.2', scope: 'all' })
    expect(cleanPlan({ amount: 5, liquid: '15', cap: 33, horizon: '365', hf: '9', scope: -1 }, '1.1')).toEqual({
      amount: '',
      liquid: '10',
      cap: '33',
      horizon: '365',
      hf: '1.1',
      scope: 'all',
    })
  })

  it('keeps what was saved', () => {
    const p = { amount: '250k', liquid: '20', cap: '50', horizon: '90', hf: '1.05', scope: 8453 } as const
    savePlan(p)
    expect(loadPlan()).toEqual(p)
  })

  it('ticks and unticks an order, forgetting the keys no longer in the plan', () => {
    store.set('auto-loop.plan.done', JSON.stringify(['old', 'a', 3]))
    expect(loadDone()).toEqual(['old', 'a'])
    expect(toggleDone(loadDone(), 'b', ['a', 'b'])).toEqual(['a', 'b'])
    expect(loadDone()).toEqual(['a', 'b'])
    expect(toggleDone(loadDone(), 'a', ['a', 'b'])).toEqual(['b'])
    clearDone()
    expect(loadDone()).toEqual([])
  })

  it('reads garbage as nothing', () => {
    store.set('auto-loop.plan.done', '{')
    store.set('auto-loop.plan', 'null')
    expect(loadDone()).toEqual([])
    expect(loadPlan().amount).toBe('')
  })
})
