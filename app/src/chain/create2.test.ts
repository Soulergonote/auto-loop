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

  it('keeps finding the shared contracts deployed with an earlier router list', () => {
    // Arbitrum's shared V2 (deployed before the GSM adapter and Tycho, removed since): the fallback after the current address
    expect(sharedExecutorAddresses(getMarket('arbitrum'))).toEqual(['0xA40C3d052D5AE3d03568d12422001eFa5FDB60Be', '0x3b7dc135922a9669ac69a221Cd641954CeD66774'])
    // Plasma: the current address (with the GSM adapter), then the deployed one
    expect(sharedExecutorAddresses(getMarket('plasma'))[1]).toBe('0x55D8604538f3f8D5BFFA966b4c151ABDB54ec0a7')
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
          "morpho-arbitrum": "0xBB21D466f36898119d4C5519B9Ce9a06Af760D73",
          "morpho-arc": "0x8bE908110b5FA57132A59d618c22110eF74DCf8b",
          "morpho-base": "0xEaf1B9777055EbD2CF401549602a947c6043Fba2",
          "morpho-ethereum": "0x7892D59E5b778Ac6458EA320FE9721340867AEA9",
          "morpho-hyperevm": "0x109fF6944c6A08e6dC724Bc2e8fdDeb18CbbC20b",
          "morpho-megaeth": "0xE6ee2453e1E1B7AA949aD6f0C1F71CeF08D88D18",
          "morpho-monad": "0xFC965721b98A1D1DD3051d0E3AcA78b7803D81A6",
          "morpho-optimism": "0x6d964F5Bd32900B2BD5038524a5BCfAF44363189",
          "morpho-polygon": "0x7D2DCEf800aa1af309eDAfa3FdF3A92F2D31033E",
          "morpho-robinhood": "0xF473aBf094b22d37056503f713A7Bd9c6Cb760b1",
          "morpho-unichain": "0x718D3A1155254d845ff99230582c01f6e3ef2334",
        },
        "v2": {
          "arbitrum": "0xA40C3d052D5AE3d03568d12422001eFa5FDB60Be",
          "avalanche": "0xFF21774d8C42B827B77FCb84d130bBec31F87d91",
          "base": "0xA83E95C9ab50E82A58f282D708a5538DA2972881",
          "bnb": "0xE24db76a80ec41a793cf177078D4292511A933Ca",
          "ethereum": "0x34C73a86235626F44ef3D4f09b898D065486Ad3C",
          "ethereum-prime": "0x0cC520D0db642558345175C90279d8dfeD9E8940",
          "gnosis": "0xa7205C1C004270145444E551e704Bb54FbF7cF9c",
          "linea": "0x9DfE1d10a3710de72F3aAA7b3cfd4817373693Cf",
          "megaeth": "0xEdD7a7163EE5711db709Eceb2DCD70FFfff4b237",
          "monad": "0x09d5AAaF480C06dA2425d4fe66b760bD184DB071",
          "optimism": "0x9C8A3b5b5a98FAc1532D12dbB4E2c7Ec1420B619",
          "plasma": "0x25F850e48A97d7F30133394E930Cb345870252E4",
          "polygon": "0x67A4B68a878F706fF502B595f3B97a807Ecf9579",
          "sonic": "0x0cdB543Ed7c3A699a2C2Ee2BFbD897932121d09D",
          "spark-ethereum": "0xEeE16e814076EDEdCAB6642A1dF9328Caffe0cd0",
        },
        "v4": {
          "v4-arc": "0xe152f452564B574cd7ED8a85FB0e8574Eb83B25c",
          "v4-avalanche": "0xe0811d8d57695Ed77aEa88828D8A2af4Db45EC68",
          "v4-base": "0x1835F23993F32D896bD120aa23f0dABAbcE84F29",
          "v4-ethereum": "0xCF2cC43ED40b631Bb897aEf04a61a23FF28e4e56",
          "v4-ethereum-sentora": "0xdf8153324C2Cc9a4b7CC1af45487804E4e47fD5A",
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
    expect(sharedExecutorAddress(getMarket('base'))).toBe('0xA83E95C9ab50E82A58f282D708a5538DA2972881')
  })
})
