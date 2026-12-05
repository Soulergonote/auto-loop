// Compiles the executors with solc-js using foundry.toml's settings (0.8.27, cancun, optimizer 200 runs, no metadata hash;
// LeverageExecutorV4 through the IR pipeline, as foundry.toml does) and writes their creation bytecode to
// app/src/generated/executorBytecode.ts, which the app deploys from the user's wallet, with its fingerprints in
// app/src/generated/bytecode-manifest.json. R3: the CI runs it again and fails on any difference.
//   cd contracts && bash script/setup.sh && npm ci
//   node script/export-bytecode.cjs            # writes both files
//   node script/export-bytecode.cjs --check    # compiles, compares with both files, exit 1 on a difference
//   node script/export-bytecode.cjs --legacy   # recompiles every frozen constant from its commit (needs the git history)
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const solc = require('solc')
const { keccak_256: keccak } = require('@noble/hashes/sha3')

const SOLC = '0.8.27+commit.40a35a09'
const root = path.join(__dirname, '..')
const repo = path.join(root, '..')
const generated = path.join(repo, 'app/src/generated')
const TS = path.join(generated, 'executorBytecode.ts')
const LEGACY_TS = path.join(generated, 'executorBytecodeLegacy.ts')
const MANIFEST = path.join(generated, 'bytecode-manifest.json')
const SETTINGS = { evmVersion: 'cancun', optimizer: { enabled: true, runs: 200 }, metadata: { bytecodeHash: 'none' } }

/** What the app deploys today, in the order of executorBytecode.ts. */
const CURRENT = [
  // v2 is what the app deploys on Aave v3; v1 is kept so that executors already deployed with it are still recognised
  { name: 'EXECUTOR_BYTECODE_V2', source: 'src/LeverageExecutorV2.sol', contract: 'LeverageExecutorV2' },
  { name: 'EXECUTOR_BYTECODE_V1', source: 'src/LeverageExecutor.sol', contract: 'LeverageExecutor' },
  { name: 'EXECUTOR_BYTECODE_MORPHO', source: 'src/LeverageExecutorMorpho.sol', contract: 'LeverageExecutorMorpho' },
  // through the IR pipeline: the legacy one exceeds the 24 KB contract size limit
  { name: 'EXECUTOR_BYTECODE_AAVE_V4', source: 'src/LeverageExecutorV4.sol', contract: 'LeverageExecutorV4', viaIR: true },
  // a router the executors whitelist on chains with a GHO Stability Module; no constructor argument: one address everywhere
  { name: 'GSM_ADAPTER_BYTECODE', source: 'src/GsmSwapAdapter.sol', contract: 'GsmSwapAdapter' },
]

/** Frozen copies in executorBytecodeLegacy.ts: the commit whose sources produce each one. */
const LEGACY = [
  { name: 'EXECUTOR_BYTECODE_V2_0', source: 'src/LeverageExecutorV2.sol', contract: 'LeverageExecutorV2', commit: '041b477' },
  { name: 'EXECUTOR_BYTECODE_MORPHO_0', source: 'src/LeverageExecutorMorpho.sol', contract: 'LeverageExecutorMorpho', commit: 'bffd7aa' },
  { name: 'EXECUTOR_BYTECODE_V2_1', source: 'src/LeverageExecutorV2.sol', contract: 'LeverageExecutorV2', commit: 'd400cd8' },
  { name: 'EXECUTOR_BYTECODE_MORPHO_1', source: 'src/LeverageExecutorMorpho.sol', contract: 'LeverageExecutorMorpho', commit: '0034b51' },
]

if (!solc.version().startsWith(SOLC)) throw new Error(`solc ${SOLC} attendu, ${solc.version()} trouvé (npm ci dans contracts/)`)

const remappings = fs
  .readFileSync(path.join(root, 'remappings.txt'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => l.split('='))

/** Compiles one contract; `srcRoot` holds the `src/` to read (the working tree, or a commit's copy), lib/ is always this one. */
function compile({ source, contract, viaIR = false }, srcRoot = root) {
  const findImports = (p) => {
    for (const [from, to] of remappings) if (p.startsWith(from)) return { contents: fs.readFileSync(path.join(root, to + p.slice(from.length)), 'utf8') }
    const f = path.join(srcRoot, p)
    if (fs.existsSync(f)) return { contents: fs.readFileSync(f, 'utf8') }
    return { error: `introuvable : ${p}` }
  }
  const input = {
    language: 'Solidity',
    sources: { [source]: { content: fs.readFileSync(path.join(srcRoot, source), 'utf8') } },
    settings: { ...SETTINGS, viaIR, outputSelection: { [source]: { [contract]: ['evm.bytecode.object'] } } },
  }
  const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }))
  const errors = (out.errors ?? []).filter((e) => e.severity === 'error')
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join('\n'))
  return '0x' + out.contracts[source][contract].evm.bytecode.object
}

const hash = (hex) => '0x' + Buffer.from(keccak(Buffer.from(hex.slice(2), 'hex'))).toString('hex')
const entry = (c, bytecode) => ({
  source: c.source,
  contract: c.contract,
  viaIR: !!c.viaIR,
  commit: c.commit ?? null,
  bytes: (bytecode.length - 2) / 2,
  keccak256: hash(bytecode),
})

/** The constants written in a generated file, by name. */
function constantsIn(file) {
  const out = {}
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/export const (\w+) = '(0x[0-9a-f]*)'/g)) out[m[1]] = m[2]
  return out
}

function manifest(current) {
  const legacy = constantsIn(LEGACY_TS)
  const contracts = {}
  for (const c of CURRENT) contracts[c.name] = entry(c, current[c.name])
  for (const c of LEGACY) {
    if (!legacy[c.name]) throw new Error(`${c.name} absent de executorBytecodeLegacy.ts`)
    contracts[c.name] = entry(c, legacy[c.name])
  }
  return JSON.stringify({ compiler: SOLC, settings: SETTINGS, contracts }, null, 2) + '\n'
}

function tsFile(current) {
  return (
    `// Generated by contracts/script/export-bytecode.cjs (solc ${solc.version()}, cancun, optimizer 200). Do not edit.\n` +
    CURRENT.map((c) => `export const ${c.name} = '${current[c.name]}' as const\n`).join('')
  )
}

function buildCurrent() {
  const current = {}
  for (const c of CURRENT) current[c.name] = compile(c)
  return current
}

/** Compares what was just built with what is committed; lists every difference. */
function check() {
  const current = buildCurrent()
  const committed = constantsIn(TS)
  const bad = []
  for (const c of CURRENT) {
    const got = current[c.name]
    const had = committed[c.name]
    if (got !== had)
      bad.push(`${c.name} : compilé ${(got.length - 2) / 2} octets ${hash(got)}, committé ${had ? `${(had.length - 2) / 2} octets ${hash(had)}` : 'absent'}`)
    else console.log(`ok ${c.name} ${(got.length - 2) / 2} octets ${hash(got)}`)
  }
  if (fs.readFileSync(TS, 'utf8') !== tsFile(current)) bad.push('executorBytecode.ts : contenu différent de ce que le script écrit')
  if (!fs.existsSync(MANIFEST) || fs.readFileSync(MANIFEST, 'utf8') !== manifest(current)) bad.push('bytecode-manifest.json : différent de ce que le script écrit')
  return bad
}

/** Recompiles each frozen constant from the sources of its commit. */
function checkLegacy() {
  const legacy = constantsIn(LEGACY_TS)
  const bad = []
  for (const c of LEGACY) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bytecode-${c.commit}-`))
    const tar = execFileSync('git', ['-C', repo, 'archive', c.commit, 'contracts/src'], { maxBuffer: 64 << 20 })
    execFileSync('tar', ['-x', '-C', dir], { input: tar })
    const got = compile(c, path.join(dir, 'contracts'))
    fs.rmSync(dir, { recursive: true, force: true })
    if (got !== legacy[c.name]) bad.push(`${c.name} : les sources de ${c.commit} donnent ${hash(got)}, le fichier garde ${hash(legacy[c.name] ?? '0x')}`)
    else console.log(`ok ${c.name} = sources de ${c.commit} (${(got.length - 2) / 2} octets ${hash(got)})`)
  }
  return bad
}

const mode = process.argv[2]
if (mode === '--check' || mode === '--legacy') {
  const bad = mode === '--check' ? check() : checkLegacy()
  if (bad.length) {
    console.error(`\nBytecode non reproductible :\n- ${bad.join('\n- ')}`)
    if (mode === '--check') console.error('\nRégénérer : cd contracts && node script/export-bytecode.cjs, puis committer app/src/generated/.')
    process.exit(1)
  }
  console.log(mode === '--check' ? 'Bytecode de l’app = sources compilées.' : 'Constantes figées = sources de leurs commits.')
} else if (mode) {
  throw new Error(`option inconnue : ${mode}`)
} else {
  const current = buildCurrent()
  fs.writeFileSync(TS, tsFile(current))
  fs.writeFileSync(MANIFEST, manifest(current))
  console.log(`${TS}\n${MANIFEST}\n` + CURRENT.map((c) => `${c.name} ${(current[c.name].length - 2) / 2} octets ${hash(current[c.name])}`).join('\n'))
}
