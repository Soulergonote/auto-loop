import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAddress } from 'viem'
import type { Quote } from '../../services/quotes/quotes'
import type { ClosePlan, OpenPlan } from './execute'

/** What reached the wallet, in order: a contract call by its function name and first arguments, or a signature. */
const sent: string[] = []
let failMain = false

vi.mock('@wagmi/core', () => ({
  simulateContract: vi.fn(async (_c: unknown, req: { functionName: string; args: readonly unknown[]; address: string }) => ({ request: req })),
  waitForTransactionReceipt: vi.fn(async () => ({ status: 'success' })),
  readContract: vi.fn(),
}))
vi.mock('../../chain/wagmi', () => ({ wagmiConfig: {} }))
vi.mock('../../chain/wallet', () => ({
  walletWriteContract: vi.fn(async (r: { functionName: string; args: readonly unknown[] }) => {
    const main = /^(open|close|swapCollateral|swapDebt)(WithSig)?$/.test(r.functionName)
    sent.push(main ? r.functionName : `${r.functionName}(${String(r.args[1])})`)
    if (main && failMain) throw new Error('revert')
    return '0xhash'
  }),
  walletSignTypedData: vi.fn(async () => {
    sent.push('signature')
    return '0x' + '11'.repeat(65)
  }),
}))
vi.mock('./signatures', () => ({
  signDelegation: vi.fn(async () => {
    sent.push('signature')
    return { value: 0n, deadline: 0n, v: 27, r: '0x', s: '0x' }
  }),
  signATokenPermit: vi.fn(async () => {
    sent.push('signature')
    return { value: 0n, deadline: 0n, v: 27, r: '0x', s: '0x' }
  }),
}))

const { executeClose, executeOpen } = await import('./execute')

const a = (n: number) => getAddress('0x' + n.toString(16).padStart(40, '0'))
const quote = (sellAmount: bigint): Quote => ({
  aggregator: 'velora',
  router: a(0x7001),
  data: '0xdeadbeef',
  sellAmount,
  buyAmount: 10n,
  minOut: 9n,
  simulated: false,
  fetchedAt: 0,
})
const openPlan: OpenPlan = {
  chainId: 9745,
  executor: a(0xe1),
  user: a(0x5afe),
  collateral: a(0xc0),
  debt: a(0xd0),
  variableDebtToken: a(0xd1),
  initialCollateral: 0n,
  debtAmount: 2_000n,
  quote: quote(2_000n),
  collateralAllowance: 0n,
  borrowAllowance: 7n,
  pool: a(0x9001),
}
const closePlan: ClosePlan = {
  chainId: 9745,
  executor: a(0xe1),
  user: a(0x5afe),
  collateral: a(0xc0),
  debt: a(0xd0),
  aToken: a(0xa0),
  full: false,
  repayAmount: 1_000n,
  collateralToWithdraw: 500n,
  collateralToSell: 500n,
  aTokensNeeded: 500n,
  aTokenAllowance: 3n,
  quote: quote(500n),
  flashLender: a(0x8001),
}

beforeEach(() => {
  sent.length = 0
  failMain = false
})

describe('Aave v3 without a batch, for an account that cannot sign (a Safe)', () => {
  it('opens with the delegation by transaction, then puts it back', async () => {
    await executeOpen(openPlan, () => {}, { sign: false })
    expect(sent).toEqual(['approveDelegation(2000)', 'open', 'approveDelegation(7)'])
  })

  it('closes with the aToken approval by transaction, then puts it back', async () => {
    await executeClose(closePlan, () => {}, { sign: false })
    expect(sent).toEqual(['approve(500)', 'close', 'approve(3)'])
  })

  it('puts the allowance back even when the call fails', async () => {
    failMain = true
    await expect(executeClose(closePlan, () => {}, { sign: false })).rejects.toThrow('revert')
    expect(sent).toEqual(['approve(500)', 'close', 'approve(3)'])
  })

  it('a plain account still signs, as before', async () => {
    await executeOpen(openPlan, () => {})
    expect(sent).toEqual(['signature', 'openWithSig'])
  })
})
