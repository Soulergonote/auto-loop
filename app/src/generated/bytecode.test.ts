import { describe, expect, it } from 'vitest'
import { keccak256 } from 'viem'
import * as current from './executorBytecode'
import * as legacy from './executorBytecodeLegacy'
import manifest from './bytecode-manifest.json'

// R3: each constant the app deploys or recognises keeps the fingerprint written by contracts/script/export-bytecode.cjs.
// A hand edit of a generated file, or a frozen copy that drifts, fails here before the site is published.
const constants: Record<string, string> = { ...current, ...legacy }
const entries = manifest.contracts as Record<string, { keccak256: string; bytes: number; commit: string | null }>

describe('bytecode manifest', () => {
  it('lists every constant, and only them', () => {
    expect(Object.keys(entries).sort()).toEqual(Object.keys(constants).sort())
  })

  it.each(Object.keys(constants))('%s matches its fingerprint', (name) => {
    const code = constants[name] as `0x${string}`
    expect(keccak256(code)).toBe(entries[name].keccak256)
    expect((code.length - 2) / 2).toBe(entries[name].bytes)
  })

  it('names the commit of every frozen copy', () => {
    for (const name of Object.keys(legacy)) expect(entries[name].commit).toMatch(/^[0-9a-f]{7,40}$/)
    for (const name of Object.keys(current)) expect(entries[name].commit).toBeNull()
  })
})
