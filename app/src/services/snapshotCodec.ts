/**
 * JSON for the Scanner's snapshot (D1): what the queries hold, with what JSON cannot carry tagged. A bigint becomes
 * {"$n": "123"}, a Map {"$map": [[k, v]…]}, an Aave market {"$market": id} (rebuilt from the config, so the page's
 * own executor settings apply), a number JSON has no word for (an infinite health factor) {"$num": "Infinity"}.
 * Also the local cache's format (D4), which passes `strict`: a value it cannot carry (a Set, a Date, a class) throws
 * instead of being written as `{}`.
 */
import { MARKETS, getMarket } from '../config'

const isMarket = (v: object): v is { id: string } =>
  'id' in v && 'pool' in v && 'chain' in v && typeof v.id === 'string' && MARKETS.some((m) => m.id === (v as { id: string }).id)

const plain = (v: object) => {
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

export function encodeSnapshot(value: unknown, strict = false): string {
  return JSON.stringify(value, function (this: Record<string, unknown>, key, v: unknown) {
    // a Date is already a string here (its toJSON runs first): the holder still has the raw value
    if (strict && this[key] instanceof Date) throw new Error('valeur non sérialisable (Date)')
    if (typeof v === 'bigint') return { $n: v.toString() }
    if (typeof v === 'number' && !Number.isFinite(v)) return { $num: String(v) }
    if (v instanceof Map) return { $map: [...v.entries()] }
    if (v && typeof v === 'object' && !Array.isArray(v) && isMarket(v)) return { $market: v.id }
    if (strict && ((v && typeof v === 'object' && !Array.isArray(v) && !plain(v)) || typeof v === 'function' || typeof v === 'symbol'))
      throw new Error(`valeur non sérialisable (${Object.prototype.toString.call(v)})`)
    return v
  })
}

export function decodeSnapshot<T = unknown>(text: string): T {
  return JSON.parse(text, (_, v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    const o = v as Record<string, unknown>
    const keys = Object.keys(o)
    if (keys.length !== 1) return v
    if (typeof o.$n === 'string') return BigInt(o.$n)
    if (typeof o.$num === 'string') return Number(o.$num)
    if (Array.isArray(o.$map)) return new Map(o.$map as [unknown, unknown][])
    if (typeof o.$market === 'string') return getMarket(o.$market)
    return v
  }) as T
}
