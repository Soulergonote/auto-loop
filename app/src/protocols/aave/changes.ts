/**
 * Aave risk-parameter changes still to come (A14), the pure part: what a change is, which governance payloads and
 * Risk Council transactions count, and the decoding they need. Read in changesRead.ts, replayed in changesSimulate.ts.
 */
import { decodeFunctionData, encodeFunctionData, getAddress, hexToBytes, sliceHex, hexToBigInt, type Address, type Hex } from 'viem'
import { governanceExecutorAbi, multiSendAbi } from '../../chain/abi'
import { proposalUrl } from '../../config/riskSources'

/** One call to replay; `from` is who sends it (the payloads controller, the Risk Council Safe). */
export type SimCall = { from?: Address; to: Address; data: Hex; value?: bigint }

export type ChangeSource = 'governance' | 'edge' | 'council'

/**
 * - `queued`: a governance payload voted and bridged, executable from `at`
 * - `voting`: its proposal is being voted on Ethereum, the vote ends at `at` (unknown before the vote opens)
 * - `voted`: the vote passed, the payload is on its way to the network
 * - `pending`: an Edge update published by the risk oracle, not applied yet (applied by automation within minutes)
 * - `signing`: a Risk Council transaction waiting for its signatures
 */
export type ChangeStatus = 'queued' | 'voting' | 'voted' | 'pending' | 'signing'

export type RiskChange = {
  /** unique on its network */
  key: string
  source: ChangeSource
  status: ChangeStatus
  /** seconds: when a queued payload can run, or when a vote ends */
  at?: number
  title: string
  link?: string
  /** the governance proposal behind a payload */
  proposal?: number
  /** signatures « 1/2 » of a Risk Council transaction, the update type of an Edge one */
  detail?: string
  calls: SimCall[]
}

/** Payload states of a PayloadsController, proposal states of the Governance contract. */
export const PAYLOAD = { created: 1, queued: 2 } as const
export const PROPOSAL = { created: 1, active: 2, queued: 3, executed: 4 } as const

export type PayloadData = {
  id: number
  state: number
  createdAt: number
  queuedAt: number
  delay: number
  gracePeriod: number
  actions: readonly { target: Address; withDelegateCall: boolean; accessLevel: number; value: bigint; signature: string; callData: Hex }[]
}

export type ProposalData = {
  id: number
  state: number
  creationTime: number
  votingActivationTime: number
  votingDuration: number
  ipfsHash: Hex
  payloads: readonly { chain: bigint; payloadsController: Address; payloadId: number }[]
}

/** A payload not executed after this long has expired (PayloadsController EXPIRATION_DELAY, 35 days) */
export const PAYLOAD_LIFETIME = 35 * 86_400

/**
 * The payloads of a network that are still to come, as changes: the queued ones (until their grace period ends) and
 * the created ones whose proposal is being voted or has passed. A created payload no live proposal points to is left
 * out (a draft, or a vote that failed). Sorted by date, undated last.
 */
export function upcomingPayloads(
  payloads: PayloadData[],
  proposals: ProposalData[],
  network: { chainId: number; controller: Address },
  executors: Map<number, Address>,
  now: number,
): RiskChange[] {
  const out: RiskChange[] = []
  for (const p of payloads) {
    const proposal = proposalOfPayload(proposals, network.chainId, network.controller, p.id)
    let status: ChangeStatus
    let at: number | undefined
    if (p.state === PAYLOAD.queued) {
      at = p.queuedAt + p.delay
      if (now > at + p.gracePeriod) continue
      status = 'queued'
    } else if (p.state === PAYLOAD.created && proposal && now < p.createdAt + PAYLOAD_LIFETIME) {
      if (proposal.state === PROPOSAL.created || proposal.state === PROPOSAL.active) {
        status = 'voting'
        at = proposal.votingActivationTime > 0 ? proposal.votingActivationTime + proposal.votingDuration : undefined
      } else if (proposal.state === PROPOSAL.queued || proposal.state === PROPOSAL.executed) status = 'voted'
      else continue
    } else continue
    const calls = p.actions.flatMap((a) => {
      const executor = executors.get(a.accessLevel)
      if (!executor) return []
      return [
        {
          from: network.controller,
          to: executor,
          value: a.value,
          data: encodeFunctionData({
            abi: governanceExecutorAbi,
            functionName: 'executeTransaction',
            args: [a.target, a.value, a.signature, a.callData, a.withDelegateCall],
          }),
        },
      ]
    })
    out.push({
      key: `payload:${p.id}`,
      source: 'governance',
      status,
      at,
      title: proposal ? `Proposition ${proposal.id}` : `Payload ${p.id}`,
      proposal: proposal?.id,
      link: proposal && proposalUrl(proposal.id),
      calls,
    })
  }
  return sortChanges(out)
}

/** By date, undated last, then by key: the order the changes are replayed in. */
export const sortChanges = (changes: RiskChange[]) => [...changes].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.key.localeCompare(b.key))

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The proposal that carries payload `payloadId` of a network's controller. */
export function proposalOfPayload(proposals: ProposalData[], chainId: number, controller: Address, payloadId: number) {
  return proposals.find((x) =>
    x.payloads.some((r) => Number(r.chain) === chainId && r.payloadId === payloadId && sameAddress(r.payloadsController, controller)),
  )
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** CIDv0 (Qm…) of a proposal's `ipfsHash` (the sha2-256 digest of its text). */
export function cidV0(digest: Hex): string {
  const bytes = new Uint8Array([0x12, 0x20, ...hexToBytes(digest)])
  let n = 0n
  for (const b of bytes) n = n * 256n + BigInt(b)
  let s = ''
  while (n > 0n) {
    s = BASE58[Number(n % 58n)] + s
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    s = '1' + s
  }
  return s
}

/** The `title` of a proposal's front matter (`title: "…"`), or undefined. */
export function proposalTitle(text: string): string | undefined {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---/)
  const line = m?.[1].split('\n').find((l) => /^title\s*:/.test(l))
  const title = line
    ?.replace(/^title\s*:\s*/, '')
    .trim()
    .replace(/^(["'])(.*)\1$/, '$2')
    .trim()
  return title || undefined
}

/**
 * The calls packed in a Safe MultiSend (`multiSend(bytes)`): each is operation (1 byte), to (20), value (32), data
 * length (32), data. A delegate call inside (operation 1) cannot be replayed as a plain call: undefined then.
 */
export function decodeMultiSend(data: Hex): { to: Address; value: bigint; data: Hex }[] | undefined {
  const { args } = decodeFunctionData({ abi: multiSendAbi, data })
  const packed = args[0]
  const out: { to: Address; value: bigint; data: Hex }[] = []
  let i = 0
  const size = (packed.length - 2) / 2
  while (i < size) {
    const operation = Number(hexToBigInt(sliceHex(packed, i, i + 1)))
    const to = getAddress(sliceHex(packed, i + 1, i + 21))
    const value = hexToBigInt(sliceHex(packed, i + 21, i + 53))
    const length = Number(hexToBigInt(sliceHex(packed, i + 53, i + 85)))
    const body = length > 0 ? sliceHex(packed, i + 85, i + 85 + length) : '0x'
    if (operation !== 0) return undefined
    out.push({ to, value, data: body })
    i += 85 + length
  }
  return out
}

/** A transaction of the Safe Transaction Service (/api/v2/safes/{safe}/multisig-transactions/), the fields used. */
export type SafeTx = {
  safeTxHash: string
  nonce: number | string
  to: Address
  value: string
  data: Hex | null
  operation: number
  confirmations?: unknown[] | null
  submissionDate?: string
  dataDecoded?: { method?: string; parameters?: { valueDecoded?: { dataDecoded?: { method?: string } | null }[] | null }[] } | null
}

/**
 * The Risk Council transactions still to come: not executed, nonce from the Safe's current one, one per nonce (the
 * most signed, as the others replace it). Each is replayed as calls from the Safe; a MultiSend (delegate call) is
 * unpacked into its calls, any other delegate call is kept without calls (not replayable).
 */
export function upcomingCouncilTxs(txs: SafeTx[], safe: Address, nonce: number, threshold: number): RiskChange[] {
  const byNonce = new Map<number, SafeTx>()
  for (const t of txs) {
    const n = Number(t.nonce)
    if (n < nonce) continue
    const was = byNonce.get(n)
    if (!was || (t.confirmations?.length ?? 0) > (was.confirmations?.length ?? 0)) byNonce.set(n, t)
  }
  return [...byNonce.entries()]
    .sort(([a], [b]) => a - b)
    .map(([n, t]) => {
      const data = t.data ?? '0x'
      let calls: SimCall[] = []
      if (t.operation === 0) calls = [{ from: safe, to: t.to, data, value: BigInt(t.value || '0') }]
      else {
        try {
          calls = (decodeMultiSend(data) ?? []).map((c) => ({ ...c, from: safe }))
        } catch {
          calls = []
        }
      }
      return {
        key: `council:${n}`,
        source: 'council' as const,
        status: 'signing' as const,
        title: councilTitle(t),
        detail: `${t.confirmations?.length ?? 0}/${threshold} signatures`,
        calls,
      }
    })
}

/** « updateCaps », « updateRates + updateCollateralSide » (a MultiSend's calls as Safe decoded them). */
function councilTitle(t: SafeTx): string {
  const method = t.dataDecoded?.method
  if (method === 'multiSend') {
    const inner = t.dataDecoded?.parameters?.[0]?.valueDecoded?.map((v) => v.dataDecoded?.method).filter((m): m is string => !!m) ?? []
    const unique = [...new Set(inner)]
    if (unique.length) return `Risk Council : ${unique.join(' + ')}`
  }
  return `Risk Council : ${method ?? 'transaction'}`
}
