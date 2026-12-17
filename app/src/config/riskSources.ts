import type { Address } from 'viem'
import { arbitrum, avalanche, base, bsc, gnosis, linea, mainnet, megaeth, monad, optimism, plasma, polygon, sonic } from 'viem/chains'

/**
 * Where the app looks for Aave risk-parameter changes still to come (A14). Each market's governance PayloadsController
 * is found on chain (ACL admin = Executor, its owner = PayloadsController), so only what cannot be found that way is
 * listed here. Addresses from @bgd-labs/aave-address-book 4.44.22, Risk Council Safes read with `RISK_COUNCIL()` on
 * each market's RISK_STEWARD on 16 Dec 2026.
 */

/** Aave Governance v3 on Ethereum: the proposals (votes) whose payloads land on every network. */
export const AAVE_GOVERNANCE: Address = '0x9AEE0B04504CeF83A65AC3f0e838D0593BCb2BC7'

/** A proposal's page on Aave's governance app. */
export const proposalUrl = (id: number) => `https://vote.onaave.com/proposal/?proposalId=${id}`

/** IPFS gateway for a proposal's text (title): ipfs.io and dweb.link answer 429 to plain fetches since late 2026. CORS *. */
export const IPFS_GATEWAY = 'https://gateway.pinata.cloud/ipfs/'

export type RiskSources = {
  /** Edge (Chaos Labs) steward injectors: `checkUpkeep` tells whether an update from the risk oracle waits to be applied */
  edgeInjectors: Address[]
  /** the Safe that signs the manual Risk Steward updates (caps, rates, collateral and eMode parameters within bounds) */
  riskCouncil?: Address
}

/** By market id of config/aave.ts. A market not listed has its governance payloads only (SparkLend: none, Sky governs it). */
export const RISK_SOURCES: Record<string, RiskSources> = {
  ethereum: {
    edgeInjectors: [
      '0x83ab600cE8a61b43e1757b89C0589928f765c1C4', // Pendle eMode categories
      '0x15885A83936EB943e98EeFFb91e9A49040d93993', // Pendle PT discount rates
      '0x74dc6321A338420238CBD77abA5fEa8679393A66', // rate curves
    ],
    riskCouncil: '0x47c71dFEB55Ebaa431Ae3fbF99Ea50e0D3d30fA8',
  },
  'ethereum-prime': { edgeInjectors: ['0x834a5aC6e9D05b92F599A031941262F761c34859'], riskCouncil: '0x47c71dFEB55Ebaa431Ae3fbF99Ea50e0D3d30fA8' },
  arbitrum: { edgeInjectors: ['0x35d53dEB2F6f40Ea7af32B6F8BEd88eA966DF1D9'], riskCouncil: '0x3Be327F22eB4BD8042e6944073b8826dCf357Aa2' },
  base: { edgeInjectors: ['0x4f84A364B66Eb6280350da011829a6BD02B4712f'], riskCouncil: '0xfbeB4AcB31340bA4de9C87B11dfBf7e2bc8C0bF1' },
  avalanche: { edgeInjectors: ['0x54714FAc85b0bf627288CC3a186dE81A42f1D635'], riskCouncil: '0xCa66149425E7DC8f81276F6D80C4b486B9503D1a' },
  optimism: { edgeInjectors: ['0x54714FAc85b0bf627288CC3a186dE81A42f1D635'], riskCouncil: '0xCb86256A994f0c505c5e15c75BF85fdFEa0F2a56' },
  polygon: { edgeInjectors: ['0x54714FAc85b0bf627288CC3a186dE81A42f1D635'], riskCouncil: '0x2C40FB1ACe63084fc0bB95F83C31B5854C6C4cB5' },
  bnb: { edgeInjectors: ['0x54714FAc85b0bf627288CC3a186dE81A42f1D635'], riskCouncil: '0x126dc589cc75f17385dD95516F3F1788d862E7bc' },
  plasma: {
    edgeInjectors: [
      '0xdD56dE44d2d79eC97cEa1A0049c767A4ce97953e', // Pendle eMode categories
      '0x6E3748B753D38e33CC476aF63C9d220Af65b7fc4', // Pendle PT discount rates
    ],
    riskCouncil: '0xE71C189C7D8862EfDa0D9E031157199D2F3B4893',
  },
  linea: { edgeInjectors: ['0x55510C6fD37bcb9398260E49e57b63B31a5E9066'], riskCouncil: '0xF092A5aC5E284E7c433dAFE5b8B138bFcA53a4Ee' },
  sonic: { edgeInjectors: [], riskCouncil: '0x1dE39A17a9Fa8c76899fff37488482EEb7835d04' },
  gnosis: { edgeInjectors: ['0x394aDC8772DDD076BD3c5C545c4Edd3617C7d5e6'], riskCouncil: '0xF221B08dD10e0C68D74F035764931Baa3b030481' },
  megaeth: { edgeInjectors: [], riskCouncil: '0x36CF7a4377aAf1988E01a4b38224FC8D583E50A9' },
  // Monad: no Risk Steward in the address book yet; its governance payloads are still read
  monad: { edgeInjectors: [] },
}

/** Safe Transaction Service of each network (safe-config.safe.global, 16 Dec 2026): keyless, CORS *. */
export const SAFE_TX_SERVICE: Record<number, string> = {
  [mainnet.id]: 'https://api.safe.global/tx-service/eth',
  [arbitrum.id]: 'https://api.safe.global/tx-service/arb1',
  [base.id]: 'https://api.safe.global/tx-service/base',
  [avalanche.id]: 'https://api.safe.global/tx-service/avax',
  [optimism.id]: 'https://api.safe.global/tx-service/oeth',
  [polygon.id]: 'https://api.safe.global/tx-service/pol',
  [bsc.id]: 'https://api.safe.global/tx-service/bnb',
  [plasma.id]: 'https://api.safe.global/tx-service/plasma',
  [linea.id]: 'https://api.safe.global/tx-service/linea',
  [sonic.id]: 'https://api.safe.global/tx-service/sonic',
  [gnosis.id]: 'https://api.safe.global/tx-service/gno',
  [megaeth.id]: 'https://api.safe.global/tx-service/mega',
  [monad.id]: 'https://api.safe.global/tx-service/monad',
}

/**
 * RPC used to replay changes (`eth_simulateV1`) where the app's usual RPC lacks it. Checked 16 Dec 2026: PublicNode
 * answers it on Ethereum, Base, Arbitrum, BNB, Optimism, Polygon, Gnosis, Linea and Sonic, rpc.plasma.to on Plasma;
 * MegaETH's own RPC refuses it but dRPC answers (CORS open to the app). Nobody answers it on Avalanche and Monad.
 */
export const SIMULATION_RPCS: Record<number, string> = {
  [megaeth.id]: 'https://megaeth.drpc.org',
}

/** Networks where no keyless RPC replays a change: changes are listed without their effect. */
export const NO_SIMULATION = new Set<number>([avalanche.id, monad.id])
