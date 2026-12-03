import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAddress } from 'viem'
import type { MorphoNet } from '../../config'
import type { MorphoTx } from './execute'

/** What reached the wallet, in order. */
const sent: string[] = []
let failMain = false

vi.mock('../../chain/wagmi', () => ({ wagmiConfig: {} }))
vi.mock('../../chain/send', () => ({
  userTx: vi.fn(async (_from: unknown, c: { functionName: string; args: readonly unknown[] }) => {
    sent.push(`${c.functionName}(${String(c.args[1])})`)
  }),
  sendExecutorCall: vi.fn(async (_from: unknown, c: { functionName: string }) => {
    sent.push(c.functionName)
    if (failMain) throw new Error('revert')
    return '0xhash'
  }),
  sendBatchTx: vi.fn(),
  receiptLogs: vi.fn(),
}))
vi.mock('../../chain/wallet', () => ({
  walletSignTypedData: vi.fn(async () => {
    sent.push('signature')
    return '0x' + '11'.repeat(65)
  }),
  walletWriteContract: vi.fn(),
}))

const { executeMorpho } = await import('./execute')

const a = (n: number) => getAddress('0x' + n.toString(16).padStart(40, '0'))
const tx: MorphoTx = {
  net: { morpho: a(0xb0), chain: { id: 1 } } as unknown as MorphoNet,
  executor: a(0xe1),
  user: a(0x5afe),
  authorized: false,
  minHealthFactor: 0n,
}
const close = { name: 'close', args: {} } as never

beforeEach(() => {
  sent.length = 0
  failMain = false
})

describe('Morpho without a batch, for an account that cannot sign (a Safe)', () => {
  it('authorizes by transaction, sends the plain call, then revokes', async () => {
    await executeMorpho(tx, close, { batch: false, nonce: 0n, permit: false }, () => {})
    expect(sent).toEqual(['setAuthorization(true)', 'close', 'setAuthorization(false)'])
  })

  it('revokes even when the call fails', async () => {
    failMain = true
    await expect(executeMorpho(tx, close, { batch: false, nonce: 0n, permit: false }, () => {})).rejects.toThrow('revert')
    expect(sent).toEqual(['setAuthorization(true)', 'close', 'setAuthorization(false)'])
  })

  it('leaves an authorization given for good alone', async () => {
    await executeMorpho({ ...tx, authorized: true }, close, { batch: false, nonce: 0n, permit: false }, () => {})
    expect(sent).toEqual(['close'])
  })
})
