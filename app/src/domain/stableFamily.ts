/**
 * A18: who stands behind a USD stablecoin, so that a plan never puts more than a set share of the capital on one
 * issuer. A loop counts for its collateral, a PT for its underlying, a savings token for its base. Known families come
 * from a short table; any other symbol is read as written once a PT's prefix and maturity, and a staking prefix
 * (« s », « st », « stk » before a capital letter), are taken off, in capitals. A stand-in until the per-stablecoin risk sheet (A20).
 */

/** issuer → symbols (compared without case), the base first */
const FAMILIES: Record<string, string[]> = {
  Ethena: ['USDe', 'sUSDe', 'eUSDe', 'USDtb'],
  Sky: ['USDS', 'sUSDS', 'stUSDS', 'DAI', 'sDAI'],
  GHO: ['GHO', 'sGHO', 'stkGHO'],
  Maple: ['syrupUSDC', 'syrupUSDT', 'syrupUSDG'],
  Tether: ['USDT', 'USDT0', 'USD₮0', 'USDt'],
  Circle: ['USDC', 'USDC.e', 'USDbC'],
  Reservoir: ['rUSD', 'srUSD', 'wsrUSD'],
  Avant: ['avUSD', 'savUSD'],
  'f(x)': ['fxUSD', 'fxSAVE'],
  Frax: ['frxUSD', 'sfrxUSD', 'FRAX', 'sFRAX'],
  Curve: ['crvUSD', 'scrvUSD'],
}

const BY_SYMBOL = new Map(Object.entries(FAMILIES).flatMap(([family, symbols]) => symbols.map((s) => [s.toLowerCase(), family] as const)))

/** « PT-sUSDE-25SEP2025 » → « sUSDE »; other symbols unchanged */
export const ptUnderlying = (symbol: string) => symbol.replace(/^PT[-\s]/i, '').replace(/-\d{1,2}[A-Z]{3}\d{2,4}$/i, '')

/** The issuer a USD stablecoin exposes to: « Ethena » for sUSDe or PT-USDe-…, « USDAI » for sUSDai. */
export function stableFamily(symbol: string): string {
  const base = ptUnderlying(symbol.trim())
  const known = BY_SYMBOL.get(base.toLowerCase())
  if (known) return known
  // a staking prefix before a known base, whatever its case (sfrxUSD), then before a capital letter (sUSDai)
  for (const prefix of ['stk', 'st', 's']) {
    const rest = base.slice(prefix.length)
    if (base.toLowerCase().startsWith(prefix) && BY_SYMBOL.has(rest.toLowerCase())) return BY_SYMBOL.get(rest.toLowerCase())!
  }
  const unstaked = base.replace(/^(stk|st|s)(?=[A-Z])/, '')
  // the same issuer spelled with another case (« USDai », « PT-USDAI-… ») is one family
  return BY_SYMBOL.get(unstaked.toLowerCase()) ?? unstaked.toUpperCase()
}
