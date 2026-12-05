import { describe, expect, it } from 'vitest'
import { decodeFunctionData, maxUint256 } from 'viem'
import { GSMS } from '../../config'
import { gsmAdapterAbi, gsmCalldata, gsmProblem, type GsmRoom } from './gsm'

const room: GsmRoom = { frozen: false, seized: false, sharesIn: 1_000n, sharesOut: 500n, ghoLeft: 2_000n }
const plasma = GSMS.find((g) => g.label === 'GSM USDT0')!
const USER = '0x1295A89691F63B25162EfADd8Eb6e5816Daf5e37'

describe('GSM room', () => {
  it('lets through what fits', () => {
    expect(gsmProblem(room, 'sell', 1_000n, 2_000n)).toBeUndefined()
    expect(gsmProblem(room, 'buy', 500n, 0n)).toBeUndefined()
  })
  it('names what stops it', () => {
    expect(gsmProblem({ ...room, frozen: true }, 'sell', 1n, 1n)).toMatch('gelée')
    expect(gsmProblem({ ...room, seized: true }, 'buy', 1n, 0n)).toMatch('saisie')
    expect(gsmProblem(room, 'sell', 1_001n, 1n)).toMatch('plafond d’exposition')
    expect(gsmProblem(room, 'sell', 10n, 2_001n)).toMatch('plus assez de GHO')
    expect(gsmProblem(room, 'buy', 501n, 0n)).toMatch('plus assez de stablecoin')
    expect(gsmProblem(room, 'sell', 0n, 0n)).toMatch('trop petit')
  })
})

describe('GSM adapter calldata', () => {
  it('sells an exact amount, or everything approved after an aggregator', () => {
    const exact = decodeFunctionData({ abi: gsmAdapterAbi, data: gsmCalldata('sell', plasma, 3_125_000_000n, 3_000n, USER) })
    expect(exact).toEqual({ functionName: 'sellToGsm', args: [plasma.gsm, 3_125_000_000n, 3_000n, USER] })
    const all = decodeFunctionData({ abi: gsmAdapterAbi, data: gsmCalldata('buy', plasma, undefined, 7n, USER) })
    expect(all).toEqual({ functionName: 'buyFromGsm', args: [plasma.gsm, maxUint256, 7n, USER] })
  })
})
