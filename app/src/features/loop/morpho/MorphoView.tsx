import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getAddress, isAddress, type Address, type Hash, type Hex } from 'viem'
import { executorRouters, type AggregatorChoice, type MorphoNet } from '../../../config'
import { marketSizeUsd, morphoMarketsQuery, readMorphoState, morphoSides, type MorphoMarket, type MorphoState } from '../../../protocols/morpho/markets'
import { ptInfosQuery, needsRenewal, type PtInfo } from '../../../protocols/pendle/pt'
import { yieldSourceText } from '../../../services/yield/nativeYield'
import { verifyMorphoExecutor } from '../../../chain/deploy'
import { revokeMorphoAuthorization } from '../../../protocols/morpho/execute'
import { useAtomicBatch } from '../../../chain/batch'
import { useCanSign } from '../../../chain/account'
import { explainError } from '../../../chain/tx'
import { fmtLltv, fmtAddress, fmtAmount, fmtDate, fmtDollars, fmtPct, fmtPrice, ptShortSymbol } from '../../../ui/format'
import { lastCollateral, morphoStateHistoryQuery, ORACLE_KIND_TEXT, supplyLosses, useOracleKind } from '../../../protocols/morpho/marketInfo'
import { useBalances } from '../../../chain/walletTokens'
import { Picker } from '../../../ui/Picker'
import { morphoMarketUrl, pendleMarketUrl } from '../../../services/links'
import { NO_MORPHO_MERKL, morphoCampaignsQuery, morphoMerkl, type MorphoMerkl } from '../../../services/merkl'
import { ExtLink } from '../../../ui/ExtLink'
import { Card, Fold, LoopLayout, Notice, Segmented, Skel, Summary, SummaryTitle, TxResult, useSlow } from '../../../ui/primitives'
import { MorphoOpenPanel } from './MorphoOpenPanel'
import { MorphoClosePanel } from './MorphoClosePanel'
import { MorphoRollPanel } from './MorphoRollPanel'
import { MorphoRefinancePanel, aaveMarketsOn } from './MorphoRefinancePanel'

export type MorphoTab = 'open' | 'close' | 'roll' | 'refinance'
/** How the Morpho screen opens: a market (from the scanner or the positions), its tab and leverage. */
export type MorphoSeed = {
  market: MorphoMarket
  tab?: MorphoTab
  leverage?: number
  /** capital to fill in on « Ouvrir » ('0' raises the leverage of the position) */
  amount?: string
  /** leverage the « Fermer » slider starts at (a rebalance from Positions) */
  target?: number
  /** « Refinancer »: the Aave v3 market (id) the position comes from (A12 « Meilleur mouvement ») */
  from?: string
  nonce: number
}

/** Everything a Morpho panel works from: the market as listed and as read on-chain, the user's position, the PT. */
export type MorphoCtx = {
  net: MorphoNet
  market: MorphoMarket
  state: MorphoState
  pt?: PtInfo
  /** the collateral's yield: a PT's implied APY, otherwise the token's own (tokenYield.ts) */
  collateralApy: number
  /** borrow APY now (the IRM's on-chain rate, the list's when unreadable) */
  borrowApy: number
  /** Merkl campaigns (M7): on the collateral and on the borrow */
  merkl: MorphoMerkl
  sides: ReturnType<typeof morphoSides>
  account?: Address
  aggregator: AggregatorChoice
  batch: boolean
  /** the account can sign Morpho's and Aave's messages: false for an account with code (a Safe), which uses transactions */
  permit: boolean
  /** markets of the network (same API list), for the roll targets */
  markets: MorphoMarket[]
  common: ReactNode
  head: ReactNode
  onDone: () => void
  /** after a market change: shows the new market, with the transaction's result above it */
  onMoved: (to: Hex, result: MovedResult) => void
  /** another executor for the network (the up-to-date shared one) */
  onExecutor: (a: Address) => void
}
type MovedResult = { ok: boolean; text: string; hash?: Hash; details?: string[] }

const usd = (x: number) => fmtDollars(x, true)
/** Markets under this much collateral and liquidity are left out of the pickers (empty or test markets). */
const MIN_MARKET_USD = 1_000

function errText(e: unknown) {
  return explainError(e).split('\n')[0]
}

/** While the network has no Morpho executor: reuse one already deployed (the summary's button deploys a new one). */
function MorphoDeployPanel({ net, onReady }: { net: MorphoNet; onReady: (a: Address) => void }) {
  const routers = executorRouters(net.chain.id)
  const [step, setStep] = useState<string>()
  const [error, setError] = useState<string>()
  const [pasted, setPasted] = useState('')
  async function run(task: () => Promise<Address>) {
    setError(undefined)
    try {
      onReady(await task())
    } catch (e) {
      setError(errText(e))
    } finally {
      setStep(undefined)
    }
  }
  return (
    <>
      {error && <Notice tone="bad">{error}</Notice>}
      <Fold title="Contrat" value="sans propriétaire, routeurs figés" plain>
        <p className="muted small">
          Seul le gas est payé, une seule fois pour tous : le contrat est déployé à une adresse commune à tous les utilisateurs de l’app sur ce réseau
          (CREATE2), et l’app l’utilise dès qu’il existe. Le contrat n’a ni propriétaire ni fonction d’administration et ne garde aucun fonds : collatéral et
          dette restent sur le compte Morpho de l’adresse qui signe. Il n’agit sur ce compte que pendant la transaction signée : l’autorisation Morpho est
          donnée puis retirée dans la même transaction. Morpho Blue : <span className="addr">{fmtAddress(net.morpho)}</span>. Routeurs autorisés :{' '}
          {routers.map((r, i) => (
            <span key={r.router}>
              {i > 0 && ', '}
              {r.label} (<span className="addr">{fmtAddress(r.router)}</span>)
            </span>
          ))}
          .
        </p>
        <div className="grid2">
          <label className="field">
            <span>Contrat déjà déployé</span>
            <input value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="0x…" spellCheck={false} />
          </label>
          <button
            className="btn"
            disabled={!!step || !pasted.trim()}
            style={{ alignSelf: 'end' }}
            onClick={() =>
              run(async () => {
                if (!isAddress(pasted.trim())) throw new Error('adresse invalide')
                const a = getAddress(pasted.trim())
                setStep('Vérification du contrat…')
                await verifyMorphoExecutor(net, a)
                return a
              })
            }
          >
            Vérifier et utiliser
          </button>
        </div>
      </Fold>
    </>
  )
}

/** Label of a market among those of the same pair: LLTV, oracle, liquidity. */
const marketLabel = (m: MorphoMarket) =>
  `LLTV ${fmtLltv(m.lltv)} · liquidité ${usd(m.liquidityUsd)} · emprunt ${fmtPct(m.borrowApy)}${m.listed ? '' : ' · non listé'}`

type Props = {
  net: MorphoNet
  /** the network selector, shared with Aave */
  networkSelect: ReactNode
  account?: Address
  aggregator: AggregatorChoice
  common: ReactNode
  notes: ReactNode
  seed?: MorphoSeed
  onExecutor: (a: Address) => void
}

/** Boucle screen for Morpho Blue: pick a market (collateral, loan token, then LLTV / oracle), then open, close or move. */
export function MorphoView({ net, networkSelect, account, aggregator, common, notes, seed, onExecutor }: Props) {
  const chainId = net.chain.id
  const onchain = !!net.onchain
  const [unlisted, setUnlisted] = useState(false)
  const listed = useQuery(morphoMarketsQuery(chainId, false))
  const others = useQuery({ ...morphoMarketsQuery(chainId, true), enabled: unlisted })
  const markets = useMemo(() => {
    const all = [...(listed.data ?? []), ...(unlisted ? (others.data ?? []) : [])]
    // a market given by the scanner or the positions is offered even when it is not in the list (unlisted)
    if (seed && !all.some((m) => m.id === seed.market.id)) all.push(seed.market)
    return all.filter((m) => marketSizeUsd(m) + m.liquidityUsd >= MIN_MARKET_USD || m.id === seed?.market.id)
  }, [listed.data, others.data, unlisted, seed])
  const [picked, setPicked] = useState<Hex | undefined>(seed?.market.id)
  const [tab, setTab] = useState<MorphoTab>(seed?.tab ?? 'open')
  useEffect(() => {
    if (seed) {
      setPicked(seed.market.id)
      setTab(seed.tab ?? 'open')
    }
  }, [seed])

  // default: the market with the most collateral
  const market = markets.find((m) => m.id === picked) ?? [...markets].sort((a, b) => marketSizeUsd(b) - marketSizeUsd(a))[0]
  const collaterals = useMemo(() => {
    const by = new Map<string, { token: MorphoMarket['collateral']; usd: number }>()
    for (const m of markets) {
      const k = m.collateral.address.toLowerCase()
      const e = by.get(k) ?? { token: m.collateral, usd: 0 }
      e.usd += marketSizeUsd(m)
      by.set(k, e)
    }
    return [...by.values()].sort((a, b) => b.usd - a.usd)
  }, [markets])
  const collateralTokens = useMemo(() => collaterals.map((c) => c.token), [collaterals])
  const balances = useBalances(net.chain.id, collateralTokens, account)
  const sameCollateral = market ? markets.filter((m) => m.collateral.address === market.collateral.address) : []
  const loans = [...new Map(sameCollateral.map((m) => [m.loan.address, m.loan])).values()]
  const samePair = market ? sameCollateral.filter((m) => m.loan.address === market.loan.address).sort((a, b) => b.liquidityUsd - a.liquidityUsd) : []
  const bestOf = (list: MorphoMarket[]) => [...list].sort((a, b) => b.liquidityUsd + marketSizeUsd(b) - (a.liquidityUsd + marketSizeUsd(a)))[0]

  const state = useQuery({
    queryKey: ['morpho-state', chainId, market?.id, account, net.executor],
    queryFn: () => readMorphoState(chainId, net.morpho, market!, account, net.executor),
    enabled: !!market,
    refetchInterval: 30_000,
    retry: 1,
  })
  const ptQuery = useQuery(ptInfosQuery(chainId, market ? [market.collateral.address] : []))
  const pt = market ? ptQuery.data?.get(market.collateral.address.toLowerCase()) : undefined
  const merklQ = useQuery(morphoCampaignsQuery(chainId, !!market))
  // what the list no longer gives, for this market only: collateral deposited and lenders' losses (90 days), oracle kind
  const history = useQuery(morphoStateHistoryQuery(chainId, market?.id ?? '', !!market && !onchain))
  const oracleKind = useOracleKind(chainId, market?.params.oracle).data
  const collateralTotal = history.data ? lastCollateral(history.data) : undefined
  const losses = history.data ? supplyLosses(history.data) : []
  const merkl = market ? morphoMerkl(merklQ.data, { id: market.id, collateral: market.collateral.address, loan: market.loan.address }) : NO_MORPHO_MERKL
  const batch = useAtomicBatch(chainId, account) === true
  const permit = useCanSign(chainId, account)
  const slow = useSlow(listed.isPending)
  const [revoking, setRevoking] = useState<string>()
  const [revokeError, setRevokeError] = useState<string>()
  const [moved, setMoved] = useState<{ to: Hex; result: MovedResult }>()

  const s = state.data
  const hasPosition = !!s?.user && s.user.collateral > 0n
  const borrowApy = s?.borrowApy ?? market?.borrowApy ?? 0
  const collateralApy = pt ? (pt.expired ? 0 : (pt.impliedApy ?? 0)) : (market?.collateralYield?.apy ?? 0)
  const canRoll = hasPosition
  const rollLabel = pt && needsRenewal(pt) ? 'Renouveler' : 'Changer de marché'
  // Aave <-> Morpho needs an Aave v3 pool on the network
  const canRefinance = aaveMarketsOn(chainId).length > 0

  const head = (
    <>
      {notes}
      {!net.executor && <MorphoDeployPanel net={net} onReady={onExecutor} />}
      {s?.user?.authorized && account && net.executor && (
        <Notice>
          <span>
            Le contrat Auto-loop est autorisé en permanence sur le compte Morpho de cette adresse. Il n’en a besoin que pendant chaque transaction : retirer
            cette autorisation.
          </span>
          <button
            className="btn"
            disabled={!!revoking}
            onClick={async () => {
              setRevoking('Révocation…')
              setRevokeError(undefined)
              try {
                await revokeMorphoAuthorization(net, account, net.executor!)
                await state.refetch()
              } catch (e) {
                setRevokeError(errText(e))
              } finally {
                setRevoking(undefined)
              }
            }}
          >
            {revoking ?? 'Retirer l’autorisation'}
          </button>
        </Notice>
      )}
      {revokeError && <Notice tone="bad">{revokeError}</Notice>}
      {moved && moved.to === market?.id && (
        <Card title="Position déplacée sur ce marché">
          <TxResult market={net} result={moved.result} />
        </Card>
      )}
      <Card
        title={
          <ExtLink href={market && morphoMarketUrl(net.chain.id, market.id)} title="Marché sur Morpho">
            Marché
          </ExtLink>
        }
      >
        {networkSelect}
        <div className="market-row two">
          {market ? (
            <div className="pair">
              <Picker
                label="Collatéral"
                value={market.collateral.address}
                onChange={(a) => setPicked(bestOf(markets.filter((m) => m.collateral.address === a))?.id)}
                columns={balances.size > 0 ? ['Solde', 'Déposé'] : ['Déposé']}
                options={collaterals.map((c) => {
                  const b = balances.get(c.token.address)
                  return {
                    value: c.token.address,
                    label: ptShortSymbol(c.token.symbol),
                    keywords: c.token.symbol,
                    cells: [...(balances.size > 0 ? [b ? fmtAmount(b, c.token.decimals) : <span className="na">—</span>] : []), usd(c.usd)],
                  }
                })}
              />
              <Picker
                label="Dette"
                value={market.loan.address}
                onChange={(a) => setPicked(bestOf(sameCollateral.filter((m) => m.loan.address === a))?.id)}
                options={loans.map((t) => ({ value: t.address, label: t.symbol }))}
              />
            </div>
          ) : (
            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <span>Marché</span>
              <Skel w={12} />
            </div>
          )}
        </div>
        {market && samePair.length > 1 && (
          <Picker
            label={`Marché Morpho (${samePair.length} pour cette paire)`}
            value={market.id}
            onChange={(id) => setPicked(id as Hex)}
            display={marketLabel(market)}
            wide
            columns={['Liquidité', 'Emprunt']}
            options={samePair.map((m) => ({
              value: m.id,
              label: `LLTV ${fmtLltv(m.lltv)}`,
              sub: m.listed ? undefined : 'non listé',
              cells: [usd(m.liquidityUsd), fmtPct(m.borrowApy)],
            }))}
          />
        )}
        {onchain ? (
          <p className="muted small">
            Morpho ne publie pas de liste pour ce réseau : marchés lus sur le réseau (au moins {usd(10_000)} déposés), aucun n’est revu par Morpho.
          </p>
        ) : (
          <label className="check small">
            <input type="checkbox" checked={unlisted} onChange={(e) => setUnlisted(e.target.checked)} /> Inclure les marchés non listés par Morpho (au moins{' '}
            {usd(10_000)} déposés)
          </label>
        )}
        {listed.isSuccess && markets.length === 0 && <Notice>Aucun marché Morpho assez grand sur ce réseau pour l’instant.</Notice>}
        {listed.isError && (
          <Notice>
            <span>
              {onchain ? 'Marchés Morpho illisibles sur le réseau' : 'API Morpho injoignable'} : {(listed.error as Error).message}
            </span>
            <button className="btn" onClick={() => void listed.refetch()}>
              Réessayer
            </button>
          </Notice>
        )}
        {slow && !listed.isError && <Notice>{onchain ? 'La lecture des marchés sur le réseau prend du temps.' : 'L’API Morpho répond lentement.'}</Notice>}
        {state.isError && <Notice tone="bad">Lecture du marché sur Morpho impossible : {errText(state.error)}</Notice>}
        {market && (
          <Fold
            title="Taux Morpho"
            value={`emprunt ${market.loan.symbol} ${fmtPct(borrowApy)}${merkl.borrowApr > 0 ? ` − ${fmtPct(merkl.borrowApr)} Merkl` : ''} · LLTV ${fmtLltv(market.lltv)}`}
          >
            <table className="reserves cards">
              <thead>
                <tr>
                  <th>Actif</th>
                  <th className="num">Prix</th>
                  <th className="num">LLTV</th>
                  <th className="num">APY dépôt</th>
                  <th className="num">APY emprunt</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="lead">{market.collateral.symbol}</td>
                  <td className="num" data-label="Prix">
                    {market.collateralUsd > 0 ? fmtPrice(BigInt(Math.round(market.collateralUsd * 1e8))) : '—'}
                  </td>
                  <td className="num" data-label="LLTV">
                    {fmtLltv(market.lltv)}
                  </td>
                  <td className="num" data-label="APY dépôt">
                    {pt ? (
                      <ExtLink href={pendleMarketUrl(net.chain.id, pt.market)} title={`${market.collateral.symbol} sur Pendle`}>
                        {fmtPct(collateralApy)} fixe
                      </ExtLink>
                    ) : market.collateralYield ? (
                      <span title={yieldSourceText(market.collateralYield)}>{fmtPct(market.collateralYield.apy)} token</span>
                    ) : (
                      !merkl.collateralApr && '—'
                    )}
                    {merkl.collateralApr > 0 && (
                      <span className="reward">
                        {' '}
                        +{' '}
                        <ExtLink href={merkl.pages.collateral} title="Bonus sur Merkl">
                          {fmtPct(merkl.collateralApr)} Merkl
                        </ExtLink>
                      </span>
                    )}
                  </td>
                  <td className="num" data-label="APY emprunt">
                    —
                  </td>
                </tr>
                <tr>
                  <td className="lead">{market.loan.symbol}</td>
                  <td className="num" data-label="Prix">
                    {market.loanUsd > 0 ? fmtPrice(BigInt(Math.round(market.loanUsd * 1e8))) : '—'}
                  </td>
                  <td className="num" data-label="LLTV">
                    —
                  </td>
                  <td className="num" data-label="APY dépôt">
                    —
                  </td>
                  <td className="num" data-label="APY emprunt">
                    <div>
                      {fmtPct(borrowApy)}
                      {merkl.borrowApr > 0 && (
                        <span className="reward">
                          {' '}
                          −{' '}
                          <ExtLink href={merkl.pages.borrow} title="Bonus sur Merkl">
                            {fmtPct(merkl.borrowApr)} Merkl
                          </ExtLink>
                        </span>
                      )}
                      <div className="muted small">{s?.borrowApy !== undefined ? 'taux de l’IRM lu on-chain' : 'taux de l’IRM à la lecture de la liste'}</div>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
            <p className="small">
              Marché{' '}
              <ExtLink href={morphoMarketUrl(net.chain.id, market.id)} title="Marché sur Morpho">
                {fmtAddress(market.id)}
              </ExtLink>{' '}
              · liquidité {usd(market.liquidityUsd)} · utilisation {fmtPct(market.utilization, 1)} ·{' '}
              {collateralTotal !== undefined
                ? `collatéral déposé ${usd((Number(collateralTotal) / 10 ** market.collateral.decimals) * market.collateralUsd)}`
                : `emprunté ${usd(market.borrowUsd)}`}{' '}
              · oracle{' '}
              <a href={`${net.chain.blockExplorers?.default.url}/address/${market.params.oracle}`} target="_blank" rel="noreferrer">
                <span className="addr">{fmtAddress(market.params.oracle)}</span>
              </a>{' '}
              {oracleKind ? ORACLE_KIND_TEXT[oracleKind] : ''}
            </p>
            <p className="muted small">
              Sur Morpho, chaque marché est isolé : un collatéral, une dette, un oracle et un LLTV (seuil de liquidation) fixés à sa création. La liquidation a
              lieu quand le health factor (valeur du collatéral à l’oracle × LLTV / dette) passe sous 1.
            </p>
          </Fold>
        )}
        {market && !market.listed && (
          <Notice>
            {market.source === 'chain' ? 'Marché lu sur le réseau' : 'Marché non listé par Morpho'} : oracle et paramètres non revus par Morpho. Vérifier
            l’oracle avant d’y déposer.
          </Notice>
        )}
        {market && oracleKind === 'unknown' && (
          <Notice>
            Oracle d’un type que l’app ne reconnaît pas (ni factory Morpho, ni format Chainlink de Morpho) : vérifier sa source de prix avant d’y déposer.
          </Notice>
        )}
        {market && losses.length > 0 && (
          <Notice tone="bad">
            Perte pour les prêteurs sur 90 jours (créance irrécouvrable) :{' '}
            {losses
              .map((l) => `${fmtDate(l.at)}, ${fmtAmount(l.assets, market.loan.decimals)} ${market.loan.symbol} (−${fmtPct(l.share, 2)} sur la part)`)
              .join(' ; ')}
            .
          </Notice>
        )}
      </Card>
      <div className="tabs">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: 'open', label: 'Ouvrir / augmenter' },
            { value: 'close', label: 'Fermer / réduire' },
            ...(canRoll || tab === 'roll' ? [{ value: 'roll' as const, label: rollLabel }] : []),
            ...(canRefinance ? [{ value: 'refinance' as const, label: 'Refinancer' }] : []),
          ]}
        />
      </div>
    </>
  )

  if (!market || !s)
    return (
      <LoopLayout
        summary={
          <Summary
            items={[{ label: 'Health factor', key: true }, { label: 'Prix de liquidation' }, { label: 'APY net', key: true }, { label: 'Coût total' }]}
            action={
              <button className="btn primary" disabled>
                Ouvrir la position
              </button>
            }
          />
        }
      >
        {head}
      </LoopLayout>
    )

  const ctx: MorphoCtx = {
    net,
    market,
    state: s,
    pt,
    collateralApy,
    borrowApy,
    merkl,
    sides: morphoSides(market, s.price),
    account,
    aggregator,
    batch,
    permit,
    markets,
    common,
    head,
    onDone: () => void state.refetch(),
    onMoved: (to, result) => {
      setMoved({ to, result })
      setPicked(to)
      setTab('close')
    },
    onExecutor,
  }
  const key = `${market.id}-${seed?.nonce ?? ''}`
  const titled = (el: ReactNode) => <SummaryTitle value={`${ptShortSymbol(market.collateral.symbol)}/${market.loan.symbol} · ${net.label}`}>{el}</SummaryTitle>
  if (tab === 'roll' && hasPosition) return titled(<MorphoRollPanel key={key} ctx={ctx} renew={rollLabel === 'Renouveler'} />)
  const mine = seed?.market.id === market.id ? seed : undefined
  if (tab === 'refinance' && canRefinance) return titled(<MorphoRefinancePanel key={key} ctx={ctx} seedFrom={mine?.from} />)
  if (tab === 'close') return titled(<MorphoClosePanel key={key} ctx={ctx} seedTarget={mine?.target} />)
  return titled(<MorphoOpenPanel key={key} ctx={ctx} seedLeverage={mine?.leverage} seedAmount={mine?.amount} />)
}

/** Short name of a market for lists: collateral / loan, LLTV. */
export const morphoMarketName = (m: MorphoMarket) => `${ptShortSymbol(m.collateral.symbol)} / ${m.loan.symbol} · ${fmtLltv(m.lltv)}`
