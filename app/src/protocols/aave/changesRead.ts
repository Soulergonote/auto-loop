/**
 * Reads the Aave risk-parameter changes still to come on a market (A14): governance payloads (queued, or carried by a
 * proposal being voted), Edge updates waiting to be applied, Risk Council transactions waiting for signatures.
 */
import { readContract, readContracts } from '@wagmi/core'
import { decodeAbiParameters, encodeFunctionData, type Address, type Hex } from 'viem'
import { mainnet } from 'viem/chains'
import { wagmiConfig } from '../../chain/wagmi'
import { aclProviderAbi, governanceAbi, payloadsControllerAbi, poolAbi, stewardInjectorAbi } from '../../chain/abi'
import { AAVE_GOVERNANCE, IPFS_GATEWAY, RISK_SOURCES, SAFE_TX_SERVICE, type Market } from '../../config'
import {
  PAYLOAD,
  PAYLOAD_LIFETIME,
  cidV0,
  proposalTitle,
  sortChanges,
  upcomingCouncilTxs,
  upcomingPayloads,
  type PayloadData,
  type ProposalData,
  type RiskChange,
  type SafeTx,
} from './changes'

/** Proposals read back from the newest: enough for a month of votes (about 15 a week in Dec. 2026). */
const PROPOSALS_READ = 60
/** Payloads read back per batch, from the newest, until one is older than a payload can live. */
const PAYLOAD_BATCH = 20
const MAX_PAYLOADS = 120

const now = () => Math.floor(Date.now() / 1000)

/** The proposals of Aave Governance v3 (Ethereum) created in the last 45 days, newest first. */
export async function loadProposals(at = now()): Promise<ProposalData[]> {
  const gov = { chainId: mainnet.id, address: AAVE_GOVERNANCE, abi: governanceAbi } as const
  const count = Number(await readContract(wagmiConfig, { ...gov, functionName: 'getProposalsCount' }))
  const ids = Array.from({ length: Math.min(PROPOSALS_READ, count) }, (_, i) => count - 1 - i)
  const reads = await readContracts(wagmiConfig, {
    contracts: ids.map((id) => ({ ...gov, functionName: 'getProposal', args: [BigInt(id)] }) as const),
    allowFailure: false,
  })
  return reads
    .map((p, i) => ({
      id: ids[i],
      state: p.state,
      creationTime: p.creationTime,
      votingActivationTime: p.votingActivationTime,
      votingDuration: p.votingDuration,
      ipfsHash: p.ipfsHash,
      payloads: p.payloads.map((r) => ({ chain: r.chain, payloadsController: r.payloadsController, payloadId: r.payloadId })),
    }))
    .filter((p) => p.creationTime > at - 45 * 86_400)
}

/** Shared by every market and position: proposals move by the hour. */
export const proposalsQuery = () => ({ queryKey: ['aave-proposals'], queryFn: () => loadProposals(), staleTime: 10 * 60_000, retry: 1 })

/** A proposal's title, from its text on IPFS; undefined when the gateway does not answer. */
export async function loadProposalTitle(ipfsHash: Hex): Promise<string | undefined> {
  const res = await fetch(IPFS_GATEWAY + cidV0(ipfsHash), { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) return undefined
  return proposalTitle(await res.text())
}

export const proposalTitleQuery = (p: ProposalData | undefined) => ({
  queryKey: ['aave-proposal-title', p?.id],
  queryFn: () => loadProposalTitle(p!.ipfsHash).catch(() => undefined),
  enabled: !!p,
  staleTime: Infinity,
  retry: false,
})

/**
 * The PayloadsController that governs a market, found on chain: the ACL admin of the market is the governance
 * Executor, whose owner is the PayloadsController. undefined for a market governed otherwise (SparkLend).
 */
export async function findPayloadsController(market: Market): Promise<Address | undefined> {
  const chainId = market.chain.id
  const provider = await readContract(wagmiConfig, { chainId, address: market.pool, abi: poolAbi, functionName: 'ADDRESSES_PROVIDER' })
  const admin = await readContract(wagmiConfig, { chainId, address: provider, abi: aclProviderAbi, functionName: 'getACLAdmin' })
  try {
    const owner = await readContract(wagmiConfig, { chainId, address: admin, abi: aclProviderAbi, functionName: 'owner' })
    await readContract(wagmiConfig, { chainId, address: owner, abi: payloadsControllerAbi, functionName: 'getPayloadsCount' })
    return owner
  } catch {
    return undefined
  }
}

/** The payloads of a controller that may still run: read back from the newest until one is older than their lifetime. */
async function loadPayloads(chainId: number, controller: Address, at: number): Promise<PayloadData[]> {
  const pc = { chainId, address: controller, abi: payloadsControllerAbi } as const
  const count = Number(await readContract(wagmiConfig, { ...pc, functionName: 'getPayloadsCount' }))
  const out: PayloadData[] = []
  for (let top = count - 1; top >= 0 && count - 1 - top < MAX_PAYLOADS; top -= PAYLOAD_BATCH) {
    const ids = Array.from({ length: Math.min(PAYLOAD_BATCH, top + 1) }, (_, i) => top - i)
    const reads = await readContracts(wagmiConfig, {
      contracts: ids.map((id) => ({ ...pc, functionName: 'getPayloadById', args: [id] }) as const),
      allowFailure: false,
    })
    let old = false
    reads.forEach((p, i) => {
      if (p.createdAt < at - PAYLOAD_LIFETIME) old = true
      else if (p.state === PAYLOAD.created || p.state === PAYLOAD.queued) out.push({ id: ids[i], ...p })
    })
    if (old) break
  }
  return out
}

/** The executor of each access level a payload uses (level 1 runs the usual risk changes). */
async function loadExecutors(chainId: number, controller: Address, levels: number[]): Promise<Map<number, Address>> {
  const unique = [...new Set(levels)]
  const reads = await readContracts(wagmiConfig, {
    contracts: unique.map(
      (l) => ({ chainId, address: controller, abi: payloadsControllerAbi, functionName: 'getExecutorSettingsByAccessControl', args: [l] }) as const,
    ),
    allowFailure: false,
  })
  return new Map(unique.map((l, i) => [l, reads[i].executor]))
}

/** null when no PayloadsController governs the market */
async function governanceChanges(market: Market, proposals: ProposalData[], at: number): Promise<RiskChange[] | null> {
  const controller = await findPayloadsController(market)
  if (!controller) return null
  const chainId = market.chain.id
  const payloads = await loadPayloads(chainId, controller, at)
  if (payloads.length === 0) return []
  const executors = await loadExecutors(
    chainId,
    controller,
    payloads.flatMap((p) => p.actions.map((a) => a.accessLevel)),
  )
  return upcomingPayloads(payloads, proposals, { chainId, controller }, executors, at)
}

/** What an Edge injector updates, by the update type of the risk oracle. */
const EDGE_TYPES: [RegExp, string][] = [
  [/^RateStrategyUpdate/, 'courbe de taux'],
  [/^(supplyCap|borrowCap)/, 'plafond'],
  [/^EModeCategoryUpdate/, 'catégorie eMode'],
  [/^PendleDiscountRateUpdate/, 'décote du PT'],
]

/** Edge updates the risk oracle published and the injectors have not applied yet: one per injector, the one it would apply next. */
async function edgeChanges(chainId: number, injectors: Address[]): Promise<RiskChange[]> {
  if (injectors.length === 0) return []
  const reads = await readContracts(wagmiConfig, {
    contracts: injectors.map((address) => ({ chainId, address, abi: stewardInjectorAbi, functionName: 'checkUpkeep', args: ['0x'] }) as const),
    allowFailure: true,
  })
  return injectors.flatMap((injector, i) => {
    const r = reads[i].result
    if (!r || !r[0]) return []
    const [action] = decodeAbiParameters([{ type: 'tuple', components: [{ type: 'address' }, { type: 'string' }] }], r[1])
    const type = action[1]
    const label = EDGE_TYPES.find(([re]) => re.test(type))?.[1] ?? type
    return [
      {
        key: `edge:${injector}:${action[0]}:${type}`,
        source: 'edge' as const,
        status: 'pending' as const,
        title: `Edge (Chaos Labs) : ${label}`,
        calls: [{ to: injector, data: encodeFunctionData({ abi: stewardInjectorAbi, functionName: 'performUpkeep', args: [r[1]] }) }],
      },
    ]
  })
}

/** Risk Council transactions waiting for signatures, from the Safe Transaction Service. */
async function councilChanges(chainId: number, safe: Address | undefined): Promise<RiskChange[]> {
  const service = SAFE_TX_SERVICE[chainId]
  if (!safe || !service) return []
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${service}/api${path}`, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`Safe ${res.status}`)
    return res.json() as Promise<T>
  }
  const info = await get<{ nonce: string; threshold: number }>(`/v1/safes/${safe}/`)
  const nonce = Number(info.nonce)
  const pending = await get<{ results: SafeTx[] }>(`/v2/safes/${safe}/multisig-transactions/?executed=false&nonce__gte=${nonce}&limit=20`)
  return upcomingCouncilTxs(pending.results, safe, nonce, info.threshold)
}

export type Upcoming = {
  changes: RiskChange[]
  /** sources that could not be read, named for the user */
  failed: string[]
  /** no Aave governance found for this market (SparkLend: Sky governs it) */
  ungoverned: boolean
}

/** Everything still to come on a market, sorted by date (undated last). A source that fails is named, the others still count. */
export async function loadUpcoming(market: Market, proposals: ProposalData[], at = now()): Promise<Upcoming> {
  const sources = RISK_SOURCES[market.id]
  const chainId = market.chain.id
  const [gov, edge, council] = await Promise.allSettled([
    governanceChanges(market, proposals, at),
    edgeChanges(chainId, sources?.edgeInjectors ?? []),
    councilChanges(chainId, sources?.riskCouncil),
  ])
  const failed = [gov.status === 'rejected' && 'gouvernance', edge.status === 'rejected' && 'Edge', council.status === 'rejected' && 'Risk Council'].filter(
    (x): x is string => !!x,
  )
  const changes = [gov, edge, council].flatMap((r) => (r.status === 'fulfilled' ? (r.value ?? []) : []))
  return { changes: sortChanges(changes), failed, ungoverned: gov.status === 'fulfilled' && gov.value === null }
}

export const upcomingQuery = (market: Market, proposals: ProposalData[] | undefined) => ({
  queryKey: ['aave-upcoming', market.id, proposals?.map((p) => `${p.id}:${p.state}`).join(',')],
  queryFn: () => loadUpcoming(market, proposals!),
  enabled: !!proposals,
  staleTime: 5 * 60_000,
  retry: 1,
})
