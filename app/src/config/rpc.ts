import type { Chain } from 'viem'
import {
  arbitrum,
  arc,
  avalanche,
  base,
  bsc,
  gnosis,
  hyperEvm,
  linea,
  mainnet,
  mantle,
  megaeth,
  monad,
  optimism,
  plasma,
  polygon,
  robinhood,
  sonic,
  unichain,
} from 'viem/chains'

/**
 * RPC per chain: VITE_RPC_URL_<chainId> if set (VITE_RPC_URL for Base, e.g. a local anvil fork), otherwise the
 * PublicNode endpoint with the chain's default public RPC as fallback. All keyless and callable from a browser.
 */
const PUBLICNODE: Record<number, string> = {
  [mainnet.id]: 'https://ethereum-rpc.publicnode.com',
  [arbitrum.id]: 'https://arbitrum-one-rpc.publicnode.com',
  [base.id]: 'https://base-rpc.publicnode.com',
  [avalanche.id]: 'https://avalanche-c-chain-rpc.publicnode.com',
  [optimism.id]: 'https://optimism-rpc.publicnode.com',
  [polygon.id]: 'https://polygon-bor-rpc.publicnode.com',
  [bsc.id]: 'https://bsc-rpc.publicnode.com',
  [gnosis.id]: 'https://gnosis-rpc.publicnode.com',
  [mantle.id]: 'https://mantle-rpc.publicnode.com',
  [linea.id]: 'https://linea-rpc.publicnode.com',
  [sonic.id]: 'https://sonic-rpc.publicnode.com',
  [unichain.id]: 'https://unichain-rpc.publicnode.com',
  [hyperEvm.id]: 'https://hyperliquid-rpc.publicnode.com',
  [robinhood.id]: 'https://robinhood-rpc.publicnode.com',
}

export function rpcUrls(chain: Chain): string[] {
  const env = import.meta.env as Record<string, string | undefined>
  const override = env[`VITE_RPC_URL_${chain.id}`] || (chain.id === base.id ? env.VITE_RPC_URL : undefined)
  if (override) return [override]
  // without a PublicNode endpoint, every public RPC of the chain in turn (Arc lists four)
  return PUBLICNODE[chain.id] ? [PUBLICNODE[chain.id], chain.rpcUrls.default.http[0]] : [...chain.rpcUrls.default.http]
}

/**
 * Keyless RPCs that answer calls at an old block (PublicNode refuses them without a token), for the share-price growth
 * of vault tokens (services/yield/vaults.ts). Checked 12 Nov 2026: state 7 and 30 days back, CORS open to the app's origin.
 */
export const ARCHIVE_RPCS: Record<number, string[]> = {
  [mainnet.id]: ['https://eth.drpc.org', 'https://mainnet.gateway.tenderly.co', 'https://eth-mainnet.public.blastapi.io'],
  [base.id]: ['https://base.drpc.org', 'https://base.gateway.tenderly.co', 'https://mainnet.base.org'],
  [avalanche.id]: ['https://api.avax.network/ext/bc/C/rpc', 'https://avalanche-mainnet.gateway.tenderly.co'],
  // the chain's own RPC keeps under a day of state; dRPC answers 30 days back (CORS *), checked 12 Nov 2026
  [robinhood.id]: ['https://robinhood.drpc.org'],
  // D8: every other network of the app, for the yield of any ERC-4626 collateral; each answered 31 days back, CORS open
  // to the app's origin, checked 22 Dec 2026 (Arbitrum and BNB: only Blast; the official RPCs keep a few days of state)
  [optimism.id]: ['https://mainnet.optimism.io', 'https://optimism.drpc.org'],
  [bsc.id]: ['https://bsc-mainnet.public.blastapi.io', 'https://bsc.drpc.org'],
  [gnosis.id]: ['https://rpc.gnosischain.com', 'https://gnosis.drpc.org'],
  [unichain.id]: ['https://mainnet.unichain.org', 'https://unichain.drpc.org'],
  [polygon.id]: ['https://polygon.drpc.org'],
  [monad.id]: ['https://rpc.monad.xyz', 'https://rpc1.monad.xyz'],
  [sonic.id]: ['https://rpc.soniclabs.com', 'https://sonic.drpc.org'],
  [hyperEvm.id]: ['https://rpc.hyperliquid.xyz/evm', 'https://hyperliquid.drpc.org'],
  [megaeth.id]: ['https://mainnet.megaeth.com/rpc', 'https://megaeth.drpc.org'],
  [mantle.id]: ['https://rpc.mantle.xyz'],
  [arc.id]: ['https://arc.drpc.org'],
  [plasma.id]: ['https://rpc.plasma.to'],
  [arbitrum.id]: ['https://arbitrum-one.public.blastapi.io'],
  [linea.id]: ['https://rpc.linea.build', 'https://linea.drpc.org'],
}

/**
 * Keyless RPCs that answer eth_getLogs on old blocks, for the real-gain history of a Morpho position (positions/history.ts):
 * PublicNode refuses logs older than a few months without a token. Tenderly gateways answer any block, 1,000 blocks per
 * request, CORS *. Checked 26 Nov 2026.
 */
export const ARCHIVE_LOG_RPCS: Record<number, { url: string; maxBlocks: number }> = {
  [mainnet.id]: { url: 'https://mainnet.gateway.tenderly.co', maxBlocks: 1000 },
  [base.id]: { url: 'https://base.gateway.tenderly.co', maxBlocks: 1000 },
  [arbitrum.id]: { url: 'https://arbitrum.gateway.tenderly.co', maxBlocks: 1000 },
  [optimism.id]: { url: 'https://optimism.gateway.tenderly.co', maxBlocks: 1000 },
  [polygon.id]: { url: 'https://polygon.gateway.tenderly.co', maxBlocks: 1000 },
  [unichain.id]: { url: 'https://unichain.gateway.tenderly.co', maxBlocks: 1000 },
}

/**
 * Protected RPCs proposed on Ethereum (F7): the transaction goes to builders without passing through the public
 * mempool, so a big swap cannot be sandwiched. Both keyless, both answer eth_chainId 0x1 (checked 15 Nov 2026).
 * Useless on L2s with a sequencer (no public mempool).
 */
export const PROTECTED_RPCS = [
  { id: 'mevblocker', label: 'MEV Blocker', url: 'https://rpc.mevblocker.io' },
  { id: 'flashbots', label: 'Flashbots Protect', url: 'https://rpc.flashbots.net' },
] as const
export type ProtectedRpc = (typeof PROTECTED_RPCS)[number]

/** Parameters of wallet_addEthereumChain that add a protected RPC to Ethereum in the wallet. Pure, tested. */
export function protectedChainParams(rpc: ProtectedRpc) {
  return {
    chainId: `0x${mainnet.id.toString(16)}`,
    chainName: `Ethereum (${rpc.label})`,
    nativeCurrency: mainnet.nativeCurrency,
    rpcUrls: [rpc.url],
    blockExplorerUrls: [mainnet.blockExplorers.default.url],
  }
}
