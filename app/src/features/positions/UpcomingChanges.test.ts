import { describe, expect, it } from 'vitest'
import type { RiskChange } from '../../protocols/aave/changes'
import { changeTag, changeWhen } from './UpcomingChanges'

const NOW = Date.UTC(2026, 11, 16, 12) / 1000
const change = (o: Partial<RiskChange>): RiskChange => ({ key: 'k', source: 'governance', status: 'queued', title: 't', calls: [], ...o })

describe('when an upcoming change happens, in words', () => {
  it('a queued payload: its date and hour, or now once its delay is over', () => {
    expect(changeWhen(change({ at: NOW + 86_400 }), NOW)).toMatch(/^le 17 déc\. à \d\d:\d\d$/)
    expect(changeWhen(change({ at: NOW - 60 }), NOW)).toBe('exécutable dès maintenant')
    expect(changeTag(change({ at: NOW + 86_400 }))).toBe('Aave change le 17 déc.')
  })

  it('a vote, an Edge update, a Risk Council transaction', () => {
    expect(changeWhen(change({ status: 'voting', at: NOW + 2 * 86_400 }), NOW)).toBe('en vote jusqu’au 18 déc.')
    expect(changeWhen(change({ status: 'voting' }), NOW)).toBe('vote pas encore ouvert')
    expect(changeWhen(change({ status: 'voted' }), NOW)).toBe('vote passé, en route vers le réseau')
    expect(changeWhen(change({ source: 'edge', status: 'pending' }), NOW)).toBe('en cours d’application')
    expect(changeWhen(change({ source: 'council', status: 'signing', detail: '1/2 signatures' }), NOW)).toBe('en attente de signatures (1/2 signatures)')
    expect(changeTag(change({ status: 'voting' }))).toBe('Aave : changement en vote')
    expect(changeTag(change({ status: 'voted' }))).toBe('Aave : changement voté')
    expect(changeTag(change({ status: 'signing' }))).toBe('Aave : changement imminent')
  })
})
