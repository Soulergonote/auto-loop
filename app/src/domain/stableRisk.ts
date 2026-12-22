/**
 * A20: risk sheet of each USD stablecoin the app reads. Four facts, each shown as such: what backs it (réserve), how a
 * holder gets dollars back (sortie), its worst fall over the last year (DefiLlama, measured live) and how Aave and Morpho
 * price it (oracle, read on chain). The first two come from SHEETS below, written from the issuers' documentation; a
 * stable missing there is « non renseigné » and keeps only what is measured.
 *
 * From the sheet comes a grade A to D and a yearly haircut (a rough expected loss, not a probability), used by the
 * Scanner's risk-adjusted sort and meant as a risk budget for the allocation plan (A18). Pure, tested.
 */
import type { Tone } from '../ui/tone'

/** What backs the stable. */
export type ReserveKind = 'cash' | 'crypto' | 'mixed' | 'basis' | 'credit'
/** How a holder turns it back into dollars or USDC. */
export type ExitKind = 'instant' | 'kyc' | 'queue' | 'dex'

export type StableSheet = {
  issuer: string
  reserve: ReserveKind
  /** one sentence on the reserve */
  reserveText: string
  exit: ExitKind
  exitText: string
  /** a copy carried by a bridge (USDT0, USDC.e): the bridge adds its own risk */
  bridged?: boolean
  /** the worst known fall before the measured window: low price, « en mars 2023 » / « le 10 octobre 2025 » */
  history?: { low: number; when: string; text?: string }
  /** a fact the issuer's documentation leaves vague: shown with « à confirmer » */
  toConfirm?: boolean
}

export const RESERVE_TEXT: Record<ReserveKind, string> = {
  cash: 'liquidités et bons du Trésor',
  crypto: 'surcollatéralisé en cryptos',
  mixed: 'panier mixte',
  basis: 'base perp delta-neutre',
  credit: 'crédit et prêts',
}

export const EXIT_TEXT: Record<ExitKind, string> = {
  instant: 'rachat immédiat on-chain',
  kyc: 'rachat 1:1 après KYC',
  queue: 'file d’attente',
  dex: 'seulement DEX',
}

const SKY: Pick<StableSheet, 'issuer' | 'reserve' | 'reserveText'> = {
  issuer: 'Sky',
  reserve: 'mixed',
  reserveText: 'Prêts surcollatéralisés en cryptos, bons du Trésor tokenisés et USDC du PSM.',
}
const TETHER: Pick<StableSheet, 'issuer' | 'reserve' | 'reserveText' | 'exit' | 'exitText' | 'history'> = {
  issuer: 'Tether',
  reserve: 'cash',
  reserveText: 'Bons du Trésor américains surtout, plus de l’or, du bitcoin et des prêts garantis.',
  exit: 'kyc',
  exitText: 'Rachat 1:1 chez Tether pour les clients vérifiés (100 000 $ min.) ; sinon vente sur un DEX ou une plateforme.',
  history: { low: 0.95, when: 'en mai 2022', text: 'chute de Terra' },
}
const CIRCLE: Pick<StableSheet, 'issuer' | 'reserve' | 'reserveText' | 'exit' | 'exitText' | 'history'> = {
  issuer: 'Circle',
  reserve: 'cash',
  reserveText: 'Liquidités en banque et bons du Trésor à court terme (fonds Circle Reserve chez BlackRock).',
  exit: 'kyc',
  exitText: 'Rachat 1:1 via Circle Mint pour les entreprises vérifiées ; sinon vente sur un DEX.',
  history: { low: 0.877, when: 'en mars 2023', text: 'faillite de SVB' },
}
const ETHENA_BASIS = 'Positions delta-neutres : cryptos détenues et vendues à découvert en perpétuels, plus une part en stables et bons du Trésor.'
const MAPLE: Pick<StableSheet, 'issuer' | 'reserve' | 'reserveText' | 'exit' | 'exitText'> = {
  issuer: 'Maple',
  reserve: 'credit',
  reserveText: 'Prêts surcollatéralisés (BTC, ETH) à des institutions, gérés par Maple.',
  exit: 'queue',
  exitText: 'Retrait par file d’attente, servi quand des prêts sont remboursés : souvent un jour, jusqu’à 30 jours.',
}

/** By symbol, compared without case; copies and wrappers share their sheet. */
const SHEETS: Record<string, StableSheet> = {
  USDC: { ...CIRCLE },
  'USDC.e': { ...CIRCLE, bridged: true, exitText: 'Copie pontée : revenir sur Ethereum par le pont, puis rachat Circle ; sinon vente sur un DEX.' },
  USDT: { ...TETHER },
  USDT0: { ...TETHER, bridged: true, exitText: 'Copie omnichaîne (LayerZero) : revenir en USDT sur Ethereum, puis rachat Tether ; sinon vente sur un DEX.' },
  DAI: {
    ...SKY,
    exit: 'instant',
    exitText: 'Échange 1:1 contre USDC dans le PSM de Sky sur Ethereum, sans KYC, tant qu’il reste des USDC.',
    history: { low: 0.897, when: 'en mars 2023', text: 'faillite de SVB, via l’USDC de réserve' },
  },
  USDS: { ...SKY, exit: 'instant', exitText: 'Échange 1:1 contre USDC dans le PSM de Sky sur Ethereum, sans KYC, tant qu’il reste des USDC.' },
  'DAI.e': { ...SKY, bridged: true, exit: 'dex', exitText: 'Copie pontée : revenir sur Ethereum par le pont, puis PSM ; sinon vente sur un DEX.' },
  WXDAI: { ...SKY, bridged: true, exit: 'instant', exitText: 'Pont officiel Gnosis vers DAI sur Ethereum, puis PSM.' },
  sDAI: { ...SKY, exit: 'instant', exitText: 'Retrait immédiat du coffre d’épargne en DAI, puis PSM.' },
  sUSDS: { ...SKY, exit: 'instant', exitText: 'Retrait immédiat du coffre d’épargne en USDS, puis PSM.' },
  stUSDS: {
    ...SKY,
    reserve: 'credit',
    reserveText: 'USDS prêté aux stakers de SKY contre leurs SKY : le rendement paie ce risque de crédit.',
    exit: 'queue',
    exitText: 'Retrait limité par l’USDS non prêté : peut attendre que des emprunteurs remboursent.',
  },
  GHO: {
    issuer: 'Aave',
    reserve: 'crypto',
    reserveText: 'Emprunté contre le collatéral des marchés Aave ; les GSM détiennent aussi des USDC et USDT.',
    exit: 'instant',
    exitText: 'Échange contre USDC ou USDT dans les GSM d’Aave sur Ethereum, plafonné ; ailleurs vente sur un DEX.',
    history: { low: 0.97, when: 'en 2023', text: 'sous 1 $ pendant des mois après le lancement' },
  },
  sGHO: {
    issuer: 'Aave',
    reserve: 'crypto',
    reserveText: 'GHO déposé dans le coffre d’épargne d’Aave.',
    exit: 'instant',
    exitText: 'Retrait immédiat en GHO, puis GSM.',
  },
  USDe: {
    issuer: 'Ethena',
    reserve: 'basis',
    reserveText: ETHENA_BASIS,
    exit: 'kyc',
    exitText: 'Rachat 1:1 réservé aux clients vérifiés d’Ethena ; sinon vente sur un DEX.',
    history: { low: 0.65, when: 'le 10 octobre 2025', text: 'sur Binance seulement ; on-chain, environ 0.99 $' },
  },
  sUSDe: {
    issuer: 'Ethena',
    reserve: 'basis',
    reserveText: ETHENA_BASIS,
    exit: 'queue',
    exitText: 'Retrait en USDe après 7 jours d’attente ; sinon vente immédiate sur un DEX, avec décote.',
  },
  USDtb: {
    issuer: 'Ethena',
    reserve: 'cash',
    reserveText: 'Parts du fonds BUIDL de BlackRock (bons du Trésor) et stables.',
    exit: 'kyc',
    exitText: 'Rachat 1:1 réservé aux clients vérifiés d’Ethena ; sinon vente sur un DEX.',
  },
  USDm: {
    issuer: 'MegaETH',
    reserve: 'cash',
    reserveText: 'Émis avec Ethena, adossé à USDtb (bons du Trésor via BUIDL).',
    exit: 'kyc',
    exitText: 'Rachat réservé aux clients vérifiés ; sinon vente sur un DEX de MegaETH.',
    toConfirm: true,
  },
  PYUSD: {
    issuer: 'Paxos',
    reserve: 'cash',
    reserveText: 'Dépôts en dollars, bons du Trésor et prises en pension, chez Paxos (régulé à New York).',
    exit: 'kyc',
    exitText: 'Rachat 1:1 chez Paxos ou PayPal pour les comptes vérifiés.',
  },
  USDG: {
    issuer: 'Paxos',
    reserve: 'cash',
    reserveText: 'Liquidités et bons du Trésor chez Paxos (régulé à Singapour).',
    exit: 'kyc',
    exitText: 'Rachat 1:1 chez Paxos pour les comptes vérifiés.',
  },
  RLUSD: {
    issuer: 'Ripple',
    reserve: 'cash',
    reserveText: 'Dépôts en dollars et bons du Trésor à court terme, trust régulé à New York.',
    exit: 'kyc',
    exitText: 'Rachat 1:1 chez Ripple pour les clients vérifiés.',
  },
  USAT: {
    issuer: 'Tether',
    reserve: 'cash',
    reserveText: 'Version américaine de Tether, émise par Anchorage : liquidités et bons du Trésor.',
    exit: 'kyc',
    exitText: 'Rachat 1:1 pour les clients vérifiés d’Anchorage.',
  },
  AUSD: {
    issuer: 'Agora',
    reserve: 'cash',
    reserveText: 'Liquidités et bons du Trésor gérés par VanEck, chez State Street.',
    exit: 'kyc',
    exitText: 'Rachat 1:1 chez Agora pour les clients vérifiés.',
  },
  mUSD: {
    issuer: 'MetaMask (M0)',
    reserve: 'cash',
    reserveText: 'Émis par Bridge sur l’infrastructure M0 : bons du Trésor à court terme.',
    exit: 'kyc',
    exitText: 'Rachat via MetaMask ou Bridge pour les comptes vérifiés ; sinon vente sur un DEX.',
    toConfirm: true,
  },
  syrupUSDC: { ...MAPLE },
  syrupUSDT: { ...MAPLE },
  syrupUSDG: { ...MAPLE },
  frxUSD: {
    issuer: 'Frax',
    reserve: 'cash',
    reserveText: 'Bons du Trésor tokenisés (BUIDL et autres) et stables chez des dépositaires.',
    exit: 'kyc',
    exitText: 'Rachat 1:1 via Frax pour les clients vérifiés ; sinon vente sur un DEX (Curve).',
    toConfirm: true,
  },
  sfrxUSD: {
    issuer: 'Frax',
    reserve: 'mixed',
    reserveText: 'frxUSD placé par Frax entre bons du Trésor, base perp et prêts DeFi, au meilleur taux.',
    exit: 'instant',
    exitText: 'Retrait immédiat du coffre en frxUSD.',
  },
  stcUSD: {
    issuer: 'Cap',
    reserve: 'credit',
    reserveText: 'cUSD (panier de stables) prêté à des opérateurs, garanti par des restakers.',
    exit: 'queue',
    exitText: 'Retrait en cUSD, puis rachat contre le panier tant qu’il reste de la liquidité.',
    toConfirm: true,
  },
  reUSD: {
    issuer: 'Re',
    reserve: 'credit',
    reserveText: 'Primes et collatéral de réassurance (contrats de Re Protocol).',
    exit: 'queue',
    exitText: 'Rachat par fenêtres périodiques ; sinon vente sur un DEX.',
    toConfirm: true,
  },
  wsrUSD: {
    issuer: 'Reservoir',
    reserve: 'mixed',
    reserveText: 'rUSD placé en USDC, bons du Trésor tokenisés et prêts DeFi.',
    exit: 'instant',
    exitText: 'Retrait en rUSD, puis échange contre USDC dans le PSM de Reservoir, tant qu’il en reste.',
    toConfirm: true,
  },
  savUSD: {
    issuer: 'Avant',
    reserve: 'basis',
    reserveText: 'avUSD placé en stratégies delta-neutres (base perp, prêts) par des gérants choisis par Avant.',
    exit: 'queue',
    exitText: 'Retrait en avUSD après un délai d’attente ; sinon vente sur un DEX.',
    toConfirm: true,
  },
  yoUSD: {
    issuer: 'YO',
    reserve: 'mixed',
    reserveText: 'Coffre qui place des USDC sur plusieurs protocoles DeFi et réseaux.',
    exit: 'queue',
    exitText: 'Retrait servi tout de suite quand le coffre a la liquidité, sinon mis en file.',
  },
  siUSD: {
    issuer: 'InfiniFi',
    reserve: 'credit',
    reserveText: 'Dépôts placés en partie à terme (crédit privé, prêts DeFi) : réserve fractionnaire.',
    exit: 'queue',
    exitText: 'Retrait par file d’attente quand la part liquide est épuisée.',
    toConfirm: true,
  },
  sUSDai: {
    issuer: 'USD.AI',
    reserve: 'credit',
    reserveText: 'Prêts garantis par du matériel informatique (GPU) à des opérateurs d’IA.',
    exit: 'queue',
    exitText: 'Retrait en USDai par file d’attente, au rythme des remboursements.',
  },
  USDai: {
    issuer: 'USD.AI',
    reserve: 'cash',
    reserveText: 'Bons du Trésor tokenisés (infrastructure M0).',
    exit: 'instant',
    exitText: 'Échange contre USDC ou USDT sur le site d’USD.AI.',
    toConfirm: true,
  },
}

const BY_SYMBOL = new Map(Object.entries(SHEETS).map(([s, sheet]) => [s.toLowerCase(), { symbol: s, sheet }]))
/** the same token spelled another way */
const ALIASES: Record<string, string> = { 'usd₮0': 'USDT0', 'usdt0.e': 'USDT0', eusde: 'USDe' }

/** « PT-sUSDE-25FEB2027 » or « PT-siUSD-7JAN2027-(ETH) » → « sUSDE », « siUSD »; other symbols unchanged */
export const ptBase = (symbol: string) =>
  symbol
    .trim()
    .replace(/^PT[-\s]/i, '')
    .replace(/-\([A-Z]+\)$/i, '')
    .replace(/-\d{1,2}[A-Z]{3}\d{2,4}$/i, '')

export const isPt = (symbol: string) => /^PT[-\s]/i.test(symbol.trim())

/** The name a stable is grouped under: its sheet's symbol when it has one (a PT goes to its underlying), else as written. */
export function stableKey(symbol: string): string {
  const base = ptBase(symbol)
  const alias = ALIASES[base.toLowerCase()]
  if (alias) return alias
  return BY_SYMBOL.get(base.toLowerCase())?.symbol ?? base
}

export const sheetOf = (symbol: string): StableSheet | undefined => BY_SYMBOL.get(stableKey(symbol).toLowerCase())?.sheet

/** Worst fall over the window: below 1 $ for a plain stable, from its running peak for one that earns (sUSDe, syrupUSDC). */
export function worstFall(prices: number[]): number | undefined {
  if (prices.length < 2) return undefined
  const sorted = [...prices].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  if (median >= 0.98 && median <= 1.02) return Math.max(0, 1 - sorted[0])
  let peak = 0
  let worst = 0
  for (const p of prices) {
    if (p > peak) peak = p
    else if (peak > 0) worst = Math.max(worst, 1 - p / peak)
  }
  return worst
}

export const FALL_LIMITS = [0.005, 0.02] as const
export const fallTone = (fall: number): Tone => (fall >= FALL_LIMITS[1] ? 'bad' : fall >= FALL_LIMITS[0] ? 'warn' : 'good')

export type Grade = 'A' | 'B' | 'C' | 'D'
/** yearly haircut by grade, as a fraction of the exposure: a rough expected loss, the same scale for every stable */
export const HAIRCUT: Record<Grade, number> = { A: 0.001, B: 0.003, C: 0.008, D: 0.02 }
const RESERVE_POINTS: Record<ReserveKind, number> = { cash: 0, crypto: 1, mixed: 1, basis: 2, credit: 2 }
const EXIT_POINTS: Record<ExitKind, number> = { instant: 0, kyc: 1, queue: 1, dex: 2 }

export type GradeReason = { label: string; points: number }

/**
 * Grade of a stable from its sheet: points for the reserve, the exit and a bridge, summed (0–1 A, 2 B, 3 C, 4 and
 * more D). A stable with no sheet is graded D: what is not known counts as a risk. The measured fall is shown beside
 * it, not in it, so that the Scanner grades a pair without a year of prices.
 */
export function gradeOf(sheet: StableSheet | undefined): { grade: Grade; reasons: GradeReason[] } {
  if (!sheet) return { grade: 'D', reasons: [{ label: 'fiche non renseignée', points: 4 }] }
  const reasons: GradeReason[] = [
    { label: RESERVE_TEXT[sheet.reserve], points: RESERVE_POINTS[sheet.reserve] },
    { label: EXIT_TEXT[sheet.exit], points: EXIT_POINTS[sheet.exit] },
  ]
  if (sheet.bridged) reasons.push({ label: 'copie pontée', points: 1 })
  const total = reasons.reduce((s, r) => s + r.points, 0)
  return { grade: total <= 1 ? 'A' : total === 2 ? 'B' : total === 3 ? 'C' : 'D', reasons }
}

export const gradeTone = (g: Grade): Tone => (g === 'A' ? 'good' : g === 'D' ? 'bad' : g === 'C' ? 'warn' : undefined)

/**
 * Yearly haircut of a loop on its equity: long the collateral `leverage` times, short the debt `leverage − 1` times,
 * so a risk both legs share (sUSDe against USDe) mostly cancels; never less than the collateral's own.
 */
export const loopHaircut = (leverage: number, collateral: number, debt: number) => Math.max(collateral, leverage * collateral - (leverage - 1) * debt)

export const haircutOf = (symbol: string) => HAIRCUT[gradeOf(sheetOf(symbol)).grade]

/**
 * Scanner: the yearly haircut of a « C / D » line at its leverage, when both legs are USD stables (undefined
 * otherwise: the sheet only grades stables). The risk-adjusted APY is the line's APY minus this.
 */
export function pairHaircut(pair: string, leverage: number): number | undefined {
  const [c, d] = pair.split(' / ')
  if (!c || !d) return undefined
  return loopHaircut(leverage, haircutOf(c), haircutOf(d))
}

/** How a lending market prices a stable, as it matters to a loop: does a fall of its market price reach the oracle? */
export type OracleKind = 'market' | 'capped' | 'ratio' | 'proxy' | 'fixed' | 'pt' | 'custom'

export const ORACLE_TEXT: Record<OracleKind, string> = {
  market: 'prix de marché',
  capped: 'prix de marché plafonné',
  ratio: 'taux de change × sous-jacent',
  proxy: 'prix d’un autre stable',
  fixed: 'prix fixe',
  pt: 'décote linéaire du PT',
  custom: 'oracle sur mesure',
}

/** Whether a market fall of the stable itself moves the oracle (and can liquidate a loop): yes, no, or not known. */
export const ORACLE_FOLLOWS: Record<OracleKind, boolean | undefined> = {
  market: true,
  capped: true,
  ratio: undefined,
  proxy: false,
  fixed: false,
  pt: false,
  custom: undefined,
}

const NORMAL = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** The asset a feed description names first: « Capped USDT/USD » → « USDT », « SUSDAI / USDAI Exchange Rate » → « SUSDAI ». */
export const feedAsset = (description: string) =>
  description
    .replace(/^(PT\s+)?(Capped|Fixed)\s+/i, '')
    .split(/\s*\/\s*|\s+/)[0]
    ?.trim() ?? ''

/**
 * Kind of an Aave price source from what it answers: its description, whether it is a CAPO on an exchange rate
 * (getRatio) or a capped stable feed (getPriceCap), and its price. Aave writes « Fixed X/USD » or « ONE USD » for a
 * constant, « PT … linear discount » for a PT; GHO's own oracle has no description and always answers 1 $.
 */
export function aaveOracleKind(symbol: string, src: { description?: string; ratio: boolean; cap: boolean; answer?: bigint }): OracleKind {
  const d = src.description ?? ''
  if (/linear discount/i.test(d)) return 'pt'
  if (/^fixed\b|^one usd$/i.test(d.trim()) || (!d && src.answer === 100_000_000n)) return 'fixed'
  if (src.ratio) return 'ratio'
  if (!d) return 'custom'
  const named = NORMAL(feedAsset(d))
  const own = NORMAL(ptBase(symbol))
  // USDe priced by the USDT feed: a fall of USDe alone does not reach it
  if (named && own && !named.includes(own) && !own.includes(named)) return 'proxy'
  return src.cap ? 'capped' : 'market'
}

/**
 * Kind of a Morpho oracle for its collateral, from a MorphoChainlinkOracleV2's parts: no base feed means the
 * collateral is worth a constant (a vault's exchange rate when it has one); a feed publishing an exchange rate is
 * a rate; a feed of another asset is a proxy. An oracle of another shape is custom.
 */
export function morphoOracleKind(symbol: string, o: { shaped: boolean; vault: boolean; feeds: (string | undefined)[] } | undefined): OracleKind {
  if (!o || !o.shaped) return 'custom'
  const feeds = o.feeds.filter((f): f is string => f !== undefined)
  if (o.feeds.length === 0) return o.vault ? 'ratio' : 'fixed'
  if (feeds.length < o.feeds.length) return 'custom'
  if (o.vault || feeds.some((f) => /exchange rate|fundamental|\brt\b|ratio/i.test(f))) return 'ratio'
  const named = NORMAL(feedAsset(feeds[0]))
  const own = NORMAL(ptBase(symbol))
  if (named && own && !named.includes(own) && !own.includes(named)) return 'proxy'
  return 'market'
}

/** Counts of each kind, most frequent first: « 8 taux de change × sous-jacent, 3 prix de marché ». */
export function oracleMix(kinds: OracleKind[]): { kind: OracleKind; count: number }[] {
  const counts = new Map<OracleKind, number>()
  for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1)
  return [...counts].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))
}
