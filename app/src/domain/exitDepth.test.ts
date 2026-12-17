import { describe, expect, it } from 'vitest'
import { closableShare, exitTone, probeOk, transientError, type ExitProbe } from './exitDepth'

/** a pool whose loss grows linearly with the size: `perFull` lost at the full exit */
const linear = (perFull: number) => {
  const asked: number[] = []
  const probe = async (fraction: number): Promise<ExitProbe> => {
    asked.push(fraction)
    return { fraction, loss: perFull * fraction, route: 'KyberSwap' }
  }
  return { probe, asked }
}

describe('closable share (A13)', () => {
  it('stops at the full exit when it loses 0.5 % or less', async () => {
    const pool = linear(0.004)
    const d = await closableShare(pool.probe)
    expect(d.share).toBe(1)
    expect(d.at).toBe(d.full)
    expect(pool.asked).toEqual([1])
  })

  it('cuts in two four times when the full exit costs too much', async () => {
    // 1.2 % at the full size: 0.5 % is reached at 41.7 %, the bisection lands on 6/16 = 37.5 %
    const pool = linear(0.012)
    const d = await closableShare(pool.probe)
    expect(pool.asked).toEqual([1, 0.5, 0.25, 0.375, 0.4375])
    expect(d.share).toBe(0.375)
    expect(d.at?.fraction).toBe(0.375)
    expect(d.full.loss).toBeCloseTo(0.012)
  })

  it('finds 0 % when no route quotes at all (GHO on Plasma, December 2026)', async () => {
    const d = await closableShare(async (fraction) => ({ fraction, error: 'KyberSwap : no route found' }))
    expect(d.share).toBe(0)
    expect(d.at).toBeUndefined()
    expect(d.full.error).toContain('no route')
  })

  it('handles a pool that only takes small sizes', async () => {
    // a step: 0.1 % under 20 %, 40 % above
    const d = await closableShare(async (fraction) => ({ fraction, loss: fraction <= 0.2 ? 0.001 : 0.4 }))
    expect(d.share).toBe(0.1875)
  })

  it('treats a missing loss as a failure', () => {
    expect(probeOk({ fraction: 1 })).toBe(false)
    expect(probeOk({ fraction: 1, loss: 0.005 })).toBe(true)
    expect(probeOk({ fraction: 1, loss: 0.0051 })).toBe(false)
  })

  it('colours by share', () => {
    expect(exitTone(1)).toBe('good')
    expect(exitTone(0.5)).toBe('warn')
    expect(exitTone(0.4375)).toBe('bad')
    expect(exitTone(0)).toBe('bad')
  })

  it('tells an API failure from a pair without a route', () => {
    expect(transientError('API injoignable')).toBe(true)
    expect(transientError('Velora : HTTP 429 : Too many requests ; KyberSwap : API injoignable (HTTP 502)')).toBe(true)
    expect(transientError('Velora : HTTP 429 : Too many requests ; KyberSwap : no route found')).toBe(false)
    expect(transientError('KyberSwap : HTTP 400 : route not found')).toBe(false)
    expect(transientError('')).toBe(false)
  })
})
