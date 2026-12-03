// R3: the bytecode forge builds (what the tests run and what `forge verify-contract` sends to Sourcify) must be the one the
// app deploys, written by export-bytecode.cjs with solc-js. Run after `forge build`, from contracts/:
//   node script/check-forge-parity.cjs
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const ts = fs.readFileSync(path.join(root, '../app/src/generated/executorBytecode.ts'), 'utf8')
const manifest = JSON.parse(fs.readFileSync(path.join(root, '../app/src/generated/bytecode-manifest.json'), 'utf8'))

const bad = []
for (const m of ts.matchAll(/export const (\w+) = '(0x[0-9a-f]*)'/g)) {
  const [, name, app] = m
  const c = manifest.contracts[name]
  if (!c) {
    bad.push(`${name} : absent du manifeste`)
    continue
  }
  const artifact = path.join(root, 'out', path.basename(c.source), `${c.contract}.json`)
  if (!fs.existsSync(artifact)) {
    bad.push(`${name} : ${path.relative(root, artifact)} absent (forge build d’abord)`)
    continue
  }
  const forge = JSON.parse(fs.readFileSync(artifact, 'utf8')).bytecode.object
  if (forge !== app) bad.push(`${name} : forge ${(forge.length - 2) / 2} octets, app ${(app.length - 2) / 2} octets`)
  else console.log(`ok ${name} : forge = app (${c.contract}${c.viaIR ? ', via-IR' : ''})`)
}
if (bad.length) {
  console.error(`\nforge et l’app ne compilent pas le même bytecode :\n- ${bad.join('\n- ')}`)
  process.exit(1)
}
