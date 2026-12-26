/**
 * Replays the risk changes still to come on the real state of a network (A14), one simulated block per change, with
 * `eth_simulateV1`: nothing is signed or sent. Between changes, the position is read again (health factor, the
 * parameters, rates and prices of the reserves it holds, its eMode), so each change is seen with the ones before it.
 */
import { getPublicClient, readContract } from '@wagmi/core'
import { createPublicClient, decodeFunctionResult, encodeFunctionData, http, type Address, type Hex, type PublicClient } from 'viem'
import { wagmiConfig } from '../../chain/wagmi'
import { aaveOracleAbi, poolAbi, providerAbi } from '../../chain/abi'
import { SIMULATION_RPCS, type Market } from '../../config'
import type { RiskChange } from './changes'

export type ReserveReading = { configuration: bigint; liquidityRate: bigint; borrowRate: bigint; price: bigint }

export type Reading = {
  /** Infinity without debt */
  hf: number
  /** by lowercase token address: the reserves the position holds */
  reserves: Record<string, ReserveReading>
  /** the account's eMode category, when it has one */
  emode?: { ltvBps: number; liquidationThresholdBps: number; collateralBitmap: bigint }
}

export type Replay = {
  before: Reading
  /** one per change, in the order given: `ok` false when one of its calls reverted (its other calls still count) */
  steps: { key: string; ok: boolean; after: Reading }[]
}

type Read = { to: Address; data: Hex; decode: (data: Hex) => unknown }

/** The calls that read a position, and how to put their results together. */
function positionReads(pool: Address, oracle: Address, user: Address, assets: Address[], emode: number) {
  const reads: Read[] = [
    {
      to: pool,
      data: encodeFunctionData({ abi: poolAbi, functionName: 'getUserAccountData', args: [user] }),
      decode: (d) => decodeFunctionResult({ abi: poolAbi, functionName: 'getUserAccountData', data: d }),
    },
    ...assets.flatMap((a): Read[] => [
      {
        to: pool,
        data: encodeFunctionData({ abi: poolAbi, functionName: 'getReserveData', args: [a] }),
        decode: (d) => decodeFunctionResult({ abi: poolAbi, functionName: 'getReserveData', data: d }),
      },
      {
        to: oracle,
        data: encodeFunctionData({ abi: aaveOracleAbi, functionName: 'getAssetPrice', args: [a] }),
        decode: (d) => decodeFunctionResult({ abi: aaveOracleAbi, functionName: 'getAssetPrice', data: d }),
      },
    ]),
    ...(emode > 0
      ? [
          {
            to: pool,
            data: encodeFunctionData({ abi: poolAbi, functionName: 'getEModeCategoryCollateralConfig', args: [emode] }),
            decode: (d: Hex) => decodeFunctionResult({ abi: poolAbi, functionName: 'getEModeCategoryCollateralConfig', data: d }),
          },
          {
            to: pool,
            data: encodeFunctionData({ abi: poolAbi, functionName: 'getEModeCategoryCollateralBitmap', args: [emode] }),
            decode: (d: Hex) => decodeFunctionResult({ abi: poolAbi, functionName: 'getEModeCategoryCollateralBitmap', data: d }),
          },
        ]
      : []),
  ]
  const toReading = (results: { status: string; data: Hex }[]): Reading => {
    if (results.some((r) => r.status !== 'success')) throw new Error('lecture de la position impossible dans la simulation')
    const values = results.map((r, i) => reads[i].decode(r.data))
    const account = values[0] as readonly bigint[]
    const reserves: Record<string, ReserveReading> = {}
    assets.forEach((a, i) => {
      const rd = values[1 + 2 * i] as { configuration: bigint; currentLiquidityRate: bigint; currentVariableBorrowRate: bigint }
      reserves[a.toLowerCase()] = {
        configuration: rd.configuration,
        liquidityRate: rd.currentLiquidityRate,
        borrowRate: rd.currentVariableBorrowRate,
        price: values[2 + 2 * i] as bigint,
      }
    })
    const e = 1 + 2 * assets.length
    const cfg = values[e] as { ltv: number; liquidationThreshold: number } | undefined
    return {
      hf: account[1] === 0n ? Infinity : Number(account[5]) / 1e18,
      reserves,
      emode: cfg && { ltvBps: cfg.ltv, liquidationThresholdBps: cfg.liquidationThreshold, collateralBitmap: values[e + 1] as bigint },
    }
  }
  return { reads, toReading }
}

/** The client that replays on a chain: the app's RPCs, or the one that answers eth_simulateV1 there. */
function simulationClient(chainId: number): PublicClient {
  const url = SIMULATION_RPCS[chainId]
  return url ? createPublicClient({ transport: http(url, { timeout: 20_000 }) }) : (getPublicClient(wagmiConfig, { chainId }) as PublicClient)
}

/**
 * Replays `changes` in order on a position. Throws when the RPC cannot simulate (no eth_simulateV1) or the position
 * cannot be read back.
 */
export async function replayChanges(
  market: Market,
  user: Address,
  position: { assets: Address[]; eModeCategory: number },
  changes: RiskChange[],
): Promise<Replay> {
  const chainId = market.chain.id
  const provider = await readContract(wagmiConfig, { chainId, address: market.pool, abi: poolAbi, functionName: 'ADDRESSES_PROVIDER' })
  const oracle = await readContract(wagmiConfig, { chainId, address: provider, abi: providerAbi, functionName: 'getPriceOracle' })
  const { reads, toReading } = positionReads(market.pool, oracle, user, position.assets, position.eModeCategory)
  const readCalls = reads.map(({ to, data }) => ({ to, data }))
  const blocks = [
    { calls: readCalls },
    ...changes.map((c) => ({ calls: [...c.calls.map(({ from, to, data, value }) => ({ account: from, to, data, value })), ...readCalls] })),
  ]
  const result = await simulationClient(chainId).simulateBlocks({ blocks })
  const before = toReading(result[0].calls as { status: string; data: Hex }[])
  const steps = changes.map((c, i) => {
    const calls = result[i + 1].calls as { status: string; data: Hex }[]
    const own = calls.slice(0, c.calls.length)
    return { key: c.key, ok: c.calls.length > 0 && own.every((x) => x.status === 'success'), after: toReading(calls.slice(c.calls.length)) }
  })
  return { before, steps }
}

export const replayQuery = (
  market: Market,
  user: Address | undefined,
  position: { assets: Address[]; eModeCategory: number },
  changes: RiskChange[] | undefined,
) => ({
  queryKey: ['aave-replay', market.id, user, position.assets.join(','), position.eModeCategory, changes?.map((c) => c.key).join(',')],
  queryFn: () => replayChanges(market, user!, position, changes!),
  enabled: !!user && !!changes && changes.length > 0,
  staleTime: 5 * 60_000,
  retry: false,
})
