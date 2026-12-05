import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { simulateContract } from '@wagmi/core'
import type { Address } from 'viem'
import { protocolName, type Market } from '../../../config'
import { poolAbi } from '../../../chain/abi'
import { wagmiConfig } from '../../../chain/wagmi'
import { explainError } from '../../../chain/tx'
import { snapshotQuery, userPositionQuery } from '../../../protocols/aave/snapshot'
import { emodeOptions, type Allowed, type EModeOption } from '../../../protocols/aave/emodeSwitch'
import { switchEMode } from '../../../protocols/aave/execute'
import { isCorrelated } from '../../../domain/pairs'
import type { Reserves } from '../../../protocols/aave/useMarket'
import { fmtHf, fmtPct, fmtX } from '../../../ui/format'
import { hfTone } from '../../../ui/tone'
import { Banners, Card, Fold, LoopLayout, Metric, Skel, Summary, TxResult } from '../../../ui/primitives'
import { useTxAction } from '../shared/useTxAction'
import { StepsFold } from '../shared/folds'

type Props = {
  /** the pair shown in Boucle (its tokens decide which health factor tones apply) */
  reserves: Reserves
  account: Address
  head: ReactNode
  onDone: () => void
}

const name = (o: EModeOption) => (o.id === 0 ? 'sans eMode' : `eMode « ${o.label} »`)

/** The tokens a category accepts: the account's own in bold first, the others muted. */
function Tokens({ list }: { list: Allowed[] }) {
  if (list.length === 0) return <span className="muted">aucun</span>
  return (
    <span className="tokens">
      {list.map((a, i) => (
        <span key={a.symbol} className={a.held ? 'held' : 'muted'}>
          {i > 0 && ', '}
          {a.symbol}
        </span>
      ))}
    </span>
  )
}

function OptionRows({
  options,
  picked,
  onPick,
  tone,
}: {
  options: EModeOption[]
  picked?: number
  onPick: (id: number) => void
  tone: (hf: number) => string
}) {
  return (
    <table className="reserves cards emodes">
      <thead>
        <tr>
          <th>Catégorie</th>
          <th className="num">LTV / seuil liq.</th>
          <th className="num">HF après</th>
          <th className="num">Levier max</th>
          <th>Collatéraux</th>
          <th>Empruntables</th>
        </tr>
      </thead>
      <tbody>
        {options.map((o) => {
          const open = o.blocks.length === 0 && !o.current
          return (
            <tr
              key={o.id}
              className={`${open ? 'clickable' : ''} ${o.blocks.length ? 'dim' : ''} ${picked === o.id ? 'picked' : ''}`}
              onClick={open ? () => onPick(o.id) : undefined}
            >
              <td className="lead">
                <label className="emode-pick">
                  <input type="radio" name="emode" checked={picked === o.id} disabled={!open} onChange={() => onPick(o.id)} />
                  <span>
                    {o.id === 0 ? 'Sans eMode' : o.label}
                    {o.id > 0 && <span className="muted small"> · n° {o.id}</span>}
                    {o.current && <span className="muted small"> · actuel</span>}
                    {o.blocks.length > 0 && <span className="small bad-text emode-why">{o.blocks.join(' · ')}</span>}
                  </span>
                </label>
              </td>
              <td className="num" data-label="LTV / seuil liq.">
                {fmtPct(o.ltvBps / 10_000, 1)} / {fmtPct(o.liquidationThresholdBps / 10_000, 1)}
              </td>
              <td className={`num ${o.blocks.length ? '' : tone(o.healthFactor)}`} data-label="HF après">
                {fmtHf(o.healthFactor)}
              </td>
              <td className="num" data-label="Levier max">
                {fmtX(o.maxLeverage)}
              </td>
              <td data-label="Collatéraux">
                <Tokens list={o.collaterals} />
              </td>
              <td data-label="Empruntables">
                <Tokens list={o.borrowables} />
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/**
 * « Changer d'e-mode »: every eMode the account could be in, with the health factor after the switch and the tokens
 * each one accepts; one `setUserEMode` transaction, simulated before the button unlocks. The position stays open.
 */
export function EModePanel({ reserves, account, head, onDone }: Props) {
  const market: Market = reserves.market
  const queryClient = useQueryClient()
  const snapshot = useQuery(snapshotQuery(market))
  const position = useQuery({ ...userPositionQuery(snapshot.data, account), enabled: !!snapshot.data, refetchInterval: 15_000 })
  const [choice, setChoice] = useState<number>()
  const { busy, setBusy, result, setResult, run, trail } = useTxAction()

  const correlated = isCorrelated(reserves.collateral, reserves.debt)
  const tone = (hf: number) => hfTone(hf, correlated) ?? ''
  const options = snapshot.data && position.data ? emodeOptions(snapshot.data.emodes, snapshot.data.reserves, position.data) : undefined
  const current = options?.find((o) => o.current)
  const target = options?.find((o) => o.id === choice && !o.current && o.blocks.length === 0)
  const allowed = options?.filter((o) => !o.current && o.blocks.length === 0) ?? []
  const refused = options?.filter((o) => !o.current && o.blocks.length > 0) ?? []

  // Aave's own answer, just before the button unlocks: parameters can change between the read and the signature
  const check = useQuery({
    queryKey: ['emode-check', market.id, account, target?.id, position.dataUpdatedAt],
    queryFn: async () => {
      await simulateContract(wagmiConfig, {
        chainId: market.chain.id,
        account,
        address: market.pool,
        abi: poolAbi,
        functionName: 'setUserEMode',
        args: [target!.id],
      })
      return true
    },
    enabled: !!target,
    retry: false,
    staleTime: 15_000,
  })

  const problems: string[] = []
  const warnings: string[] = []
  if (snapshot.error) problems.push(`Lecture d’Aave impossible : ${snapshot.error.message.split('\n')[0]}`)
  if (position.error) problems.push(`Lecture de la position impossible : ${position.error.message.split('\n')[0]}`)
  if (check.error) problems.push(`${protocolName(market)} refuse ce changement : ${explainError(check.error)}`)
  const others = position.data?.holdings.filter((h) => h.reserve.id !== reserves.collateral.id && h.reserve.id !== reserves.debt.id) ?? []
  if (target && others.length > 0)
    warnings.push(
      `Le compte a aussi ${others.map((h) => h.reserve.token.symbol).join(', ')} sur ce marché : le changement d’eMode s’applique à tout le compte, le health factor affiché est celui du compte.`,
    )

  const empty = position.data && !position.data.holdings.some((h) => h.borrowedBase > 0n || h.suppliedBase > 0n)
  const reason = !target
    ? choice === undefined
      ? 'Choisir une catégorie dans le tableau.'
      : undefined
    : check.isFetching
      ? 'Vérification auprès d’Aave…'
      : check.error
        ? 'Changement refusé par Aave.'
        : undefined

  function onSwitch() {
    if (!target) return
    void run(async () => {
      const hash = await switchEMode({ chainId: market.chain.id, pool: market.pool, user: account }, target.id, setBusy)
      setResult({ ok: true, text: target.id === 0 ? 'Compte sorti de l’eMode.' : `Compte passé en ${name(target)}.`, hash })
      setChoice(undefined)
      await queryClient.invalidateQueries({ queryKey: ['position', market.id, account] })
      onDone()
    })
  }

  const summary = (
    <Summary
      tx={{ busy, result, trail }}
      items={[
        {
          label: 'Health factor après',
          value: target ? fmtHf(target.healthFactor) : current && fmtHf(current.healthFactor),
          hf: target?.healthFactor ?? current?.healthFactor,
          sub: current && `avant ${fmtHf(current.healthFactor)}`,
          tone: target ? hfTone(target.healthFactor, correlated) : current && hfTone(current.healthFactor, correlated),
          key: true,
        },
        {
          label: 'eMode',
          value: target ? (target.id === 0 ? 'Sans eMode' : target.label) : current && (current.id === 0 ? 'Sans eMode' : current.label),
          sub: current && `actuel : ${current.id === 0 ? 'sans eMode' : current.label}`,
        },
        {
          label: 'LTV / seuil liq.',
          value:
            (target ?? current) && `${fmtPct((target ?? current)!.ltvBps / 10_000, 1)} / ${fmtPct((target ?? current)!.liquidationThresholdBps / 10_000, 1)}`,
          sub: reserves.collateral.token.symbol,
        },
        { label: 'Levier max', value: (target ?? current) && fmtX((target ?? current)!.maxLeverage), sub: 'nouvelles boucles' },
      ]}
      action={
        <button className="btn primary" disabled={!target || !check.data || !!busy} onClick={onSwitch} title={reason}>
          {busy ?? (target ? (target.id === 0 ? 'Sortir de l’eMode' : `Passer en eMode « ${target.label} »`) : 'Changer d’eMode')}
        </button>
      }
      reason={busy ? undefined : reason}
    >
      <TxResult market={market} result={result} />
    </Summary>
  )

  return (
    <LoopLayout summary={summary}>
      {head}
      <Card title="Changer d’eMode">
        <div className="metrics">
          <Metric label="eMode actuel" value={current ? (current.id === 0 ? 'Sans eMode' : current.label) : undefined} />
          <Metric
            label="Health factor"
            value={current && fmtHf(current.healthFactor)}
            tone={current && hfTone(current.healthFactor, correlated)}
            sub={current && `LTV ${fmtPct(current.ltvBps / 10_000, 1)} · seuil ${fmtPct(current.liquidationThresholdBps / 10_000, 1)}`}
          />
          <Metric label="Changements possibles" value={options ? String(allowed.length) : undefined} sub={options && `${refused.length} refusés par Aave`} />
        </div>

        {!options && !snapshot.error && !position.error && <Skel w={12} />}
        {empty && <p className="muted">Aucune position sur ce marché pour cette adresse.</p>}
        {options && !empty && (
          <>
            {current && <OptionRows options={[current, ...allowed]} picked={target?.id ?? choice} onPick={setChoice} tone={tone} />}
            {allowed.length === 0 && <p className="muted">Aucun autre eMode n’accepte cette position aujourd’hui.</p>}
            {refused.length > 0 && (
              <Fold title="Refusés par Aave" value={`${refused.length} catégorie${refused.length > 1 ? 's' : ''}`}>
                <OptionRows options={refused} onPick={setChoice} tone={tone} />
              </Fold>
            )}
          </>
        )}

        <Banners problems={problems} warnings={warnings} />

        <StepsFold
          steps={[{ label: target ? `${target.id === 0 ? 'Sortir de l’eMode' : `Passer en ${name(target)}`} (transaction)` : 'Changer d’eMode (transaction)' }]}
          batch={false}
        >
          <p className="muted small">
            L’eMode est un réglage du compte {protocolName(market)} sur ce marché : une transaction, sans swap ni flash loan, et la position reste ouverte. Aave
            l’accepte si chaque dette reste empruntable dans la catégorie, si chaque collatéral y garde un LTV, et si le health factor reste au-dessus de 1 avec
            le nouveau seuil. Le levier ne change pas ; « Levier max » vaut pour les prochaines ouvertures. En gras : les tokens de la position.
          </p>
        </StepsFold>
      </Card>
    </LoopLayout>
  )
}
