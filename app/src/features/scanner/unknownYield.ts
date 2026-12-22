/**
 * D8: how many Scanner pairs still count 0 % for their collateral's own yield (tag « rendement du token non compté »):
 * a token priced above what it borrows, like a yield-bearing one, that no source knows. Pure, tested.
 */
export type UnknownYield = { pairs: number; symbols: string[] }

/** Pairs (one per group, as the table shows them) whose collateral yield is not counted, and those collaterals, most pairs first. */
export function unknownYield(lines: { group: string; pair: string; nativeUnknown: boolean }[]): UnknownYield {
  const groups = new Map<string, string>()
  for (const l of lines) if (l.nativeUnknown && !groups.has(l.group)) groups.set(l.group, l.pair.split(' / ')[0])
  const count = new Map<string, number>()
  for (const s of groups.values()) count.set(s, (count.get(s) ?? 0) + 1)
  const symbols = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s]) => s)
  return { pairs: groups.size, symbols }
}

/** « USDai, siUSD, apxUSD et 4 autres »: the first `max` collaterals, then how many more. */
export function symbolsText(symbols: string[], max = 4): string {
  if (symbols.length <= max) return symbols.join(', ')
  const rest = symbols.length - max
  return `${symbols.slice(0, max).join(', ')} et ${rest} autre${rest > 1 ? 's' : ''}`
}
