/**
 * A13 « Sortie suivie », the daily reading, run by the Pages workflow beside the Scanner's history (D1):
 *   EXIT_WALLETS=0x…,0x… npx vite-node scripts/exit-history.ts <data dir> public/exits.json
 * Once a day (the first run after midnight UTC keeps the day), measures the share closable within 0.5 % of every
 * position of the addresses in EXIT_WALLETS (a repository variable, not published) and writes
 * <data dir>/exits/YYYY-MM-DD.json; then always rebuilds the site's exits.json from the last 90 day files. Neither
 * names an address or an amount, and nothing here logs one: the workflow's logs are public.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAddress, isAddress, type Address } from 'viem'
import { exitTargetsOf, newExitScanCache } from '../src/features/positions/exitScan'
import { ExitUnmeasured, exitKey, measureExit, type ExitTarget } from '../src/services/exitDepth'
import { dayOf, exitRow, exitsFile, type ExitDay, type ExitRow } from '../src/services/exitHistory'

const [dataDir = 'data', out = 'public/exits.json'] = process.argv.slice(2)
const dir = join(dataDir, 'exits')
const now = Date.now()
const day = dayOf(now)
const dayFile = join(dir, `${day}.json`)

const wallets: Address[] = (process.env.EXIT_WALLETS ?? '')
  .split(/[\s,;]+/)
  .filter((a) => isAddress(a))
  .map((a) => getAddress(a))

// first line only, addresses masked: an RPC error can quote the address it was asked about
const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e))
    .split('\n')[0]
    .replace(/0x[0-9a-fA-F]{40}/g, '0x…')
    .slice(0, 160)

if (existsSync(dayFile)) console.log(`${dayFile} existe déjà : pas de nouveau relevé.`)
else if (!wallets.length) console.log('EXIT_WALLETS vide : pas de relevé quotidien de sortie.')
else {
  const cache = newExitScanCache()
  // one position held by two addresses is measured once, at the bigger debt
  const byKey = new Map<string, ExitTarget>()
  for (const w of wallets) {
    const targets = await exitTargetsOf(w, cache, (what, e) => console.warn(`non lu : ${what} (${message(e)})`))
    for (const t of targets) {
      const k = exitKey(t)
      const was = byKey.get(k)
      if (!was || t.debtBase > was.debtBase) byKey.set(k, t)
    }
  }
  const rows: ExitRow[] = []
  // one after the other: the aggregators' free quotas are per minute
  for (const [key, t] of byKey) {
    const name = `${t.protocol} ${t.chainId} ${t.collateral.symbol}/${t.debt.symbol}`
    try {
      const d = await measureExit(t, AbortSignal.timeout(120_000))
      rows.push(exitRow(key, d))
      console.log(`${name} : ${Math.round(d.share * 100)} %${d.share < 1 ? ` (${d.full.error ?? d.full.route ?? ''})` : ''}`)
    } catch (e) {
      console.warn(`${name} : non mesurée (${e instanceof ExitUnmeasured ? message(e) : `erreur : ${message(e)}`})`)
    }
  }
  if (rows.length || !byKey.size) {
    mkdirSync(dir, { recursive: true })
    const file: ExitDay = { version: 1, day, at: now, rows }
    writeFileSync(dayFile, JSON.stringify(file))
    console.log(`${dayFile} : ${rows.length} position${rows.length > 1 ? 's' : ''} sur ${byKey.size}`)
  } else console.warn('Aucune position mesurée : le relevé du jour sera retenté à la prochaine heure.')
}

const days: ExitDay[] = existsSync(dir)
  ? readdirSync(dir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .flatMap((f) => {
        try {
          const d = JSON.parse(readFileSync(join(dir, f), 'utf8')) as ExitDay
          return d.version === 1 ? [d] : []
        } catch {
          return []
        }
      })
  : []
writeFileSync(out, JSON.stringify(exitsFile(days)))
console.log(`${out} : ${Math.min(days.length, 90)} jour${days.length > 1 ? 's' : ''}`)
// viem's transports keep sockets open
process.exit(0)
