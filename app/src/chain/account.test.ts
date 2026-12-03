import { describe, expect, it } from 'vitest'
import { accountBadge, accountKindOf, accountLines, canSignAsKey, signatureRefusal, type AccountInfo } from './account'

const SAFE = '0x1111111111111111111111111111111111111111' as const
const OWNER = '0x2222222222222222222222222222222222222222' as const
const safe = (threshold: number, owners: `0x${string}`[] = [OWNER]): AccountInfo => ({ kind: 'contract', safe: { threshold, owners, version: '1.4.1' } })

describe('account kind', () => {
  it('tells a key, an EIP-7702 delegation and a contract apart', () => {
    expect(accountKindOf(undefined)).toBe('eoa')
    expect(accountKindOf('0x')).toBe('eoa')
    expect(accountKindOf(`0xef0100${'ab'.repeat(20)}`)).toBe('delegated')
    expect(accountKindOf('0x608060405234801561001057600080fd5b50')).toBe('contract')
  })

  it('only a key signs the protocols’ messages', () => {
    expect(canSignAsKey('eoa')).toBe(true)
    expect(canSignAsKey('delegated')).toBe(false)
    expect(canSignAsKey('contract')).toBe(false)
    expect(signatureRefusal({ kind: 'eoa' })).toBeUndefined()
    expect(signatureRefusal(safe(1))).toMatch(/Safe ne peut pas signer/)
    expect(signatureRefusal({ kind: 'delegated' })).toMatch(/EIP-7702/)
  })
})

describe('badge and recap lines', () => {
  it('names a Safe by its threshold, and warns above one signature', () => {
    expect(accountBadge({ kind: 'eoa' })).toBeUndefined()
    expect(accountBadge(safe(1))).toMatchObject({ label: 'Safe 1/1', warn: false })
    const multi = accountBadge(safe(2, [OWNER, SAFE, OWNER]))!
    expect(multi).toMatchObject({ label: 'Safe 2/3', warn: true })
    expect(multi.title).toMatch(/devis peut expirer/)
    expect(accountBadge({ kind: 'contract' })?.label).toBe('Compte à contrat')
  })

  it('adds who acts and who signs for a Safe only', () => {
    expect(accountLines({ kind: 'eoa' }, SAFE)).toEqual([])
    expect(accountLines({ kind: 'delegated' }, SAFE)).toEqual([])
    const lines = accountLines(safe(1), SAFE)
    expect(lines.map((l) => l.label)).toEqual(['Compte', 'Exécution'])
    expect(lines[0].value).toMatch(/^Safe 1\/1 0x1111/)
    expect(lines[1].value).toMatch(/signée par son propriétaire \(0x2222.*paie aussi le gas/)
    expect(accountLines(safe(2, [OWNER, SAFE]), SAFE)[1].value).toMatch(/attend 2 signatures/)
  })
})
