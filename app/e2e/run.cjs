// Drives the app in headless Chromium with a test wallet that forwards to anvil (account 1, unlocked).
//   node e2e/run.cjs open ouvrir     open 1 WETH at 3x against USDC
//   node e2e/run.cjs increase aug   lever the existing position to 4x without new capital
//   node e2e/run.cjs reduce r2      reduce the position to 2x (target leverage slider)
//   node e2e/run.cjs close fermer   close everything
//   node e2e/run.cjs deploy deployer deploy the contract from the test wallet with the app's button
//   TARGET=13 node e2e/run.cjs emode em   « Changer d’eMode »: put the account in eMode 13 (TARGET=0 leaves eMode)
//   USER_ADDR=0x… node e2e/run.cjs reinvest rei   claim that account's Merkl rewards, swap them, open "Augmenter"
//   USER_ADDR=0x… CARD=Plasma TARGET='Dette →' node e2e/run.cjs bestmove bm   A12: rank the moves of an Aave card, open one (SIGN=1 signs it)
// USER_ADDR=0x… acts as that account (impersonated on anvil, funded for gas); Merkl's API is fetched from node
// (its CORS only allows the deployed site).
// MARKET=ethereum (default base) and CHAIN_HEX=0x1 (default 0x2105) run on another fork; CLOCK=<seconds> moves the page's
// clock forward like an anvil evm_increaseTime (deadlines and PT maturity follow it). COLL=PT-reUSDe-10DEC2026 picks a PT.
//   MARKET=ethereum CHAIN_HEX=0x1 COLL=… node e2e/run.cjs renew ren   roll the PT into a later one (« Renouveler »)
// Morpho Blue: MARKET=morpho-ethereum CHAIN_HEX=0x1 after NET=morpho fork.sh; deploy, then EXECUTOR=0x… with open
// (COLL=PT-reUSD-10DEC2026 CAPITAL=USDC AMOUNT=1000), close, reduce and mroll (TARGET=PT-USD3 or an LLTV label).
// refi (Morpho): « Refinancer », COLL=wstETH DEBT=USDC picks the market, TARGET=<start of the move's label> (Aave Ethereum
// (Core) → Morpho, Morpho → Aave …); the account needs the pair on Aave (to Morpho) or on that market (to Aave).
// Aave v4: MARKET=v4-ethereum CHAIN_HEX=0x1 after NET=v4 fork.sh; deploy, then EXECUTOR=0x… with open (COLL=WETH DEBT=USDC
// CAPITAL=USDC AMOUNT=1000), reduce and close on the default spoke (Main); BATCH=1 for the atomic batch instead of the permit.
// Also swap (TARGET=wstETH), debt (TARGET=USDT) and refi (TARGET=Ce spoke → Aave Ethereum (Core), Morpho … → ce spoke, … ; no SLIP:
// the refinance has no swap), PART='50 %' for a partial switch.
// EXECUTOR=0x… preloads an executor as if deployed from this browser (app built without VITE_EXECUTORS).
// SAFE=1 SAFE_TOKENS=0x…,0x…: the account is a Safe 1/1 of the test account (e2e/safe.cjs), SAFE=2/3 a multisig whose
// co-owners approve after SAFE_WAIT seconds; with BATCH=1 the Safe runs the
// batch in one Safe transaction (the Ambire way), without it the app must fall back to transactions; any signature fails.
// E2E_STRICT=1 (weekly workflow): exit code 1 when the action cannot be signed or does not end with a success.
// Writes <prefix>-avant.png / <prefix>-apres.png and prints the notices. Needs playwright (NODE_PATH=$(npm root -g)).
const { chromium } = require('playwright')
const { createSafe, safeExec } = require('./safe.cjs')
const [, , mode, outPrefix] = process.argv
const U = process.env.USER_ADDR || '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const anvil = async (method, params) =>
  (
    await fetch('http://127.0.0.1:8545', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  ).json()
;(async () => {
  if (process.env.USER_ADDR) {
    await anvil('anvil_impersonateAccount', [U])
    await anvil('anvil_setBalance', [U, '0x56BC75E2D63100000'])
  }
  // SAFE=1: a Safe 1/1 owned by the test account holds the funds (SAFE_TOKENS=0x…,0x… moved into it) and is the
  // account the app sees; every request runs as a Safe transaction sent by the owner (e2e/safe.cjs)
  const SAFE = process.env.SAFE ? await createSafe(anvil, U, (process.env.SAFE_TOKENS || '').split(',').filter(Boolean), process.env.SAFE) : undefined
  if (SAFE) console.log(`Safe ${process.env.SAFE}:`, SAFE, 'owner', U)
  const browser = await chromium.launch()
  const page = await browser.newPage(
    process.env.MOBILE
      ? { viewport: { width: 390, height: 1400 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
      : { viewport: { width: 1100, height: 1500 } },
  )
  // anvil forwards eth_getLogs (7/30-day rates) upstream, where public RPCs rate-limit them: they hang for minutes and
  // slow the whole fork. Fail them at once; the page then just shows no averages.
  await page.route('http://127.0.0.1:8545/**', (route) => {
    const body = route.request().postData() ?? ''
    if (!body.includes('eth_getLogs')) return route.continue()
    const one = (r) => ({ jsonrpc: '2.0', id: r.id, error: { code: -32005, message: 'getLogs disabled in e2e' } })
    const req = JSON.parse(body)
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(Array.isArray(req) ? req.map(one) : one(req)),
    })
  })
  await page.route('https://api.merkl.xyz/**', async (route) => {
    try {
      const r = await fetch(route.request().url())
      await route.fulfill({ status: r.status, body: await r.text(), headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } })
    } catch {
      await route.abort()
    }
  })
  page.on('response', (r) => r.status() >= 400 && console.log('http', r.status(), r.url().slice(0, 160)))
  page.on('requestfailed', (r) => !r.url().includes('127.0.0.1') && console.log('failed', r.url().slice(0, 160), r.failure()?.errorText))
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('console:', m.text().slice(0, 300))
  })
  const MARKET = process.env.MARKET || 'base'
  const CHAIN_HEX = process.env.CHAIN_HEX || '0x2105'
  await page.addInitScript((m) => localStorage.setItem('auto-loop.market', m), MARKET)
  // the Boucle opens on the last pair of the network, else the scanner's best one: start from WETH / USDC as before
  // (PAIR=cbETH/WETH for another one)
  const [PC, PD] = (process.env.PAIR || 'WETH/USDC').split('/')
  if (!MARKET.startsWith('morpho') && !MARKET.startsWith('v4-'))
    await page.addInitScript(([m, c, d]) => localStorage.setItem('auto-loop.pairs', JSON.stringify({ [m]: { collateral: c, debt: d } })), [MARKET, PC, PD])
  if (process.env.EXECUTOR)
    await page.addInitScript(([a, m]) => localStorage.setItem('auto-loop.executors', JSON.stringify({ [m]: a })), [process.env.EXECUTOR, MARKET])
  if (process.env.CLOCK)
    await page.addInitScript((s) => {
      const real = Date.now
      Date.now = () => real() + s * 1000
    }, Number(process.env.CLOCK))
  if (SAFE) await page.exposeFunction('__safeExec', (calls) => safeExec(anvil, SAFE, U, calls))
  await page.addInitScript(
    ([U, BATCH, CHAIN_HEX, SAFE]) => {
      let id = 0
      const rpc = async (method, params) => {
        const r = await fetch('http://127.0.0.1:8545', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: params ?? [] }),
        })
        const j = await r.json()
        if (j.error) {
          const e = new Error(j.error.message)
          e.code = j.error.code
          e.data = j.error.data
          throw e
        }
        return j.result
      }
      // like a real wallet: its own gas estimate plus a margin (anvil's bare estimate can fall short on routes whose
      // gas use depends on gasleft(), and the transaction then runs out of gas)
      const send = async (tx) => {
        if (tx.gas) return rpc('eth_sendTransaction', [tx])
        const est = BigInt(await rpc('eth_estimateGas', [tx]))
        return rpc('eth_sendTransaction', [{ ...tx, gas: '0x' + ((est * 13n) / 10n).toString(16) }])
      }
      window.__calls = []
      window.ethereum = {
        isMetaMask: true,
        on() {},
        removeListener() {},
        async request({ method, params }) {
          window.__calls.push(method)
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [SAFE || U]
          // a Safe cannot give the key signature the protocols check: the app must never ask for one
          if (SAFE && method.startsWith('eth_sign')) throw Object.assign(new Error('Safe : signature de message refusée par le test'), { code: 4001 })
          if (SAFE && method === 'eth_sendTransaction') return window.__safeExec([params[0]])
          if (method === 'eth_chainId') return CHAIN_HEX
          if (method === 'wallet_switchEthereumChain' || method === 'wallet_requestPermissions') return null
          // BATCH=1: an EIP-5792 wallet that sends a batch atomically (the calls one by one, all undone if one fails)
          if (method === 'wallet_getCapabilities') {
            if (!BATCH) throw Object.assign(new Error('Method not supported'), { code: 4200 })
            return { [CHAIN_HEX]: { atomic: { status: 'supported' } } }
          }
          if (method === 'wallet_sendCalls' && SAFE) {
            // one Safe transaction for the whole batch (MultiSendCallOnly), all or nothing
            const { calls } = params[0]
            window.__batch = calls.length
            let receipts = []
            try {
              const hash = await window.__safeExec(calls)
              receipts = [await rpc('eth_getTransactionReceipt', [hash])]
            } catch (e) {
              console.error('safe batch failed: ' + e.message)
            }
            const id = '0x' + Date.now().toString(16).padStart(64, '0')
            window.__bundles = { ...window.__bundles, [id]: { ok: receipts.length > 0, receipts } }
            return { id }
          }
          if (method === 'wallet_sendCalls') {
            const { calls } = params[0]
            window.__batch = calls.length
            const snap = await rpc('evm_snapshot')
            const receipts = []
            let ok = true
            for (const c of calls) {
              const hash = await send({ from: U, to: c.to, data: c.data, value: c.value }).catch(() => null)
              let r = null
              for (let i = 0; hash && !r && i < 120; i++) {
                r = await rpc('eth_getTransactionReceipt', [hash])
                if (!r) {
                  await new Promise((res) => setTimeout(res, 1000))
                  if (i % 5 === 4) await rpc('evm_mine')
                }
              }
              if (!r || r.status !== '0x1') {
                ok = false
                break
              }
              receipts.push(r)
            }
            if (!ok) await rpc('evm_revert', [snap])
            const id = '0x' + Date.now().toString(16).padStart(64, '0')
            window.__bundles = { ...window.__bundles, [id]: { ok, receipts: ok ? receipts : [] } }
            return { id }
          }
          if (method === 'wallet_getCallsStatus') {
            const b = window.__bundles?.[params[0]]
            return { version: '2.0.0', id: params[0], chainId: CHAIN_HEX, atomic: true, status: b.ok ? 200 : 500, receipts: b.receipts }
          }
          if (method === 'eth_sendTransaction') return send(params[0])
          return rpc(method, params)
        },
      }
    },
    [U, !!process.env.BATCH, CHAIN_HEX, SAFE],
  )
  // the app opens on the Scanner or Positions: the Boucle screen has its own address
  await page.goto(process.env.APP_URL || 'http://localhost:5173/#boucle')
  await page.getByText('Connecter le portefeuille').first().click()
  await page.waitForSelector('.summary', { timeout: 30000 })
  if (mode === 'deploy') {
    // the summary's single button deploys the missing contract, then turns into the screen's own action
    // the shared contract may already be on chain (the app then uses it by itself): nothing to deploy
    await page
      .locator('.summary button', { hasText: 'Déployer le contrat' })
      .click({ timeout: 60000 })
      .catch(() => console.log('no deploy button: shared contract already there?'))
    // up to 7 min: on a cold Ethereum fork the Morpho market list reads every market upstream (5 min in the cloud)
    await page.waitForSelector('p:has-text("Contrat Auto-loop vérifié")', { timeout: 420000 }).catch(() => console.log('no verified line'))
    await page.screenshot({ path: `${outPrefix}-apres.png`, fullPage: true })
    console.log('verified line:', await page.locator('p:has-text("Contrat Auto-loop vérifié")').allTextContents())
    console.log('notices:', (await page.locator('.notice').allTextContents()).join(' | '))
    console.log('saved:', await page.evaluate(() => localStorage.getItem('auto-loop.executors')))
    if (!(await page.locator('p:has-text("Contrat Auto-loop vérifié")').count())) fail('contrat non déployé ou non vérifié')
    return browser.close()
  }
  if (mode === 'reinvest') return reinvest(page, browser)
  // positions: the Positions screen of the account
  if (mode === 'positions') {
    await page.getByRole('tab', { name: 'Positions' }).or(page.locator('nav >> text=Positions')).first().click()
    await page.waitForSelector('.pos-card:has-text("Ethereum")', { timeout: 120000 }).catch(() => console.log('no Ethereum card'))
    await page.waitForTimeout(3000)
    await page.screenshot({ path: `${outPrefix}.png`, fullPage: true })
    console.log('metrics:', (await page.locator('.metric').allInnerTexts()).map((t) => t.replace(/\n/g, ' ')).join(' | '))
    console.log('notices:', (await page.locator('.notice').allTextContents()).join(' | '))
    console.log('buttons:', (await page.locator('.card button').allTextContents()).join(' | '))
    return browser.close()
  }
  // rebalance: Positions, first card, HF_TARGET=1,30 chosen in its « Health factor cible » fold, then « Ramener à »;
  // the Boucle opens prefilled (« Fermer / réduire » or « Augmenter ») and the flow below signs it
  if (mode === 'rebalance') {
    await page.locator('nav >> text=Positions').first().click()
    // position cards are collapsed: open the first one, then its « Health factor cible » block
    await page.locator('.pos-card .pos-toggle').first().click({ timeout: 120000 })
    await page.locator('.card summary:has-text("Health factor cible")').first().click({ timeout: 120000 })
    if (process.env.HF_TARGET) await page.locator('.card label:has-text("Cible") select').first().selectOption({ label: process.env.HF_TARGET })
    await page.waitForTimeout(1000)
    console.log('rebalance:', (await page.locator('.notice, .rebalance-up').allTextContents()).join(' | '))
    await page.locator('.card button:has-text("Ramener à")').first().click({ timeout: 30000 })
    await page.waitForTimeout(5000)
  }
  // bestmove (A12): Positions, first card, its « Meilleur mouvement » fold; logs the ranked moves, then « Ouvrir » on the
  // row whose move starts with TARGET (« Dette → USDT0 », « eMode → », « Morpho »…; default the first) and logs the tab it
  // opened with its preselected target. SIGN=1 then signs that tab like the other modes (SLIP, TX_WAIT apply).
  if (mode === 'bestmove') {
    await page.locator('nav >> text=Positions').first().click()
    // the first Aave v3 card (the only ones with the fold), CARD=Plasma: the first whose title holds that text
    const cards = page.locator('.pos-card:has(summary:has-text("Meilleur mouvement"))')
    const card = (process.env.CARD ? cards.filter({ has: page.locator('.pos-title', { hasText: process.env.CARD }) }) : cards).first()
    await card.locator('.pos-toggle').click({ timeout: 120000 })
    await card.locator('summary:has-text("Meilleur mouvement")').click({ timeout: 30000 })
    await card
      .locator('table.best-moves')
      .waitFor({ timeout: 120000 })
      .catch(() => console.log('no table of moves'))
    // Morpho and Aave v4 are read once the fold opens
    await page.waitForTimeout(Number(process.env.WAIT || 15000))
    console.log('card:', (await card.locator('.pos-title').innerText()).replace(/\s+/g, ' '))
    console.log('fold:', await card.locator('summary:has-text("Meilleur mouvement") .fold-value').innerText())
    const rows = await card.locator('table.best-moves tbody tr').allInnerTexts()
    console.log('moves:\n ' + rows.map((t) => t.replace(/\s+/g, ' ')).join('\n '))
    console.log('notes:', (await card.locator('.fold-body p.muted').allTextContents()).filter((t) => /Écartés|Illisible|Lecture/.test(t)).join(' | '))
    await page.screenshot({ path: `${outPrefix}-positions.png`, fullPage: true })
    await card.screenshot({ path: `${outPrefix}-carte.png` })
    const rowsOf = card.locator('table.best-moves tbody tr')
    const row = process.env.TARGET ? rowsOf.filter({ hasText: process.env.TARGET }).first() : rowsOf.first()
    if (!(await row.count())) {
      fail(`mouvement ${process.env.TARGET} absent`)
      return browser.close()
    }
    await row.locator('button:has-text("Ouvrir")').click()
    await page.waitForTimeout(8000)
    console.log('tab:', await page.locator('[role=radio][aria-checked=true]').first().textContent())
    const target = page.locator('label:has-text("Nouvelle dette") select, label:has-text("Nouveau collatéral") select, label:has-text("Déplacement") select')
    if (await target.count()) console.log('preselected:', await target.first().evaluate((s) => s.options[s.selectedIndex]?.textContent))
    const picked = page.locator('table.emodes tbody tr:has(input[type=radio]:checked)')
    if (await picked.count()) console.log('eMode picked:', (await picked.first().innerText()).replace(/\s+/g, ' '))
    if (!process.env.SIGN) {
      await page.screenshot({ path: `${outPrefix}-onglet.png`, fullPage: true })
      return browser.close()
    }
  }
  // FROM_POSITIONS=1: the market comes from the Positions screen's first « Gérer » button (as a user would reach it)
  if (process.env.FROM_POSITIONS) {
    await page.locator('nav >> text=Positions').first().click()
    await page
      .locator(`.card button:has-text("${mode === 'emode' ? 'Changer d’eMode' : 'Gérer'}")`)
      .first()
      .click({ timeout: 120000 })
    await page.waitForTimeout(5000)
  }
  // COLL=cbETH: another collateral than the default pair's; DEBT=USDC: the debt (Morpho: the loan token of the market)
  if (process.env.COLL) await pickToken(page, 'Collatéral', process.env.COLL)
  if (process.env.DEBT) await pickToken(page, 'Dette', process.env.DEBT)
  if (mode === 'roll2') return roll2(page, browser)
  if (mode === 'emode') {
    await page.getByRole('radio', { name: 'Changer d’eMode' }).click({ timeout: 60000 })
    await page.waitForSelector('table.emodes', { timeout: 120000 })
    // the position is read again every 15 s: let the table settle before reading its rows
    await page.waitForTimeout(3000)
    console.log('emodes:', (await page.locator('table.emodes tbody tr').allTextContents()).map((t) => t.replace(/\s+/g, ' ')).join(' | '))
    if (process.env.TARGET) {
      const row = page.locator('table.emodes tbody tr', { hasText: process.env.TARGET === '0' ? 'Sans eMode' : `n° ${process.env.TARGET}` }).first()
      // a refused category sits in the closed « Refusés par Aave » fold: its radio cannot be picked
      if (!(await row.isVisible().catch(() => false))) await page.locator('summary', { hasText: 'Refusés par Aave' }).click()
      const radio = row.locator('input[type=radio]')
      console.log('target:', (await row.innerText()).replace(/\s+/g, ' '), 'enabled:', await radio.isEnabled())
      if (await radio.isEnabled()) await radio.check()
    }
  }
  if (mode === 'refi') {
    await page.getByRole('radio', { name: 'Refinancer' }).click({ timeout: 60000 })
    await page.waitForTimeout(8000)
    if (process.env.TARGET) {
      const sel = page.locator('label:has-text("Déplacement") select')
      // the routes come in as each place is read (spokes, Aave pools, Morpho markets): up to 3 min on a fork. A single
      // possible move shows no selector: after 20 s without one, that move is taken
      let options = []
      for (let i = 0; i < 90; i++) {
        if (i) await page.waitForTimeout(2000)
        if (!(await sel.count())) {
          if (i >= 10) break
          continue
        }
        options = await sel.locator('option').allTextContents()
        if (options.some((t) => t.startsWith(process.env.TARGET))) break
      }
      const label = options.find((t) => t.startsWith(process.env.TARGET))
      if (!label && !(await sel.count())) console.log('target: the only move offered')
      else if (!label) {
        console.log('target: none of', options.join(' | '))
        await page.screenshot({ path: `${outPrefix}-avant.png`, fullPage: true })
        if (process.env.E2E_STRICT) process.exitCode = 1
        return browser.close()
      } else {
        console.log('target:', label)
        await sel.selectOption({ label })
      }
    }
  }
  // AGG=Velora|KyberSwap forces one aggregator instead of the best-price comparison
  if (mode.startsWith('close') || mode === 'reduce') await page.getByRole('radio', { name: 'Fermer / réduire' }).click()
  // swap (v2): TARGET=cbETH the new collateral, PART=50 % (default Tout)
  // mroll (Morpho): « Changer de marché » / « Renouveler », TARGET=<start of the new market's label>
  // debt (v2): « Changer de dette », TARGET=USDT0 the new debt asset, PART=50 % (default Tout)
  if (mode === 'swap' || mode === 'renew' || mode === 'mroll' || mode === 'debt') {
    const tab =
      mode === 'mroll' ? /Changer de marché|Renouveler/ : mode === 'renew' ? 'Renouveler' : mode === 'debt' ? 'Changer de dette' : 'Changer de collatéral'
    await page.getByRole('radio', { name: tab }).click({ timeout: 60000 })
    await page.waitForTimeout(5000)
    if (process.env.TARGET) {
      const field = { mroll: 'Nouveau marché', renew: 'Nouveau PT', debt: 'Nouvelle dette' }[mode] ?? 'Nouveau collatéral'
      const sel = page.locator(`label:has-text("${field}") select`)
      const options = await sel.locator('option').allTextContents()
      const label = options.find((t) => t.startsWith(process.env.TARGET + (mode === 'mroll' ? '' : ' ')))
      console.log('target:', label)
      // a renamed or delisted token would otherwise leave the default option selected (USDt became USDT, 03/12/2026)
      if (!label) {
        fail(`cible ${process.env.TARGET} absente : ${options.join(' | ')}`)
        return browser.close()
      }
      await sel.selectOption({ label })
    }
    await page
      .getByRole('radio', { name: process.env.PART || 'Tout' })
      .click({ timeout: 30000 })
      .catch(() => console.log('no part selector'))
  }
  // the aggregator lives in the collapsed "Réglages" block
  if (process.env.AGG) {
    await page.locator('summary', { hasText: 'Réglages' }).click()
    await page.getByRole('radio', { name: process.env.AGG }).click()
  }
  // SLIP='1 %' : another slippage than the default (a frozen fork drifts from the live quotes)
  if (process.env.SLIP) {
    if (!process.env.AGG) await page.locator('summary', { hasText: 'Réglages' }).click()
    await page.getByRole('radio', { name: process.env.SLIP, exact: true }).click()
  }
  if (mode === 'reduce') {
    await page.waitForTimeout(3000)
    await page.locator('input[type=range]').first().fill('2')
  }
  // CAPITAL=USDC|wstETH (v2): the capital token, AMOUNT its amount (default 1, or 0 for "increase")
  if ((mode === 'open' || mode === 'increase') && process.env.CAPITAL) {
    const sel = page.locator('select[aria-label="Token du capital"]')
    await sel.waitFor({ timeout: 30000 })
    // options read « WETH · 1,9 k $ » once held: match the symbol (ETH = the native token, wrapped in the same operation)
    const label = await sel
      .locator('option')
      .evaluateAll((os, c) => os.map((o) => o.textContent.trim()).find((t) => t === c || t.startsWith(c + ' ·')), process.env.CAPITAL)
    await sel.selectOption({ label })
  }
  if (mode === 'open') {
    await page.getByLabel('Montant du capital').fill(process.env.AMOUNT || '1')
    await page.locator('input[type=range]').fill(process.env.LEV || '3')
  }
  if (mode === 'increase') {
    await page.waitForSelector('h2:has-text("Augmenter la position")', { timeout: 30000 })
    await page.getByLabel('Montant du capital').fill(process.env.AMOUNT || '0')
    await page.locator('input[type=range]').fill('4')
  }
  // WAIT=<ms>: longer when quotes go through Pendle on a fork (each simulation reads many slots upstream)
  await page.waitForTimeout(Number(process.env.WAIT || 8000))
  const btn0 = page.locator('button.btn.primary')
  for (let i = 0; i < 60 && /Cotation/.test((await btn0.textContent()) ?? ''); i++) await page.waitForTimeout(2000)
  await page.screenshot({ path: `${outPrefix}-avant.png`, fullPage: true })
  const btn = page.locator('button.btn.primary')
  console.log('button:', await btn.textContent(), 'enabled:', await btn.isEnabled(), 'title:', await btn.getAttribute('title'))
  console.log('notices:', (await page.locator('.notice').allTextContents()).join(' | '))
  console.log('metrics:', (await page.locator('.metric, .sum-item').allInnerTexts()).map((t) => t.replace(/\n/g, ' ')).join(' | '))
  console.log('quotes:', (await page.locator('p:has-text("Devis comparés")').allTextContents()).join(' | '))
  if (process.env.CAPITAL) {
    await page.locator('summary', { hasText: 'Devis' }).click()
    console.log('quote lines:', (await page.locator('p:has-text("Capital :"), p:has-text("Emprunt :")').allTextContents()).join(' | '))
    console.log('steps:', (await page.locator('.steps li, ol li').allTextContents()).join(' | '))
    // closed again: its calldata would look like a transaction hash to the wait below
    await page.locator('summary', { hasText: 'Devis' }).click()
  }
  console.log('reason:', (await page.locator('.sum-reason').allTextContents()).join(' | '))
  // the quotes refresh on a timer and the button is disabled while they do: give it a moment before calling it off
  for (let i = 0; i < 30 && !(await btn.isEnabled()); i++) await page.waitForTimeout(2000)
  if (!(await btn.isEnabled())) fail(`bouton désactivé : ${await btn.getAttribute('title')}`)
  if (await btn.isEnabled()) {
    await btn.click()
    // until the outcome, up to TX_WAIT seconds (4 min by default): a hash or « Transaction incluse » shows mid-way, and a
    // v4 refinance to a new spoke (6 steps) takes about 85 s on a fork (25/11/2026), over 4 min on a cold one (03/12/2026)
    let waited = 0
    for (let i = 0; i < Number(process.env.TX_WAIT || 240); i++, waited++) {
      await page.waitForTimeout(1000)
      const t = await page.locator('main, .page').first().innerText()
      if (
        /Position ouverte|Position augmentée|Position réduite|Position fermée|Collatéral changé|Dette changée|PT renouvelé|Position déplacée|Position refinancée|Compte passé en|Compte sorti|réussi|échoué|Erreur|Revert/i.test(
          t,
        ) &&
        i > 3
      )
        break
    }
    console.log('waited:', waited, 's')
    await page.screenshot({ path: `${outPrefix}-apres.png`, fullPage: true })
    console.log('wallet calls:', [...new Set(await page.evaluate(() => window.__calls))].join(','))
    const after = (await page.locator('.notice, .success').allTextContents()).join(' | ')
    console.log('notices after:', after)
    if (!/Position|Collatéral changé|Dette changée|PT renouvelé|Compte passé en|Compte sorti|réussi/i.test(after) || /échoué|Erreur|Revert/i.test(after))
      fail('pas de succès après signature')
    console.log('real amounts:', (await page.locator('.outcome li').allTextContents()).join(' | '))
    const show = page.locator('button:has-text("Afficher la paire")')
    if (await show.count()) {
      await show.click()
      await page.waitForTimeout(6000)
      console.log('pair after:', (await page.locator('.metric').allInnerTexts()).map((t) => t.replace(/\n/g, ' ')).join(' | '))
      await page.screenshot({ path: `${outPrefix}-paire.png`, fullPage: true })
    }
  }
  await browser.close()
})()

/**
 * Picks a token in a searchable picker: open it, search the symbol, take the first match. Tried again when the picker
 * is re-rendered while open (the v4 and Morpho screens rebuild the market card once the pair's state arrives, which
 * takes a while on a cold fork).
 */
async function pickToken(page, label, symbol) {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.locator(`.picker:has-text("${label}") .picker-btn`).first().click({ timeout: 30000 })
      await page.getByLabel(`Rechercher : ${label}`).fill(symbol, { timeout: 10000 })
      await page.keyboard.press('Enter')
      break
    } catch (e) {
      if (attempt >= 4) throw e
      console.log(`picker ${label} re-rendered, again (${attempt})`)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(5000)
    }
  }
  await page.waitForTimeout(5000)
}

function fail(why) {
  console.log('E2E FAIL:', why)
  if (process.env.E2E_STRICT) process.exitCode = 1
}

async function reinvest(page, browser) {
  await page.getByRole('radio', { name: 'Réinvestir' }).click({ timeout: 60000 })
  const btn = page.locator('button.btn.primary')
  const log = async (tag) => {
    console.log(tag, 'button:', await btn.textContent(), 'enabled:', await btn.isEnabled())
    console.log('  reason:', (await page.locator('.sum-reason').allTextContents()).join(' | '))
    console.log('  summary:', (await page.locator('.sum-item').allInnerTexts()).map((t) => t.replace(/\n/g, ' ')).join(' | '))
    console.log('  notices:', (await page.locator('.notice, .success').allTextContents()).join(' | '))
    for (const v of globalThis.__inflight?.values() ?? []) console.log('  in flight', Date.now() - v.t0, 'ms', v.methods)
  }
  if (process.env.SLIP) {
    await page.locator('summary', { hasText: 'Réglages' }).click()
    await page.getByRole('radio', { name: process.env.SLIP, exact: true }).click()
  }
  if (process.env.OPEN_STEPS) await page.locator('summary', { hasText: 'Étapes' }).click()
  for (let step = 0; step < 8; step++) {
    // wait for the button to be ready (rewards read, quote fetched)
    for (let i = 0; i < 150 && !(await btn.isEnabled()); i++) await page.waitForTimeout(1000)
    await page.waitForTimeout(1500)
    await page.screenshot({ path: `${outPrefix}-${step}.png`, fullPage: true })
    await log(`step ${step}`)
    const text = await btn.textContent()
    if (!(await btn.isEnabled())) break
    await btn.click()
    if (/Augmenter la position/.test(text)) {
      await page.waitForTimeout(8000)
      console.log('open tab capital:', await page.getByLabel('Montant du capital').inputValue())
      console.log('open tab leverage:', await page.locator('input[type=range]').first().inputValue())
      console.log('open tab notices:', (await page.locator('.notice').allTextContents()).join(' | '), '/ button:', await btn.textContent())
      await page.screenshot({ path: `${outPrefix}-augmenter.png`, fullPage: true })
      break
    }
    // while a flow runs, its progress (.tx, aria-busy) takes the button's place in the summary
    for (let i = 0; i < 300; i++) {
      await page.waitForTimeout(1000)
      const t = (await page.locator('.tx[aria-busy=true]').count()) ? 'en cours…' : await btn.textContent()
      if (i % 10 === 0) console.log('  ', i, 's:', t)
      if (!t.endsWith('…') && i > 2) break
      // automine makes no block after the transaction's own: when the app's first receipt poll came before that block
      // was done (a swap reads many pool slots from the fork), it waits for a next block forever. A live chain has one.
      if (i % 5 === 4) await anvil('evm_mine', [])
    }
  }
  console.log('wallet calls:', [...new Set(await page.evaluate(() => window.__calls))].join(','))
  await browser.close()
}

// roll2: « Renouveler » when the new PT cannot be flash-borrowed: close, then open the new PT with the old one as capital
async function roll2(page, browser) {
  const btn = page.locator('button.btn.primary')
  const waitDone = async (re) => {
    for (let i = 0; i < 120; i++) {
      await page.waitForTimeout(1000)
      if (i % 5 === 4) await anvil('evm_mine', [])
      if (re.test(await page.locator('.summary').innerText())) return true
    }
    return false
  }
  const log = async (tag) => {
    console.log(
      tag,
      'button:',
      await btn.textContent(),
      'enabled:',
      await btn.isEnabled(),
      'reason:',
      (await page.locator('.sum-reason').allTextContents()).join(' | '),
    )
    console.log('  notices:', (await page.locator('.notice').allTextContents()).join(' | '))
    console.log('  metrics:', (await page.locator('.metric, .sum-item').allInnerTexts()).map((t) => t.replace(/\n/g, ' ')).join(' | '))
  }
  await page.getByRole('radio', { name: 'Renouveler' }).click({ timeout: 60000 })
  await page.locator('button:has-text("Fermer, puis ouvrir")').click({ timeout: 90000 })
  await page.waitForTimeout(8000)
  await page.screenshot({ path: `${process.argv[3]}-1-fermer.png`, fullPage: true })
  await log('close')
  if (!(await btn.isEnabled())) return browser.close()
  await btn.click()
  console.log('closed:', await waitDone(/Position fermée|échoué|Erreur/i), (await page.locator('.summary').innerText()).replace(/\n/g, ' ').slice(0, 400))
  const next = page.locator('button:has-text("au même levier")')
  if (!(await next.count())) return browser.close()
  await next.click()
  await page.waitForTimeout(15000)
  await page.screenshot({ path: `${process.argv[3]}-2-ouvrir.png`, fullPage: true })
  await log('open')
  console.log(
    '  capital:',
    await page
      .locator('select[aria-label="Token du capital"]')
      .inputValue()
      .catch(() => '?'),
    await page.getByLabel('Montant du capital').inputValue(),
  )
  if (!(await btn.isEnabled())) return browser.close()
  await btn.click()
  console.log('opened:', await waitDone(/Position ouverte|échoué|Erreur/i), (await page.locator('.summary').innerText()).replace(/\n/g, ' ').slice(0, 500))
  await page.screenshot({ path: `${process.argv[3]}-3-apres.png`, fullPage: true })
  await browser.close()
}
