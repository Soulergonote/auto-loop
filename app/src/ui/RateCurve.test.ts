import { describe, expect, it } from 'vitest'
import { curveTop, monthTicks } from './RateCurve'

describe('curveTop', () => {
  it('fits the highest rate, with a margin', () => {
    expect(curveTop([0.03, 0.05, 0.06])).toBeCloseTo(0.06 * 1.08)
    expect(curveTop([])).toBe(0.1)
    expect(curveTop([0, 0])).toBe(0.01)
  })
  it('leaves a few rates far above the rest out of the scale', () => {
    // nine rates near 5 %, one at 27 %: the scale stops at 1.6 x the 90th percentile
    const values = [0.04, 0.045, 0.05, 0.05, 0.052, 0.055, 0.06, 0.06, 0.062, 0.27]
    expect(curveTop(values)).toBeCloseTo(0.062 * 1.6 * 1.08)
    // two outliers in ten are still the top 10 %: kept in the scale
    expect(curveTop([...values.slice(0, 8), 0.27, 0.27])).toBeCloseTo(0.27 * 1.08)
  })
})

describe('monthTicks', () => {
  it('ticks every month on a short axis, every 3 or 6 on longer ones', () => {
    expect(monthTicks(95).map((t) => t.label)).toEqual(['1 mois', '2 mois', '3 mois'])
    expect(monthTicks(370).map((t) => t.label)).toEqual(['3 mois', '6 mois', '9 mois', '1 an'])
    expect(monthTicks(800).map((t) => t.label)).toEqual(['6 mois', '1 an', '18 mois', '2 ans'])
  })
})
