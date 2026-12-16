import { describe, expect, it } from 'vitest'
import { concatHex, decodeFunctionData, encodeFunctionData, numberToHex, pad, type Address, type Hex } from 'viem'
import { governanceExecutorAbi, multiSendAbi } from '../../chain/abi'
import { cidV0, decodeMultiSend, proposalTitle, upcomingCouncilTxs, upcomingPayloads, type PayloadData, type ProposalData, type SafeTx } from './changes'

const CONTROLLER: Address = '0xe76EB348E65eF163d85ce282125FF5a7F5712A1d'
const EXECUTOR: Address = '0x47aAdaAE1F05C978E6aBb7568d11B7F6e0FC4d6A'
const TARGET: Address = '0x30E92b601c099C934006F780767A995560f3eEa0'
const PLASMA = 9745
const NOW = 1_765_900_000
const DAY = 86_400

const payload = (id: number, over: Partial<PayloadData> = {}): PayloadData => ({
  id,
  state: 2,
  createdAt: NOW - 5 * DAY,
  queuedAt: NOW - DAY / 2,
  delay: DAY,
  gracePeriod: 7 * DAY,
  actions: [{ target: TARGET, withDelegateCall: true, accessLevel: 1, value: 0n, signature: 'execute()', callData: '0x' }],
  ...over,
})
const proposal = (id: number, state: number, payloadIds: number[], over: Partial<ProposalData> = {}): ProposalData => ({
  id,
  state,
  creationTime: NOW - 3 * DAY,
  votingActivationTime: NOW - 2 * DAY,
  votingDuration: 3 * DAY,
  ipfsHash: '0x00',
  payloads: payloadIds.map((payloadId) => ({ chain: BigInt(PLASMA), payloadsController: CONTROLLER, payloadId })),
  ...over,
})
const executors = new Map([[1, EXECUTOR]])
const run = (payloads: PayloadData[], proposals: ProposalData[] = []) =>
  upcomingPayloads(payloads, proposals, { chainId: PLASMA, controller: CONTROLLER }, executors, NOW)

describe('upcoming governance payloads', () => {
  it('keep a queued payload, dated when it can run, replayed through its executor from the controller', () => {
    const [c] = run([payload(48)], [proposal(558, 4, [48])])
    expect(c).toMatchObject({ key: 'payload:48', source: 'governance', status: 'queued', at: NOW + DAY / 2, proposal: 558, title: 'Proposition 558' })
    expect(c.link).toBe('https://vote.onaave.com/proposal/?proposalId=558')
    expect(c.calls).toHaveLength(1)
    expect(c.calls[0]).toMatchObject({ from: CONTROLLER, to: EXECUTOR, value: 0n })
    const { args } = decodeFunctionData({ abi: governanceExecutorAbi, data: c.calls[0].data })
    expect(args).toEqual([TARGET, 0n, 'execute()', '0x', true])
  })

  it('drop a queued payload past its grace period, keep one already executable', () => {
    expect(run([payload(1, { queuedAt: NOW - 9 * DAY })])).toEqual([])
    expect(run([payload(1, { queuedAt: NOW - 3 * DAY })])[0].status).toBe('queued')
  })

  it('keep a created payload only while its proposal is voted or passed', () => {
    const created = payload(47, { state: 1, queuedAt: 0 })
    expect(run([created])).toEqual([])
    expect(run([created], [proposal(556, 2, [47])])[0]).toMatchObject({ status: 'voting', at: NOW + DAY })
    // vote not open yet: no end date
    expect(run([created], [proposal(556, 1, [47], { votingActivationTime: 0 })])[0]).toMatchObject({ status: 'voting', at: undefined })
    expect(run([created], [proposal(556, 3, [47])])[0].status).toBe('voted')
    expect(run([created], [proposal(556, 4, [47])])[0].status).toBe('voted')
    // failed, cancelled, expired
    for (const state of [5, 6, 7]) expect(run([created], [proposal(556, state, [47])])).toEqual([])
    // too old to run anyway
    expect(run([{ ...created, createdAt: NOW - 40 * DAY }], [proposal(556, 2, [47])])).toEqual([])
  })

  it('match the proposal by network and controller, not by payload number alone', () => {
    const other = proposal(9, 2, [])
    const elsewhere = { ...other, payloads: [{ chain: 1n, payloadsController: CONTROLLER, payloadId: 47 }] }
    expect(run([payload(47, { state: 1 })], [elsewhere])).toEqual([])
  })

  it('come sorted by date, undated last', () => {
    const changes = run(
      [payload(3, { state: 1 }), payload(2, { queuedAt: NOW }), payload(1, { queuedAt: NOW - DAY / 2 })],
      [proposal(10, 1, [3], { votingActivationTime: 0 })],
    )
    expect(changes.map((c) => c.key)).toEqual(['payload:1', 'payload:2', 'payload:3'])
  })
})

describe('proposal texts', () => {
  it('give the CIDv0 of their ipfsHash', () => {
    // proposal 558, checked on gateway.pinata.cloud on 16 Dec 2026
    expect(cidV0('0xbda6895509855bc78ec814b5a1d35f8c212272d7e0a2f1ed28456206a65ba439')).toBe('Qmb6y3rnWC8e5JP1NKhjDbCT4gM5NpvzYNjyJCJxB3ocGQ')
  })

  it('give their title from the front matter', () => {
    expect(proposalTitle('---\ntitle: "Reserve Factor Updates Across Aave V3 and V2 Markets"\nauthor: "@TokenLogic"\n---\n\n## Simple Summary')).toBe(
      'Reserve Factor Updates Across Aave V3 and V2 Markets',
    )
    expect(proposalTitle("---\ntitle: Onboard 'X'\n---")).toBe("Onboard 'X'")
    expect(proposalTitle('# No front matter')).toBeUndefined()
  })
})

const SAFE: Address = '0xE71C189C7D8862EfDa0D9E031157199D2F3B4893'
const STEWARD: Address = '0xdDE20B20E21a6F3b7080e740b684CDf5b764B80D'
const packCall = (operation: number, to: Address, value: bigint, data: Hex) =>
  concatHex([numberToHex(operation, { size: 1 }), to, pad(numberToHex(value), { size: 32 }), pad(numberToHex((data.length - 2) / 2), { size: 32 }), data])
const multiSend = (...calls: Hex[]) => encodeFunctionData({ abi: multiSendAbi, functionName: 'multiSend', args: [concatHex(calls)] })

describe('Safe MultiSend', () => {
  it('unpacks its calls', () => {
    const data = multiSend(packCall(0, STEWARD, 0n, '0x12345678'), packCall(0, TARGET, 5n, '0x'))
    expect(decodeMultiSend(data)).toEqual([
      { to: STEWARD, value: 0n, data: '0x12345678' },
      { to: TARGET, value: 5n, data: '0x' },
    ])
  })

  it('gives up on a delegate call inside', () => {
    expect(decodeMultiSend(multiSend(packCall(1, STEWARD, 0n, '0x12345678')))).toBeUndefined()
  })
})

describe('Risk Council transactions', () => {
  const tx = (nonce: number, signed: number, over: Partial<SafeTx> = {}): SafeTx => ({
    safeTxHash: `0x${nonce}${signed}`,
    nonce: String(nonce),
    to: STEWARD,
    value: '0',
    data: '0xabcdef01',
    operation: 0,
    confirmations: Array.from({ length: signed }, () => ({})),
    dataDecoded: { method: 'updateCaps' },
    ...over,
  })

  it('keep one transaction per nonce from the current one, the most signed', () => {
    const changes = upcomingCouncilTxs([tx(85, 2), tx(86, 1), tx(86, 2, { data: '0xbeef' }), tx(87, 0)], SAFE, 86, 2)
    expect(changes.map((c) => [c.key, c.detail])).toEqual([
      ['council:86', '2/2 signatures'],
      ['council:87', '0/2 signatures'],
    ])
    expect(changes[0]).toMatchObject({ source: 'council', status: 'signing', title: 'Risk Council : updateCaps' })
    expect(changes[0].calls).toEqual([{ from: SAFE, to: STEWARD, data: '0xbeef', value: 0n }])
  })

  it('replay a MultiSend as its calls from the Safe, named by their methods', () => {
    const data = multiSend(packCall(0, STEWARD, 0n, '0x11111111'), packCall(0, STEWARD, 0n, '0x22222222'))
    const decoded = {
      method: 'multiSend',
      parameters: [{ valueDecoded: [{ dataDecoded: { method: 'updateRates' } }, { dataDecoded: { method: 'updateCaps' } }] }],
    }
    const [c] = upcomingCouncilTxs([tx(90, 1, { operation: 1, to: TARGET, data, dataDecoded: decoded })], SAFE, 90, 2)
    expect(c.title).toBe('Risk Council : updateRates + updateCaps')
    expect(c.calls).toEqual([
      { from: SAFE, to: STEWARD, value: 0n, data: '0x11111111' },
      { from: SAFE, to: STEWARD, value: 0n, data: '0x22222222' },
    ])
  })

  it('keep a delegate call it cannot replay, without calls', () => {
    const [c] = upcomingCouncilTxs([tx(90, 1, { operation: 1, data: '0xdeadbeef', dataDecoded: null })], SAFE, 90, 2)
    expect(c.calls).toEqual([])
    expect(c.title).toBe('Risk Council : transaction')
  })
})
