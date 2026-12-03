/**
 * LeverageExecutorMorpho calls: open, close, roll (market to market) and refinance (Aave v3 <-> Morpho), sent with the Morpho authorization the
 * contract needs (to borrow and withdraw for the user) granted and revoked inside the same transaction:
 *   - a wallet that sends atomic batches: setAuthorization(executor, true), the call, setAuthorization(executor,
 *     false), all or nothing, plus the exact capital approval and its reset;
 *   - otherwise two EIP-712 signatures (grant with nonce n, revoke with nonce n + 1, 20 minutes) handed to the
 *     contract's `*WithAuth` function, which reverts if the authorization is still there at the end.
 * An account that already authorized the executor for good is served with the plain call.
 */
import { decodeEventLog, encodeFunctionData, maxUint256, type Address, type Hash, type Hex, type Log } from 'viem'
import { simulateContract, waitForTransactionReceipt } from '@wagmi/core'
import { walletSignTypedData, walletWriteContract } from '../../chain/wallet'
import { wagmiConfig } from '../../chain/wagmi'
import { debtTokenAbi, erc20Abi, morphoAbi, morphoExecutorAbi, poolAbi } from '../../chain/abi'
import type { MorphoNet } from '../../config'
import { quoteSteps, type Quote } from '../../services/quotes/quotes'
import { authorizationTypedData, type MarketParams } from './markets'
import { allowanceCalls, type BatchCall } from '../../chain/batch'
import { receiptLogs, sendBatchTx, sendExecutorCall, userTx } from '../../chain/send'
import { deadlineFromNow, splitSignature, guardOf as guard, hfText as hf, liveQuote as live, sameAddress as same, type Step } from '../common'
import type { Progress } from '../../chain/tx'
import type { TokenInfo } from '../../chain/outcome'
import { fmtAmount } from '../../ui/format'
import { signATokenPermit, signDelegation, type ExecutorSignature } from '../aave/signatures'

/** What every Morpho action needs to be sent. */
export type MorphoTx = {
  net: MorphoNet
  executor: Address
  user: Address
  /** the executor is authorized on Morpho for good already: no grant / revoke */
  authorized: boolean
  /** 1e18 = 1.00 */
  minHealthFactor: bigint
}

export type MorphoOpenPlan = MorphoTx & {
  market: MarketParams
  capitalToken: Address
  capitalAmount: bigint
  /** capital → collateral, when the capital is neither the collateral nor the loan token */
  capitalQuote?: Quote
  debtAmount: bigint
  /** loan token (borrowed + capital in loan token) → collateral */
  quote?: Quote
  capitalAllowance: bigint
}

export type MorphoClosePlan = MorphoTx & {
  market: MarketParams
  /** maxUint256 = everything, repaid by shares */
  repayAmount: bigint
  collateralToWithdraw: bigint
  collateralToSell: bigint
  quote?: Quote
}

export type MorphoRollPlan = MorphoTx & {
  from: MarketParams
  to: MarketParams
  repayAmount: bigint
  collateralToMove: bigint
  /** from.collateral → to.collateral; none when both markets share the collateral */
  quote?: Quote
}

/**
 * Aave v3 <-> Morpho, same collateral and loan token. From Aave the executor takes the collateral's aTokens (approval
 * or permit), to Aave it borrows for the user (credit delegation, approval or signature).
 */
export type MorphoRefinancePlan = MorphoTx & {
  pool: Address
  market: MarketParams
  toMorpho: boolean
  /** maxUint256 = everything (the Aave debt read in the transaction, or every Morpho share) */
  debtAmount: bigint
  collateralAmount: bigint
  /** the aToken of the collateral (to Morpho) or the variable debt token of the loan (to Aave), what it needs and has */
  aave: { token: Address; need: bigint; allowance: bigint }
  /** eMode to switch the Aave account to first (to Aave, an empty account only) */
  eModeTarget?: number
}

export function morphoOpenArgs(p: MorphoOpenPlan) {
  const m = p.market
  const capIsColl = same(p.capitalToken, m.collateralToken)
  const capIsLoan = same(p.capitalToken, m.loanToken)
  let capitalSteps: Step[] = []
  if (p.capitalAmount > 0n && !capIsColl && !capIsLoan) {
    const cq = live(p.capitalQuote, 'du capital')
    if (cq.sellAmount !== p.capitalAmount) throw new Error('Devis du capital pour un autre montant')
    capitalSteps = quoteSteps(cq, m.collateralToken)
  }
  const sold = p.debtAmount + (capIsLoan ? p.capitalAmount : 0n)
  let steps: Step[] = []
  if (sold > 0n) {
    const q = live(p.quote, 'de l’emprunt')
    if (q.sellAmount !== sold) throw new Error('Devis pour un autre montant que l’emprunt')
    steps = quoteSteps(q, m.collateralToken)
  }
  return {
    market: m,
    capitalToken: p.capitalAmount > 0n ? p.capitalToken : m.collateralToken,
    capitalAmount: p.capitalAmount,
    capitalSteps,
    debtAmount: p.debtAmount,
    steps,
    guard: guard(p.minHealthFactor),
  }
}

export function morphoCloseArgs(p: MorphoClosePlan) {
  let steps: Step[] = []
  if (p.collateralToSell > 0n) {
    const q = live(p.quote, 'de la vente')
    if (q.sellAmount !== p.collateralToSell) throw new Error('Devis pour un autre montant que le collatéral vendu')
    steps = quoteSteps(q, p.market.loanToken)
  }
  return {
    market: p.market,
    repayAmount: p.repayAmount,
    collateralToWithdraw: p.collateralToWithdraw,
    collateralToSell: p.collateralToSell,
    steps,
    guard: guard(p.minHealthFactor),
  }
}

export function morphoRollArgs(p: MorphoRollPlan) {
  if (!same(p.from.loanToken, p.to.loanToken)) throw new Error('Les deux marchés doivent prêter le même token')
  let steps: Step[] = []
  if (!same(p.from.collateralToken, p.to.collateralToken)) {
    const q = live(p.quote, 'du changement de collatéral')
    if (q.sellAmount !== p.collateralToMove) throw new Error('Devis pour un autre montant que le collatéral déplacé')
    steps = quoteSteps(q, p.to.collateralToken)
  }
  return { from: p.from, to: p.to, repayAmount: p.repayAmount, collateralToMove: p.collateralToMove, steps, guard: guard(p.minHealthFactor) }
}

export function morphoRefinanceArgs(p: MorphoRefinancePlan) {
  if (same(p.market.collateralToken, p.market.loanToken)) throw new Error('Collatéral et dette identiques')
  if (p.debtAmount === 0n || p.collateralAmount === 0n) throw new Error('Rien à déplacer')
  return {
    pool: p.pool,
    market: p.market,
    toMorpho: p.toMorpho,
    debtAmount: p.debtAmount,
    collateralAmount: p.collateralAmount,
    guard: guard(p.minHealthFactor),
  }
}

/**
 * What the executor may take on Aave: the aTokens or the debt read now, plus 0.1 % for the interest until the
 * transaction lands (the contract moves what is there at that moment).
 */
export const withInterestMargin = (x: bigint) => x + x / 1000n + 1n

type Action =
  | { name: 'open'; args: ReturnType<typeof morphoOpenArgs> }
  | { name: 'close'; args: ReturnType<typeof morphoCloseArgs> }
  | { name: 'roll'; args: ReturnType<typeof morphoRollArgs> }
  | { name: 'refinance'; args: ReturnType<typeof morphoRefinanceArgs> }

export const openAction = (p: MorphoOpenPlan): Action => ({ name: 'open', args: morphoOpenArgs(p) })
export const closeAction = (p: MorphoClosePlan): Action => ({ name: 'close', args: morphoCloseArgs(p) })
export const rollAction = (p: MorphoRollPlan): Action => ({ name: 'roll', args: morphoRollArgs(p) })
export const refinanceAction = (p: MorphoRefinancePlan): Action => ({ name: 'refinance', args: morphoRefinanceArgs(p) })

export type AuthSigs = { nonce: bigint; deadline: bigint; grant: { v: number; r: Hex; s: Hex }; revoke: { v: number; r: Hex; s: Hex } }

/** No Aave signature: `refinanceWithAuth` skips it (deadline 0). */
export const NO_AAVE_SIG: ExecutorSignature = { value: 0n, deadline: 0n, v: 0, r: `0x${'0'.repeat(64)}`, s: `0x${'0'.repeat(64)}` }

const callArgs = (a: Action, auth?: AuthSigs, aaveSig?: ExecutorSignature) =>
  (auth ? (a.name === 'refinance' ? [a.args, auth, aaveSig ?? NO_AAVE_SIG] : [a.args, auth]) : [a.args]) as never

/** Calldata of the action, plain or with the two authorization signatures (and the Aave one for a refinance). */
export function encodeAction(a: Action, auth?: AuthSigs, aaveSig?: ExecutorSignature): Hex {
  const fn = (auth ? `${a.name}WithAuth` : a.name) as 'open'
  return encodeFunctionData({ abi: morphoExecutorAbi, functionName: fn, args: callArgs(a, auth, aaveSig) })
}

/** Grant (nonce n) and revoke (nonce n + 1) signatures for the executor, valid 20 minutes. */
export async function signAuthorizations(
  tx: Pick<MorphoTx, 'user' | 'executor'> & { net: Pick<MorphoNet, 'chain' | 'morpho'> },
  nonce: bigint,
  onStep: Progress,
): Promise<AuthSigs> {
  const deadline = deadlineFromNow()
  const base = { authorizer: tx.user, authorized: tx.executor, deadline }
  onStep('Signature 1/2 : autoriser le contrat sur Morpho pour cette transaction…')
  const grant = await walletSignTypedData({
    chainId: tx.net.chain.id,
    account: tx.user,
    ...authorizationTypedData(tx.net.chain.id, tx.net.morpho, { ...base, isAuthorized: true, nonce }),
  })
  onStep('Signature 2/2 : retirer cette autorisation à la fin de la transaction…')
  const revoke = await walletSignTypedData({
    chainId: tx.net.chain.id,
    account: tx.user,
    ...authorizationTypedData(tx.net.chain.id, tx.net.morpho, { ...base, isAuthorized: false, nonce: nonce + 1n }),
  })
  return { nonce, deadline, grant: splitSignature(grant), revoke: splitSignature(revoke) }
}

const LABELS = {
  open: 'Ouvrir : flash loan Morpho, swap, dépôt et emprunt',
  close: 'Fermer : flash loan Morpho, remboursement, retrait et swap',
  roll: 'Changer de marché : flash loan, remboursement, retrait, swap, dépôt et emprunt',
  refinance: 'Refinancer : flash loan Morpho, remboursement, déplacement du collatéral et emprunt',
}

/** The batch: exact capital approval, grant, the call, revoke, approval back. */
export function morphoBatchCalls(tx: MorphoTx, a: Action, capital?: { token: Address; amount: bigint; allowance: bigint }): BatchCall[] {
  const auth = (on: boolean): BatchCall => ({
    to: tx.net.morpho,
    data: encodeFunctionData({ abi: morphoAbi, functionName: 'setAuthorization', args: [tx.executor, on] }),
    label: on ? 'Autoriser le contrat sur Morpho (le temps du lot)' : 'Retirer l’autorisation du contrat sur Morpho',
  })
  const cap = capital
    ? allowanceCalls('erc20', capital.token, tx.executor, capital.amount, capital.allowance, {
        set: 'Autoriser le contrat à prendre le capital (montant exact)',
        reset: 'Remettre l’autorisation du capital à sa valeur',
      })
    : { before: [], after: [] }
  return [
    ...cap.before,
    ...(tx.authorized ? [] : [auth(true)]),
    { to: tx.executor, data: encodeAction(a), label: LABELS[a.name] },
    ...(tx.authorized ? [] : [auth(false)]),
    ...cap.after,
  ]
}

/** The refinance batch: eMode, the Aave approval or delegation (exact), grant, the call, revoke, Aave allowance back. */
export function refinanceBatchCalls(p: MorphoRefinancePlan): BatchCall[] {
  const a = p.toMorpho
    ? allowanceCalls('erc20', p.aave.token, p.executor, p.aave.need, p.aave.allowance, {
        set: 'Autoriser le contrat à prendre le collatéral déposé sur Aave',
        reset: 'Remettre l’autorisation du collatéral Aave à sa valeur',
      })
    : allowanceCalls('delegation', p.aave.token, p.executor, p.aave.need, p.aave.allowance, {
        set: 'Déléguer l’emprunt sur Aave au contrat (montant de la dette)',
        reset: 'Remettre la délégation d’emprunt à sa valeur',
      })
  const emode: BatchCall[] =
    p.eModeTarget !== undefined
      ? [{ to: p.pool, data: encodeFunctionData({ abi: poolAbi, functionName: 'setUserEMode', args: [p.eModeTarget] }), label: 'Activer l’eMode sur Aave' }]
      : []
  return [...emode, ...a.before, ...morphoBatchCalls(p, refinanceAction(p)), ...a.after]
}

const sender = (tx: MorphoTx) => ({ chainId: tx.net.chain.id, user: tx.user })

/** For an account that cannot sign (a Safe without batches): the executor's Morpho authorization by transaction. */
const setAuthorization = (tx: MorphoTx, on: boolean, onStep: Progress) =>
  userTx(
    sender(tx),
    { address: tx.net.morpho, abi: morphoAbi, functionName: 'setAuthorization', args: [tx.executor, on] },
    on ? 'Autorisation du contrat sur Morpho' : 'Retrait de l’autorisation Morpho',
    onStep,
  )

/**
 * Without signatures: grants by transaction, runs `send` (the plain call), then revokes whatever it did, plus any
 * `undo` given (allowances back), last in first out.
 */
async function withTransactions(tx: MorphoTx, authorized: boolean, onStep: Progress, send: () => Promise<Hash>, undo: (() => Promise<unknown>)[] = []) {
  if (!authorized) {
    await setAuthorization(tx, true, onStep)
    undo.push(() => setAuthorization(tx, false, onStep))
  }
  try {
    return await send()
  } finally {
    for (const u of undo.reverse()) await u()
  }
}

/**
 * Sends the action. `batch`: one atomic confirmation. Otherwise: capital approval (transaction) when needed, the two
 * signatures unless the executor is already authorized, then the call, simulated first. `permit: false` (an account
 * with code, a Safe, which cannot sign): the authorization by transaction, the plain call, the authorization taken
 * back by transaction.
 */
export async function executeMorpho(
  tx: MorphoTx,
  a: Action,
  opts: { batch: boolean; nonce: bigint; permit?: boolean; capital?: { token: Address; amount: bigint; allowance: bigint } },
  onStep: Progress,
): Promise<Hash> {
  if (opts.batch) return sendBatchTx(sender(tx), morphoBatchCalls(tx, a, opts.capital), onStep, tx.executor)
  if (opts.capital && opts.capital.amount > 0n && opts.capital.allowance < opts.capital.amount)
    await userTx(
      sender(tx),
      { address: opts.capital.token, abi: erc20Abi, functionName: 'approve', args: [tx.executor, opts.capital.amount] },
      'Approbation du capital',
      onStep,
    )
  if (opts.permit === false) return withTransactions(tx, tx.authorized, onStep, () => sendAction(tx, a, onStep))
  const auth = tx.authorized ? undefined : await signAuthorizations(tx, opts.nonce, onStep)
  return sendAction(tx, a, onStep, auth)
}

/** Simulates then sends the executor call, waits for it. */
const sendAction = (tx: MorphoTx, a: Action, onStep: Progress, auth?: AuthSigs, aaveSig?: ExecutorSignature): Promise<Hash> =>
  sendExecutorCall(
    sender(tx),
    { address: tx.executor, abi: morphoExecutorAbi, functionName: auth ? `${a.name}WithAuth` : a.name, args: callArgs(a, auth, aaveSig) },
    onStep,
  )

/**
 * Refinances. `batch`: one atomic confirmation. Otherwise: the eMode switch when needed (transaction), the Aave
 * permit or delegation signature (a transaction when the executor is authorized on Morpho for good, the plain call
 * takes no signature), the two Morpho signatures, then the call. `permit: false` (a Safe): every allowance by
 * transaction, the plain call, then the Morpho authorization and the Aave allowance back.
 */
export async function executeRefinance(p: MorphoRefinancePlan, opts: { batch: boolean; nonce: bigint; permit?: boolean }, onStep: Progress): Promise<Hash> {
  const a = refinanceAction(p) // checks the plan before anything is signed
  const chainId = p.net.chain.id
  if (opts.batch) return sendBatchTx(sender(p), refinanceBatchCalls(p), onStep, p.executor)
  // transactions of the user's own on Aave: eMode, approval, delegation
  if (p.eModeTarget !== undefined)
    await userTx(sender(p), { address: p.pool, abi: poolAbi, functionName: 'setUserEMode', args: [p.eModeTarget] }, 'Activation de l’eMode', onStep)
  const aaveTx = (amount: bigint, what: string) =>
    userTx(
      sender(p),
      p.toMorpho
        ? { address: p.aave.token, abi: erc20Abi, functionName: 'approve', args: [p.executor, amount] }
        : { address: p.aave.token, abi: debtTokenAbi, functionName: 'approveDelegation', args: [p.executor, amount] },
      what,
      onStep,
    )
  const aaveWhat = p.toMorpho ? 'Approbation du collatéral Aave' : 'Délégation d’emprunt Aave'
  if (opts.permit === false) {
    const undo: (() => Promise<unknown>)[] = []
    if (p.aave.need > p.aave.allowance) {
      await aaveTx(p.aave.need, aaveWhat)
      undo.push(() => aaveTx(p.aave.allowance, `${aaveWhat} : retour à sa valeur d’avant`))
    }
    return withTransactions(p, p.authorized, onStep, () => sendAction(p, a, onStep), undo)
  }
  let aaveSig: ExecutorSignature | undefined
  if (p.aave.need > p.aave.allowance) {
    if (p.authorized) await aaveTx(p.aave.need, aaveWhat)
    else {
      onStep(p.toMorpho ? 'Signature : autoriser le contrat à prendre le collatéral sur Aave…' : 'Signature : déléguer l’emprunt sur Aave au contrat…')
      aaveSig = p.toMorpho
        ? await signATokenPermit(chainId, p.user, p.aave.token, p.executor, p.aave.need)
        : await signDelegation(chainId, p.user, p.aave.token, p.executor, p.aave.need)
    }
  }
  const auth = p.authorized ? undefined : await signAuthorizations(p, opts.nonce, onStep)
  return sendAction(p, a, onStep, auth, aaveSig)
}

/** Removes a permanent authorization of the executor (one transaction). */
export async function revokeMorphoAuthorization(net: MorphoNet, user: Address, executor: Address): Promise<Hash> {
  const { request } = await simulateContract(wagmiConfig, {
    chainId: net.chain.id,
    account: user,
    address: net.morpho,
    abi: morphoAbi,
    functionName: 'setAuthorization',
    args: [executor, false],
  })
  const hash = await walletWriteContract(request)
  await waitForTransactionReceipt(wagmiConfig, { chainId: net.chain.id, hash })
  return hash
}

// ---------------------------------------------------------------------------------------------------------------------
// What the transaction really did (contract events)
// ---------------------------------------------------------------------------------------------------------------------

export type MorphoOutcome =
  | { kind: 'open'; supplied: bigint; borrowed: bigint; healthFactor: bigint }
  | { kind: 'close'; debtRepaid: bigint; collateralWithdrawn: bigint; collateralReturned: bigint; loanReturned: bigint; healthFactor: bigint }
  | { kind: 'roll'; debtRepaid: bigint; collateralWithdrawn: bigint; collateralSupplied: bigint; debtBorrowed: bigint; healthFactor: bigint }
  | { kind: 'refinance'; toMorpho: boolean; debtMoved: bigint; collateralMoved: bigint; healthFactor: bigint }

/** The executor's own event for `user` in these logs. */
export function decodeMorphoOutcome(logs: Log[], executor: Address, user: Address): MorphoOutcome | undefined {
  for (const l of logs) {
    if (!same(l.address, executor)) continue
    try {
      const e = decodeEventLog({ abi: morphoExecutorAbi, data: l.data, topics: l.topics })
      if (!('user' in e.args) || !same(e.args.user as Address, user)) continue
      if (e.eventName === 'PositionOpened')
        return { kind: 'open', supplied: e.args.collateralSupplied, borrowed: e.args.debtBorrowed, healthFactor: e.args.healthFactor }
      if (e.eventName === 'PositionClosed') return { kind: 'close', ...e.args.result }
      if (e.eventName === 'PositionRolled') return { kind: 'roll', ...e.args.result }
      if (e.eventName === 'Refinanced') return { kind: 'refinance', toMorpho: e.args.toMorpho, ...e.args.result }
    } catch {
      // another event of the executor (Swapped)
    }
  }
  return undefined
}

export async function readMorphoOutcome(chainId: number, hash: Hash, executor: Address, user: Address): Promise<MorphoOutcome | undefined> {
  const logs = await receiptLogs(chainId, hash)
  return logs && decodeMorphoOutcome(logs, executor, user)
}

export function morphoOutcomeLines(o: MorphoOutcome, collateral: TokenInfo, loan: TokenInfo, to?: TokenInfo): string[] {
  const c = (x: bigint, t = collateral) => `${fmtAmount(x, t.decimals)} ${t.symbol}`
  const l = (x: bigint) => `${fmtAmount(x, loan.decimals)} ${loan.symbol}`
  if (o.kind === 'open') return [`Déposé : ${c(o.supplied)}`, `Emprunté : ${l(o.borrowed)}`, `Health factor : ${hf(o.healthFactor)}`]
  if (o.kind === 'close')
    return [
      `Remboursé : ${l(o.debtRepaid)}`,
      `Collatéral retiré : ${c(o.collateralWithdrawn)}`,
      ...(o.collateralReturned > 0n ? [`Rendu : ${c(o.collateralReturned)}`] : []),
      ...(o.loanReturned > 0n ? [`Rendu : ${l(o.loanReturned)}`] : []),
      `Health factor : ${hf(o.healthFactor)}`,
    ]
  if (o.kind === 'refinance')
    return [
      `Dette déplacée ${o.toMorpho ? 'd’Aave vers Morpho' : 'de Morpho vers Aave'} : ${l(o.debtMoved)}`,
      `Collatéral déplacé : ${c(o.collateralMoved)}`,
      `Health factor ${o.toMorpho ? 'sur Morpho' : 'du compte Aave'} : ${hf(o.healthFactor)}`,
    ]
  return [
    `Remboursé sur l’ancien marché : ${l(o.debtRepaid)}`,
    `Collatéral retiré : ${c(o.collateralWithdrawn)}`,
    `Déposé sur le nouveau marché : ${c(o.collateralSupplied, to ?? collateral)}`,
    `Emprunté sur le nouveau marché : ${l(o.debtBorrowed)}`,
    `Health factor : ${hf(o.healthFactor)}`,
  ]
}

export { maxUint256 as REPAY_ALL }
