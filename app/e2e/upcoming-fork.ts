// A14 check on an anvil fork: the effect the app computes by simulation (eth_simulateV1) for the Aave changes still to
// come must match what really happens when they run. Reads the changes of a market, replays them on a position the way
// the Positions page does, then executes the same calls on the fork (impersonating the payloads controller, the Risk
// Council Safe…) and reads the position again: health factor, rates and prices must agree.
//   anvil --fork-url https://rpc.plasma.to --chain-id 9745
//   VITE_RPC_URL_9745=http://127.0.0.1:8545 NODE_USE_ENV_PROXY=1 npx vite-node e2e/upcoming-fork.ts plasma 0x<user>
// Exits 1 on a mismatch, 2 when nothing is to come on that market (nothing to check).
import { createTestClient, http, publicActions, walletActions, type Address } from 'viem'
import { getMarket } from '../src/config'
import { loadProposals, loadUpcoming } from '../src/protocols/aave/changesRead'
import { replayChanges, type Reading } from '../src/protocols/aave/changesSimulate'
import { loadSnapshot, loadUserPosition } from '../src/protocols/aave/snapshot'
import { poolAbi, aaveOracleAbi, providerAbi } from '../src/chain/abi'

const [marketId = 'plasma', user] = process.argv.slice(2) as [string, Address]
const rpc = process.env[`VITE_RPC_URL_${getMarket(marketId).chain.id}`] ?? 'http://127.0.0.1:8545'
const market = getMarket(marketId)
const fork = createTestClient({ mode: 'anvil', transport: http(rpc) })
  .extend(publicActions)
  .extend(walletActions)

const changes = (await loadUpcoming(market, await loadProposals())).changes
console.log(`${changes.length} changement(s) à venir sur ${market.label} :`, changes.map((c) => `${c.key} (${c.status})`).join(', '))
if (changes.length === 0) process.exit(2)

const snapshot = await loadSnapshot(market)
const position = await loadUserPosition(snapshot, user)
const assets = position.holdings.map((h) => h.reserve.token.address)
const replay = await replayChanges(market, user, { assets, eModeCategory: position.eModeCategory }, changes)
const simulated = replay.steps.at(-1)!.after

// the same calls, for real on the fork
for (const c of changes) {
  for (const call of c.calls) {
    const from = call.from ?? '0x000000000000000000000000000000000000dEaD'
    await fork.impersonateAccount({ address: from })
    await fork.setBalance({ address: from, value: 10n ** 20n })
    const hash = await fork.sendTransaction({ account: from, chain: null, to: call.to, data: call.data, value: call.value ?? 0n })
    const receipt = await fork.waitForTransactionReceipt({ hash })
    console.log(`  ${c.key} → ${call.to} : ${receipt.status}`)
    await fork.stopImpersonatingAccount({ address: from })
  }
}

const provider = await fork.readContract({ address: market.pool, abi: poolAbi, functionName: 'ADDRESSES_PROVIDER' })
const oracle = await fork.readContract({ address: provider, abi: providerAbi, functionName: 'getPriceOracle' })
const account = await fork.readContract({ address: market.pool, abi: poolAbi, functionName: 'getUserAccountData', args: [user] })
const real: Reading = { hf: account[1] === 0n ? Infinity : Number(account[5]) / 1e18, reserves: {} }
for (const a of assets) {
  const rd = await fork.readContract({ address: market.pool, abi: poolAbi, functionName: 'getReserveData', args: [a] })
  const price = await fork.readContract({ address: oracle, abi: aaveOracleAbi, functionName: 'getAssetPrice', args: [a] })
  real.reserves[a.toLowerCase()] = { configuration: rd.configuration, liquidityRate: rd.currentLiquidityRate, borrowRate: rd.currentVariableBorrowRate, price }
}

// interest accrues between blocks: rates and the health factor may move by a hair, parameters and prices may not
const close = (a: number, b: number) => (a === b ? true : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)) < 1e-4)
const problems: string[] = []
if (!close(simulated.hf, real.hf)) problems.push(`FS simulé ${simulated.hf} ≠ réel ${real.hf}`)
for (const [k, s] of Object.entries(simulated.reserves)) {
  const r = real.reserves[k]
  if (s.configuration !== r.configuration) problems.push(`${k} configuration`)
  if (s.price !== r.price) problems.push(`${k} prix ${s.price} ≠ ${r.price}`)
  if (!close(Number(s.liquidityRate), Number(r.liquidityRate))) problems.push(`${k} taux de dépôt ${s.liquidityRate} ≠ ${r.liquidityRate}`)
  if (!close(Number(s.borrowRate), Number(r.borrowRate))) problems.push(`${k} taux d’emprunt ${s.borrowRate} ≠ ${r.borrowRate}`)
}
console.log(`FS avant ${replay.before.hf}, simulé ${simulated.hf}, réel ${real.hf}`)
for (const [k, r] of Object.entries(real.reserves))
  console.log(`  ${k} : dépôt ${replay.before.reserves[k].liquidityRate} → simulé ${simulated.reserves[k].liquidityRate}, réel ${r.liquidityRate}`)
if (problems.length) {
  console.error('ÉCART :', problems.join(' ; '))
  process.exit(1)
}
console.log('OK : la simulation donne le même état que l’exécution réelle.')
