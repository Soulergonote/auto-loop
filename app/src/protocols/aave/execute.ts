import { encodeFunctionData, maxUint256, zeroAddress, type Address, type Hash, type Hex } from 'viem'
import { simulateContract, waitForTransactionReceipt } from '@wagmi/core'
import { walletWriteContract } from '../../chain/wallet'
import { wagmiConfig } from '../../chain/wagmi'
import { debtTokenAbi, erc20Abi, executorAbi, executorAbiV1, poolAbi, wrappedNativeAbi } from '../../chain/abi'
import { userTx } from '../../chain/send'
import { quoteSteps, type Quote } from '../../services/quotes/quotes'
import { signATokenPermit, signDelegation, type ExecutorSignature } from './signatures'
import { aTokensToApprove, swapCollateralArgs, type SwapCollateralPlan } from './swapCollateral'
import { swapDebtArgs, type SwapDebtPlan } from './swapDebt'

import type { Progress } from '../../chain/tx'
import { deadlineFromNow } from '../common'

export type OpenPlan = {
  chainId: number
  executor: Address
  /** contract version of `executor` (2 for every new deployment) */
  version?: 1 | 2
  /** v2: the call reverts if the account's health factor ends below this (1e18 = 1.00; 0 = no check) */
  minHealthFactor?: bigint
  user: Address
  collateral: Address
  debt: Address
  variableDebtToken: Address
  /** capital pulled from the wallet, in `capitalToken` (the collateral when not set) */
  initialCollateral: bigint
  /** v2: token of the capital; the debt asset is sold with the borrowed amount, any other token is swapped first */
  capitalToken?: Address
  /** native token to wrap into `capitalToken` (the chain's wrapped native) before the open: the capital itself */
  wrapNative?: bigint
  /** v2: swap of the capital to the collateral, when the capital is neither the collateral nor the debt asset */
  capitalQuote?: Quote
  debtAmount: bigint
  /** debt asset -> collateral; sells debtAmount (+ the capital when it is the debt asset) */
  quote: Quote
  /** allowance of the capital token to the executor */
  collateralAllowance: bigint
  borrowAllowance: bigint
  /** Aave pool, for the eMode switch */
  pool: Address
  /** eMode category to put the account in before opening (0 = leave eMode); undefined = already right */
  eModeTarget?: number
}

export type ClosePlan = {
  chainId: number
  executor: Address
  version?: 1 | 2
  /** v2: Morpho (no premium) or the Aave pool (premium); v1 always borrows from Aave */
  flashLender?: Address
  minHealthFactor?: bigint
  user: Address
  collateral: Address
  debt: Address
  aToken: Address
  full: boolean
  repayAmount: bigint
  collateralToWithdraw: bigint
  collateralToSell: bigint
  /** aTokens the executor will pull (current balance for a full close) */
  aTokensNeeded: bigint
  aTokenAllowance: bigint
  quote: Quote
}

/** v1 parameters (executors deployed before v2). */
export function openArgsV1(p: OpenPlan) {
  if (p.quote.route) throw new Error('Le contrat v1 ne fait qu’un swap : route Pendle impossible')
  return {
    collateralAsset: p.collateral,
    debtAsset: p.debt,
    initialCollateral: p.initialCollateral,
    debtAmount: p.debtAmount,
    swap: { router: p.quote.router, data: p.quote.data, minOut: p.quote.minOut },
  } as const
}

/** Token of the capital: the collateral unless the plan names another one. */
export const capitalTokenOf = (p: Pick<OpenPlan, 'capitalToken' | 'collateral'>): Address => p.capitalToken ?? p.collateral

/**
 * v2 parameters. The capital is the collateral, the debt asset (sold in the same swap as the borrowed amount) or
 * another token swapped to the collateral first; then one swap step from the debt asset to the collateral.
 */
export function openArgs(p: OpenPlan) {
  const capital = capitalTokenOf(p)
  const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase()
  const swapped = p.initialCollateral > 0n && !same(capital, p.collateral) && !same(capital, p.debt)
  if (swapped && !p.capitalQuote) throw new Error('Devis du capital manquant')
  if (swapped && p.capitalQuote!.sellAmount !== p.initialCollateral) throw new Error('Devis du capital pour un autre montant')
  const sold = p.debtAmount + (same(capital, p.debt) ? p.initialCollateral : 0n)
  if (p.quote.sellAmount !== sold) throw new Error('Devis pour un autre montant que l’emprunt')
  const cq = p.capitalQuote
  return {
    collateralAsset: p.collateral,
    debtAsset: p.debt,
    capitalToken: capital,
    capitalAmount: p.initialCollateral,
    capitalSteps: swapped ? quoteSteps(cq!, p.collateral) : [],
    debtAmount: p.debtAmount,
    steps: quoteSteps(p.quote, p.collateral),
    guard: { minHealthFactor: p.minHealthFactor ?? 0n, deadline: deadlineFromNow() },
  } as const
}

export function closeArgsV1(p: ClosePlan) {
  if (p.quote.route) throw new Error('Le contrat v1 ne fait qu’un swap : route Pendle impossible')
  return {
    collateralAsset: p.collateral,
    debtAsset: p.debt,
    repayAmount: p.full ? maxUint256 : p.repayAmount,
    collateralToWithdraw: p.full ? maxUint256 : p.collateralToWithdraw,
    collateralToSell: p.collateralToSell,
    swap: { router: p.quote.router, data: p.quote.data, minOut: p.quote.minOut },
  } as const
}

export function closeArgs(p: ClosePlan) {
  return {
    collateralAsset: p.collateral,
    debtAsset: p.debt,
    repayAmount: p.full ? maxUint256 : p.repayAmount,
    collateralToWithdraw: p.full ? maxUint256 : p.collateralToWithdraw,
    collateralToSell: p.collateralToSell,
    steps: quoteSteps(p.quote, p.debt),
    flashLender: p.flashLender ?? zeroAddress,
    guard: { minHealthFactor: p.full ? 0n : (p.minHealthFactor ?? 0n), deadline: deadlineFromNow() },
  } as const
}

type Call = { abi: typeof executorAbi | typeof executorAbiV1; functionName: string; args: readonly unknown[] }

/** The executor call of an open, for the plan's contract version, with or without the delegation signature. */
export function openCall(p: OpenPlan, sig?: ExecutorSignature): Call {
  const v1 = p.version === 1
  if (v1 && capitalTokenOf(p).toLowerCase() !== p.collateral.toLowerCase()) throw new Error('Le contrat v1 ne prend que le collatéral comme capital')
  const args = v1 ? openArgsV1(p) : openArgs(p)
  return { abi: v1 ? executorAbiV1 : executorAbi, functionName: sig ? 'openWithSig' : 'open', args: sig ? [args, sig] : [args] }
}

export function closeCall(p: ClosePlan, sig?: ExecutorSignature): Call {
  if (p.version !== 1 && !p.flashLender) throw new Error('Prêteur du flash loan non choisi')
  const v1 = p.version === 1
  const args = v1 ? closeArgsV1(p) : closeArgs(p)
  return { abi: v1 ? executorAbiV1 : executorAbi, functionName: sig ? 'closeWithSig' : 'close', args: sig ? [args, sig] : [args] }
}

export const encodeCall = (c: Call): Hex => encodeFunctionData(c as never)

/** Simulates then sends one executor call from the user's account. */
async function send(chainId: number, user: Address, executor: Address, c: Call, onStep: Progress, what: string): Promise<Hash> {
  onStep(`Simulation de ${what}…`)
  const { request } = await simulateContract(wagmiConfig, { chainId, account: user, address: executor, ...(c as object) } as never)
  onStep('Confirmation de la transaction dans le portefeuille…')
  return walletWriteContract(request as never)
}

async function approve(chainId: number, token: Address, spender: Address, amount: bigint, account: Address, onStep: Progress) {
  onStep('Approbation du capital (transaction)…')
  const { request } = await simulateContract(wagmiConfig, {
    chainId,
    account,
    address: token,
    abi: erc20Abi,
    functionName: 'approve',
    args: [spender, amount],
  })
  const hash = await walletWriteContract(request)
  await waitForTransactionReceipt(wagmiConfig, { chainId, hash })
}

/** Wraps the native capital (ETH → WETH…) in its own transaction, before the approval (wallets without batches). */
async function wrapNative(chainId: number, wrapped: Address, value: bigint, account: Address, onStep: Progress) {
  onStep('Conversion du token natif en sa version ERC-20 (transaction)…')
  const { request } = await simulateContract(wagmiConfig, { chainId, account, address: wrapped, abi: wrappedNativeAbi, functionName: 'deposit', value })
  const hash = await walletWriteContract(request)
  const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId, hash })
  if (receipt.status !== 'success') throw new Error('La conversion du token natif a échoué')
}

/**
 * Puts the account in eMode `categoryId` (0: leaves eMode), its own Aave setting: only the user can change it, not the
 * executor. Simulated first, so a switch Aave would refuse (debt not borrowable, health factor under 1) never reaches
 * the wallet; then one transaction, with the usual recap card.
 */
export async function switchEMode(p: { chainId: number; pool: Address; user: Address }, categoryId: number, onStep: Progress): Promise<Hash> {
  onStep(categoryId === 0 ? 'Sortie de l’eMode (transaction)…' : 'Activation de l’eMode (transaction)…')
  const { request } = await simulateContract(wagmiConfig, {
    chainId: p.chainId,
    account: p.user,
    address: p.pool,
    abi: poolAbi,
    functionName: 'setUserEMode',
    args: [categoryId],
  })
  const hash = await walletWriteContract(request)
  const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId: p.chainId, hash })
  if (receipt.status !== 'success') throw new Error('Le changement d’eMode a échoué')
  return hash
}

const setEMode = (p: OpenPlan, categoryId: number, onStep: Progress) => switchEMode(p, categoryId, onStep)

/** How the executor gets its allowance without a batch: a signature (an account without code) or transactions. */
export type SendOptions = { /** false: an account with code (a Safe), which cannot sign the protocol's messages */ sign?: boolean }

/** Sends the executor call and waits for it. */
async function sendAndWait(chainId: number, user: Address, executor: Address, c: Call, onStep: Progress, what: string): Promise<Hash> {
  const hash = await send(chainId, user, executor, c, onStep, what)
  onStep('En attente d’inclusion…')
  const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId, hash })
  if (receipt.status !== 'success') throw new Error('La transaction a échoué')
  return hash
}

/**
 * For an account that cannot sign (a Safe without batches): the allowance by a transaction, the call, then the
 * allowance back to what it was, whatever the call did.
 */
async function withAllowanceTx(
  p: { chainId: number; user: Address; executor: Address },
  a: { kind: 'erc20' | 'delegation'; token: Address; amount: bigint; previous: bigint; what: string },
  onStep: Progress,
  run: () => Promise<Hash>,
): Promise<Hash> {
  const set = (amount: bigint, what: string) =>
    userTx(
      { chainId: p.chainId, user: p.user },
      a.kind === 'erc20'
        ? { address: a.token, abi: erc20Abi, functionName: 'approve', args: [p.executor, amount] }
        : { address: a.token, abi: debtTokenAbi, functionName: 'approveDelegation', args: [p.executor, amount] },
      what,
      onStep,
    )
  await set(a.amount, a.what)
  try {
    return await run()
  } finally {
    await set(a.previous, a.kind === 'erc20' ? 'Retour de l’approbation à sa valeur d’avant' : 'Retour de la délégation à sa valeur d’avant')
  }
}

/**
 * Opens the position: eMode switch if needed, approval if needed, credit delegation if needed (a signature, or a
 * transaction taken back after the call for an account that cannot sign), then one transaction.
 */
export async function executeOpen(p: OpenPlan, onStep: Progress, opts: SendOptions = {}): Promise<Hash> {
  if (p.quote.simulated || p.capitalQuote?.simulated) throw new Error('Devis simulé : impossible à exécuter')
  openCall(p) // checks the plan before anything is signed
  if (p.eModeTarget !== undefined) await setEMode(p, p.eModeTarget, onStep)
  if (p.wrapNative) await wrapNative(p.chainId, capitalTokenOf(p), p.wrapNative, p.user, onStep)
  if (p.initialCollateral > 0n && p.collateralAllowance < p.initialCollateral) {
    await approve(p.chainId, capitalTokenOf(p), p.executor, p.initialCollateral, p.user, onStep)
  }

  const run = (sig?: ExecutorSignature) => sendAndWait(p.chainId, p.user, p.executor, openCall(p, sig), onStep, 'l’ouverture')
  if (p.borrowAllowance >= p.debtAmount) return run()
  if (opts.sign === false) {
    const a = { kind: 'delegation' as const, token: p.variableDebtToken, amount: p.debtAmount, previous: p.borrowAllowance, what: 'Délégation de crédit' }
    return withAllowanceTx(p, a, onStep, () => run())
  }
  onStep('Signature de la délégation de crédit…')
  return run(await signDelegation(p.chainId, p.user, p.variableDebtToken, p.executor, p.debtAmount))
}

/** Closes (fully or partially): aToken permit if needed (a signature, or a transaction taken back after), then one transaction. */
export async function executeClose(p: ClosePlan, onStep: Progress, opts: SendOptions = {}): Promise<Hash> {
  if (p.quote.simulated) throw new Error('Devis simulé : impossible à exécuter')
  const run = (sig?: ExecutorSignature) => sendAndWait(p.chainId, p.user, p.executor, closeCall(p, sig), onStep, 'la fermeture')
  if (p.aTokenAllowance >= p.aTokensNeeded) return run()
  // a little headroom: aToken balances grow every block
  const value = p.full ? (p.aTokensNeeded * 1001n) / 1000n : p.aTokensNeeded
  if (opts.sign === false) {
    const a = { kind: 'erc20' as const, token: p.aToken, amount: value, previous: p.aTokenAllowance, what: 'Approbation des aTokens' }
    return withAllowanceTx(p, a, onStep, () => run())
  }
  onStep('Signature de l’autorisation sur les aTokens…')
  return run(await signATokenPermit(p.chainId, p.user, p.aToken, p.executor, value))
}

export function swapCollateralCall(p: SwapCollateralPlan, sig?: ExecutorSignature): Call {
  const args = swapCollateralArgs(p)
  return { abi: executorAbi, functionName: sig ? 'swapCollateralWithSig' : 'swapCollateral', args: sig ? [args, sig] : [args] }
}

/** Changes the collateral: aToken permit if needed (a signature, or a transaction taken back after), then one transaction. */
export async function executeSwapCollateral(p: SwapCollateralPlan, onStep: Progress, opts: SendOptions = {}): Promise<Hash> {
  const need = aTokensToApprove(p)
  swapCollateralCall(p) // checks the plan before anything is signed
  const run = (sig?: ExecutorSignature) => sendAndWait(p.chainId, p.user, p.executor, swapCollateralCall(p, sig), onStep, 'du changement de collatéral')
  if (p.aTokenAllowance >= need) return run()
  if (opts.sign === false) {
    const a = { kind: 'erc20' as const, token: p.fromAToken, amount: need, previous: p.aTokenAllowance, what: 'Approbation des aTokens' }
    return withAllowanceTx(p, a, onStep, () => run())
  }
  onStep('Signature de l’autorisation sur les aTokens…')
  return run(await signATokenPermit(p.chainId, p.user, p.fromAToken, p.executor, need))
}

export function swapDebtCall(p: SwapDebtPlan, sig?: ExecutorSignature): Call {
  const args = swapDebtArgs(p)
  return { abi: executorAbi, functionName: sig ? 'swapDebtWithSig' : 'swapDebt', args: sig ? [args, sig] : [args] }
}

/** Changes the debt asset: credit delegation of the new one if needed (a signature, or a transaction taken back after), then one transaction. */
export async function executeSwapDebt(p: SwapDebtPlan, onStep: Progress, opts: SendOptions = {}): Promise<Hash> {
  swapDebtCall(p) // checks the plan before anything is signed
  const run = (sig?: ExecutorSignature) => sendAndWait(p.chainId, p.user, p.executor, swapDebtCall(p, sig), onStep, 'du changement de dette')
  if (p.borrowAllowance >= p.newDebtAmount) return run()
  if (opts.sign === false) {
    const a = { kind: 'delegation' as const, token: p.toDebtToken, amount: p.newDebtAmount, previous: p.borrowAllowance, what: 'Délégation d’emprunt' }
    return withAllowanceTx(p, a, onStep, () => run())
  }
  onStep('Signature de la délégation de crédit…')
  return run(await signDelegation(p.chainId, p.user, p.toDebtToken, p.executor, p.newDebtAmount))
}
