/**
 * What the connected account is: a plain key (EOA), an EOA delegated to code (EIP-7702), or a contract account such
 * as a Safe driven by Ambire. The rule the app follows: an account with code never signs an EIP-712 message for the
 * protocols (Aave's delegation and permits, Morpho's authorizations, Aave v4's Taker permits only check a key's
 * signature, or ERC-1271 that a delegated EOA rarely answers). It sends a batch, or transactions, instead.
 */
import { getAddress, type Address, type Hex } from 'viem'
import { getBytecode, readContracts } from '@wagmi/core'
import { useQuery } from '@tanstack/react-query'
import { wagmiConfig } from './wagmi'
import { fmtAddress } from '../ui/format'

export type AccountKind = 'eoa' | 'delegated' | 'contract'
export type SafeInfo = { threshold: number; owners: Address[]; version: string }
export type AccountInfo = { kind: AccountKind; safe?: SafeInfo }

const safeAbi = [
  { type: 'function', name: 'getThreshold', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'getOwners', stateMutability: 'view', inputs: [], outputs: [{ type: 'address[]' }] },
  { type: 'function', name: 'VERSION', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
] as const

/** EIP-7702: an EOA's code is 0xef0100 followed by the delegate's address. */
export function accountKindOf(code: Hex | undefined): AccountKind {
  if (!code || code === '0x') return 'eoa'
  return code.toLowerCase().startsWith('0xef0100') && code.length === 2 + 2 * 23 ? 'delegated' : 'contract'
}

/** Whether the account can sign the protocols' EIP-712 messages: only an account without code. */
export const canSignAsKey = (kind: AccountKind | undefined) => kind === 'eoa'

const cache = new Map<string, Promise<AccountInfo>>()

/** The account's kind, and its Safe threshold and owners when it is a Safe. Cached per chain and address. */
export function readAccountInfo(chainId: number, address: Address): Promise<AccountInfo> {
  const key = `${chainId}:${address.toLowerCase()}`
  let p = cache.get(key)
  if (!p) {
    p = readInfo(chainId, address)
    cache.set(key, p)
    // a failed read is not remembered
    p.catch(() => cache.delete(key))
  }
  return p
}

async function readInfo(chainId: number, address: Address): Promise<AccountInfo> {
  const kind = accountKindOf(await getBytecode(wagmiConfig, { chainId, address }))
  if (kind !== 'contract') return { kind }
  const [threshold, owners, version] = await readContracts(wagmiConfig, {
    allowFailure: true,
    contracts: (['getThreshold', 'getOwners', 'VERSION'] as const).map((functionName) => ({ chainId, address, abi: safeAbi, functionName })),
  })
  if (threshold.status !== 'success' || owners.status !== 'success') return { kind }
  return {
    kind,
    safe: {
      threshold: Number(threshold.result),
      owners: (owners.result as Address[]).map((o) => getAddress(o)),
      version: version.status === 'success' ? String(version.result) : '',
    },
  }
}

/** The connected account's info on this chain (undefined while it loads). */
export function useAccountInfo(chainId: number | undefined, account: Address | undefined) {
  return useQuery({
    queryKey: ['account-info', chainId, account],
    queryFn: () => readAccountInfo(chainId!, account!),
    enabled: !!chainId && !!account,
    staleTime: 300_000,
    retry: 1,
  }).data
}

/**
 * Whether the account can sign the protocols' messages (the path without batches). Until its code is read, assume
 * it can: a contract account is then refused by the guard in wallet.ts rather than sent down a wrong path silently.
 */
export const useCanSign = (chainId: number | undefined, account: Address | undefined) => {
  const info = useAccountInfo(chainId, account)
  return !info || canSignAsKey(info.kind)
}

/** Short label of the account for the header: « Safe 1/1 », « Compte à contrat », or nothing for a plain account. */
export function accountBadge(info: AccountInfo | undefined): { label: string; warn: boolean; title: string } | undefined {
  if (!info || info.kind === 'eoa') return undefined
  if (info.kind === 'delegated')
    return { label: 'EIP-7702', warn: false, title: 'Compte délégué à un contrat (EIP-7702) : pas de signature de message, des lots ou des transactions.' }
  if (!info.safe) return { label: 'Compte à contrat', warn: false, title: 'Compte à contrat : pas de signature de message, des lots ou des transactions.' }
  const { threshold, owners } = info.safe
  const multi = threshold > 1
  return {
    label: `Safe ${threshold}/${owners.length}`,
    warn: multi,
    title:
      `Safe ${threshold}/${owners.length}, ${owners.length > 1 ? 'propriétaires' : 'propriétaire'} : ${owners.map(fmtAddress).join(', ')}.` +
      (multi ? ' Plus d’une signature requise : chaque lot attend les autres propriétaires, et le devis peut expirer entre-temps.' : ''),
  }
}

/** The lines a recap card adds for an account with code: which account acts, who signs and pays the gas. */
export function accountLines(info: AccountInfo | undefined, address: Address): { label: string; value: string }[] {
  if (!info || info.kind !== 'contract') return []
  if (!info.safe) return [{ label: 'Compte', value: `contrat ${fmtAddress(address)} : le portefeuille l’exécute à sa façon` }]
  const { threshold, owners } = info.safe
  return [
    { label: 'Compte', value: `Safe ${threshold}/${owners.length} ${fmtAddress(address)} : la position est à son nom` },
    {
      label: 'Exécution',
      value:
        threshold > 1
          ? `une transaction Safe, qui attend ${threshold} signatures de propriétaires ; le gas est payé par le compte qui l’exécute`
          : `une transaction Safe, signée par son propriétaire (${fmtAddress(owners[0])}), qui paie aussi le gas`,
    },
  ]
}

/** Why the account cannot sign a protocol message, or undefined when it can. */
export function signatureRefusal(info: AccountInfo): string | undefined {
  if (canSignAsKey(info.kind)) return undefined
  return info.safe
    ? 'Un Safe ne peut pas signer ce message : l’app aurait dû passer par un lot ou des transactions. Recharge la page puis recommence.'
    : 'Ce compte a du code (contrat ou délégation EIP-7702) et ne peut pas signer ce message : l’app aurait dû passer par un lot ou des transactions.'
}
