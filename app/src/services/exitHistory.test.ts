import { describe, expect, it } from 'vitest'
import { EXIT_HISTORY_DAYS, dailyPoints, dayOf, exitRow, exitsFile, mergeExitPoints, withReading, type ExitDay, type ExitPoint } from './exitHistory'

const KEY = 'aave:9745:plasma:0xa:0xb'
const at = (day: string, h = 12) => Date.parse(`${day}T${String(h).padStart(2, '0')}:00:00Z`)
const day = (d: string, rows: ExitDay['rows']): ExitDay => ({ version: 1, day: d, at: at(d, 0), rows })

describe('exit readings (A13)', () => {
  it('stores the share, the full loss, the route that set the share, and why nothing fits', () => {
    expect(exitRow(KEY, { share: 1, full: { fraction: 1, loss: 0.0012345678, route: 'KyberSwap' } })).toEqual({
      key: KEY,
      share: 1,
      loss: 0.001235,
      route: 'KyberSwap',
      error: undefined,
    })
    const part = exitRow(KEY, {
      share: 0.375,
      full: { fraction: 1, loss: 0.012, route: 'Velora' },
      at: { fraction: 0.375, loss: 0.004, route: 'Velora par USDC' },
    })
    expect(part).toMatchObject({ share: 0.375, loss: 0.012, route: 'Velora par USDC', error: undefined })
    const none = exitRow(KEY, { share: 0, full: { fraction: 1, error: 'x'.repeat(300) } })
    expect(none.error).toHaveLength(160)
    expect(none.route).toBeUndefined()
  })

  it('keeps one point a day, the latest winning', () => {
    const p = (d: string, h: number, share: number, source: ExitPoint['source']): ExitPoint => ({ day: d, at: at(d, h), share, source })
    const merged = mergeExitPoints([p('2026-12-02', 9, 1, 'browser'), p('2026-12-01', 9, 1, 'browser')], [p('2026-12-02', 1, 0, 'daily')])
    expect(merged.map((x) => [x.day, x.share, x.source])).toEqual([
      ['2026-12-01', 1, 'browser'],
      ['2026-12-02', 1, 'browser'],
    ])
  })

  it('adds a browser reading to its day and forgets the oldest days', () => {
    let store = {}
    const start = at('2026-01-01')
    for (let i = 0; i < EXIT_HISTORY_DAYS + 5; i++) store = withReading(store, { key: KEY, share: 1 }, start + i * 86_400_000)
    store = withReading(store, { key: KEY, share: 0.5 }, start + (EXIT_HISTORY_DAYS + 4) * 86_400_000 + 3_600_000)
    const points = (store as Record<string, ExitPoint[]>)[KEY]
    expect(points).toHaveLength(EXIT_HISTORY_DAYS)
    expect(points.at(-1)).toMatchObject({ share: 0.5, source: 'browser', day: dayOf(start + (EXIT_HISTORY_DAYS + 4) * 86_400_000) })
  })

  it('builds exits.json from day files and reads a position back', () => {
    const file = exitsFile([day('2026-12-03', [{ key: KEY, share: 0 }]), day('2026-12-01', [{ key: KEY, share: 1 }]), day('2026-12-02', [])])
    expect(file.days.map((d) => d.day)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03'])
    expect(dailyPoints(file, KEY).map((p) => [p.day, p.share, p.source])).toEqual([
      ['2026-12-01', 1, 'daily'],
      ['2026-12-03', 0, 'daily'],
    ])
    expect(dailyPoints(undefined, KEY)).toEqual([])
    const many = Array.from({ length: EXIT_HISTORY_DAYS + 10 }, (_, i) => day(dayOf(at('2026-01-01') + i * 86_400_000), []))
    expect(exitsFile(many).days).toHaveLength(EXIT_HISTORY_DAYS)
  })
})
