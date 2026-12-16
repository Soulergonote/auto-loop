/**
 * A13 « Sortie suivie »: measures, with real quotes, the share of a position closable today within 0.5 % of loss
 * (domain/exitDepth.ts). The same routes as « Fermer »: aggregators, the GSM for GHO, Pendle for a PT (sale, or
 * redemption after maturity), and two steps through a hub. Runs in the browser (Positions) and in Node (the daily
 * reading, scripts/exit-history.ts).
 */
import type { Address } from 'viem'
import type { Token } from '../config'
import { closableShare, transientError, type ExitDepth, type ExitProbe } from '../domain/exitDepth'
import { exitSellAmount } from '../domain/exitCheck'
import { swapLoss } from '../domain/economics'
import type { Side } from '../domain/math'
import { getQuote, quoteLabel, type Quote } from './quotes/quotes'

export type ExitProtocol = 'aave' | 'morpho' | 'aavev4'

/** A position as the exit sees it: its biggest collateral sold for its biggest debt, at the protocol's oracle. */
export type ExitTarget = {
  protocol: ExitProtocol
  chainId: number
  /** Aave v3 market id, Morpho market id, Aave v4 spoke address */
  place: string
  collateral: Token
  debt: Token
  sides: { collateral: Side; debt: Side }
  /** the whole debt, USD 1e8 */
  debtBase: bigint
  /** the contract that holds the tokens during the swap (the close's quote taker) */
  taker: Address
  /** tokens a route in two steps may go through */
  hubs: Token[]
}

/** The key a position's readings are stored under, in the browser and in the daily file: no address, no amount. */
export const exitKey = (t: Pick<ExitTarget, 'protocol' | 'chainId' | 'place' | 'collateral' | 'debt'>) =>
  `${t.protocol}:${t.chainId}:${t.place}:${t.collateral.address}:${t.debt.address}`.toLowerCase()

/** The slippage the probes are quoted with: it only sets each step's minimum, not the measured loss. */
const PROBE_SLIPPAGE_BPS = 50n

/** A reading could not be made (an API down or rate-limited): nothing is stored for the day. */
export class ExitUnmeasured extends Error {}

/** Who quoted it, as shown: « KyberSwap », « GSM GHO + KyberSwap », « Velora par USDC ». */
export const exitRouteLabel = (q: Quote) => `${quoteLabel(q)}${q.hub ? ` par ${q.hub.token.symbol}` : ''}`

export async function measureExit(t: ExitTarget, signal?: AbortSignal): Promise<ExitDepth> {
  const full = exitSellAmount(t.debtBase, t.sides.collateral)
  if (full <= 0n) return { share: 1, full: { fraction: 1, loss: 0 } }
  const probe = async (fraction: number): Promise<ExitProbe> => {
    const sellAmount = (full * BigInt(Math.round(fraction * 1e6))) / 1_000_000n
    let q: Quote
    try {
      q = await getQuote(
        {
          aggregator: 'best',
          chainId: t.chainId,
          sell: t.collateral,
          buy: t.debt,
          sellAmount,
          taker: t.taker,
          slippageBps: PROBE_SLIPPAGE_BPS,
          oracle: { sell: t.sides.collateral, buy: t.sides.debt },
          hubs: t.hubs,
        },
        signal,
      )
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (signal?.aborted || transientError(message)) throw new ExitUnmeasured(message)
      return { fraction, error: message }
    }
    // a simulated quote is the oracle's price, not a route: the reason it stands in is the answer
    if (q.simulated) {
      const reason = q.fallbackReason ?? 'aucun devis'
      if (transientError(reason)) throw new ExitUnmeasured(reason)
      return { fraction, error: reason }
    }
    return { fraction, loss: swapLoss(sellAmount, t.sides.collateral, q.buyAmount, t.sides.debt), route: exitRouteLabel(q) }
  }
  return closableShare(probe)
}
