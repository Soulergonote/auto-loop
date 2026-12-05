import { describe, expect, it } from 'vitest'
import { concat, getAddress, keccak256, slice, toHex } from 'viem'
import { CREATE2_PROXY, CREATE2_SALT, create2Address, create2Calldata } from './create2'
import { deployDataV2, sharedExecutorAddress, sharedExecutorAddresses, sharedMorphoExecutorAddress, sharedV4ExecutorAddress } from './deploy'
import { GSM_ADAPTER, MARKETS, MORPHO_NETWORKS, V4_NETWORKS, getMarket, getMorphoNet, getV4Net } from '../config'

describe('shared executor address', () => {
  it('follows the CREATE2 formula of the deterministic proxy', () => {
    const init = deployDataV2(getMarket('base'))
    const manual = getAddress(slice(keccak256(concat(['0xff', CREATE2_PROXY, CREATE2_SALT, keccak256(init)])), 12))
    expect(create2Address(init)).toBe(manual)
    expect(CREATE2_SALT).toBe(keccak256(toHex('auto-loop')))
    expect(create2Calldata(init)).toBe(concat([CREATE2_SALT, init]))
  })

  it('differs by market (pool, routers, lenders in the init code)', () => {
    expect(create2Address(deployDataV2(getMarket('base')))).not.toBe(create2Address(deployDataV2(getMarket('arbitrum'))))
  })
})

// R3: the shared addresses the app offers to deploy, per network. A change of bytecode or of a router list moves them:
// this diff then shows in the review, not at signing time. Update with `npx vitest run -u` once the change is intended.
describe('shared addresses offered for deployment', () => {
  it('stay where they were reviewed', () => {
    const v2 = Object.fromEntries(MARKETS.filter((m) => !m.soon).map((m) => [m.id, sharedExecutorAddress(getMarket(m.id))]))
    const morpho = Object.fromEntries(MORPHO_NETWORKS.map((n) => [n.id, sharedMorphoExecutorAddress(getMorphoNet(n.id))]))
    const v4 = Object.fromEntries(V4_NETWORKS.map((n) => [n.id, sharedV4ExecutorAddress(getV4Net(n.id))]))
    expect({ gsmAdapter: GSM_ADAPTER, v2, morpho, v4 }).toMatchInlineSnapshot(`
      {
        "gsmAdapter": "0x0be0f2458BDE1A04281548D0038178d60D3c2F66",
        "morpho": {
          "morpho-arbitrum": "0x30C37F7Cf81e1e99A17869CBF1F18755627Fb696",
          "morpho-arc": "0xFF899Ca9953868a6cB586692C5E1A6feE45EEf27",
          "morpho-base": "0xD5C223a979B40C5cD1Be4bB9E52a79FAeDFb39Fc",
          "morpho-ethereum": "0x95ab054c025367f30834b574290732c4eDB481e5",
          "morpho-hyperevm": "0x109fF6944c6A08e6dC724Bc2e8fdDeb18CbbC20b",
          "morpho-megaeth": "0xE6ee2453e1E1B7AA949aD6f0C1F71CeF08D88D18",
          "morpho-monad": "0xFC965721b98A1D1DD3051d0E3AcA78b7803D81A6",
          "morpho-optimism": "0x6d964F5Bd32900B2BD5038524a5BCfAF44363189",
          "morpho-polygon": "0x771F9cED2f27170e152E281691d8dB48899BC8aE",
          "morpho-robinhood": "0x7a2d6eFf4bAefbD3432BD8183FB697b6C8Ba8498",
          "morpho-unichain": "0xecd06dcfd33e9F020303b643506eA0b4af690166",
        },
        "v2": {
          "arbitrum": "0x01AC27A578F2565479E0d2EdF359859B5C6cB8F5",
          "avalanche": "0xFF21774d8C42B827B77FCb84d130bBec31F87d91",
          "base": "0x3A8544517A464561Ed97278Cb08EBEa07C3A548E",
          "bnb": "0x88Fce2fBDa14B17275817E10A5A24555f0077027",
          "ethereum": "0xDbeE98990822aE7Ae62a2EC1815Ef0758f0E95db",
          "ethereum-prime": "0xdf0F8c5B488e644aA0942054eEb85ba1cbe9d681",
          "gnosis": "0xa7205C1C004270145444E551e704Bb54FbF7cF9c",
          "linea": "0x9DfE1d10a3710de72F3aAA7b3cfd4817373693Cf",
          "megaeth": "0xEdD7a7163EE5711db709Eceb2DCD70FFfff4b237",
          "monad": "0x09d5AAaF480C06dA2425d4fe66b760bD184DB071",
          "optimism": "0x9C8A3b5b5a98FAc1532D12dbB4E2c7Ec1420B619",
          "plasma": "0x25F850e48A97d7F30133394E930Cb345870252E4",
          "polygon": "0x1729E3888D72356eFbC2a9684774927016dBa9a2",
          "sonic": "0x0cdB543Ed7c3A699a2C2Ee2BFbD897932121d09D",
          "spark-ethereum": "0x322a677b83f231BdCD46Ff7cB693fA5E29BD4Eff",
        },
        "v4": {
          "v4-arc": "0x23E2b268B758bd5cB390489383eF6b7BFa20fD2C",
          "v4-avalanche": "0xe0811d8d57695Ed77aEa88828D8A2af4Db45EC68",
          "v4-base": "0x4E7aF9C4e3524EB6076901E4C2FF2f1182157F21",
          "v4-ethereum": "0x574eB4bfc6B8a0dE30e52E44C0B64Bd158fc87c5",
          "v4-ethereum-sentora": "0xe71ec48E91D0B984308c4e9460E58DbeB3b92788",
        },
      }
    `)
  })
})

describe('shared V2 executors deployed before the GSM adapter', () => {
  it('are still found at their address (same code, one router less)', () => {
    // deployed on Plasma 2026-11-14 and Monad 2026-11-20, before the GSM adapter
    expect(sharedExecutorAddresses(getMarket('plasma'))).toContain('0x55D8604538f3f8D5BFFA966b4c151ABDB54ec0a7')
    expect(sharedExecutorAddresses(getMarket('monad'))).toContain('0x254130065Ca546887E496598366cb07c43fCfD03')
    expect(sharedExecutorAddress(getMarket('plasma'))).not.toBe('0x55D8604538f3f8D5BFFA966b4c151ABDB54ec0a7')
  })

  it('leave the chains without a GSM where they were', () => {
    expect(sharedExecutorAddress(getMarket('base'))).toBe('0x3A8544517A464561Ed97278Cb08EBEa07C3A548E')
  })
})
