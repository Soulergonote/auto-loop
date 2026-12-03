// A real Safe 1/1 on the anvil fork, for SAFE=1 in run.cjs: the test wallet then shows the Safe's address to the app
// and runs every request the way Ambire runs it for a Safe: one Safe transaction (execTransaction) signed by the
// owner, who also pays the gas. A batch (wallet_sendCalls) goes through MultiSendCallOnly in one Safe transaction.
// The Safe contracts are the official 1.4.1 ones, deployed at the same addresses on every network the app covers.
const {
  encodeFunctionData,
  encodePacked,
  encodeAbiParameters,
  decodeFunctionResult,
  getAddress,
  getContractAddress,
  keccak256,
  pad,
  concat,
  size,
  parseAbi,
} = require('viem')

const FACTORY = '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67'
const SINGLETON_L2 = '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762'
const FALLBACK = '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99'
const MULTISEND = '0x9641d764fc13c8B624c04430C7356C1C7C8102e2'
const ZERO = '0x0000000000000000000000000000000000000000'
const SALT = 4242n

const abi = parseAbi([
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)',
  'function proxyCreationCode() pure returns (bytes)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) returns (bool)',
  'function multiSend(bytes transactions)',
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address, uint256) returns (bool)',
])

/** Sends from the (unlocked) owner with a gas margin, waits for the receipt; throws on a revert. */
async function sendFrom(anvil, from, to, data) {
  const est = await anvil('eth_estimateGas', [{ from, to, data }])
  if (est.error) throw new Error(`estimate: ${est.error.message}`)
  const gas = '0x' + ((BigInt(est.result) * 13n) / 10n).toString(16)
  const { result: hash, error } = await anvil('eth_sendTransaction', [{ from, to, data, gas }])
  if (error) throw new Error(error.message)
  for (let i = 0; i < 60; i++) {
    const { result: r } = await anvil('eth_getTransactionReceipt', [hash])
    if (r) {
      if (r.status !== '0x1') throw new Error(`reverted: ${hash}`)
      return hash
    }
    await new Promise((res) => setTimeout(res, 500))
    if (i % 4 === 3) await anvil('evm_mine', [])
  }
  throw new Error(`no receipt: ${hash}`)
}

/**
 * The owner's Safe 1/1 (the same address for the same owner on every run), created when missing, then the owner's whole
 * balance of each of `tokens` moved into it.
 */
async function createSafe(anvil, owner, tokens) {
  const initializer = encodeFunctionData({ abi, functionName: 'setup', args: [[owner], 1n, ZERO, '0x', FALLBACK, ZERO, 0n, ZERO] })
  const data = encodeFunctionData({ abi, functionName: 'createProxyWithNonce', args: [SINGLETON_L2, initializer, SALT] })
  // the factory's CREATE2 address: salt = keccak(keccak(initializer), saltNonce), code = proxy code + singleton
  const code = await anvil('eth_call', [{ to: FACTORY, data: encodeFunctionData({ abi, functionName: 'proxyCreationCode' }) }, 'latest'])
  const creation = decodeFunctionResult({ abi, functionName: 'proxyCreationCode', data: code.result })
  const safe = getContractAddress({
    opcode: 'CREATE2',
    from: FACTORY,
    salt: keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [keccak256(initializer), SALT])),
    bytecode: concat([creation, pad(SINGLETON_L2, { size: 32 })]),
  })
  const existing = await anvil('eth_getCode', [safe, 'latest'])
  if (!existing.result || existing.result === '0x') await sendFrom(anvil, owner, FACTORY, data)
  for (const token of tokens) {
    const bal = await anvil('eth_call', [{ to: token, data: encodeFunctionData({ abi, functionName: 'balanceOf', args: [owner] }) }, 'latest'])
    const amount = BigInt(bal.result ?? '0x0')
    if (amount > 0n) await sendFrom(anvil, owner, token, encodeFunctionData({ abi, functionName: 'transfer', args: [safe, amount] }))
  }
  return safe
}

/** The owner's approval as Safe signature: r = owner, s = 0, v = 1 (valid when the owner sends execTransaction). */
const ownerSignature = (owner) => concat([pad(owner, { size: 32 }), pad('0x00', { size: 32 }), '0x01'])

/**
 * Runs `calls` as the Safe: one call directly, several through MultiSendCallOnly (delegatecall), in one Safe
 * transaction sent by the owner. Returns the transaction hash.
 */
async function safeExec(anvil, safe, owner, calls) {
  if (calls.some((c) => !c.to)) throw new Error('Un Safe ne peut pas déployer sans fabrique')
  let to, value, data, operation
  if (calls.length === 1) {
    ;({ to } = calls[0])
    value = BigInt(calls[0].value ?? 0)
    data = calls[0].data ?? '0x'
    operation = 0
  } else {
    const packed = concat(
      calls.map((c) => {
        const d = c.data ?? '0x'
        return encodePacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [0, c.to, BigInt(c.value ?? 0), BigInt(size(d)), d])
      }),
    )
    to = MULTISEND
    value = 0n
    data = encodeFunctionData({ abi, functionName: 'multiSend', args: [packed] })
    operation = 1
  }
  const exec = encodeFunctionData({
    abi,
    functionName: 'execTransaction',
    args: [to, value, data, operation, 0n, 0n, 0n, ZERO, ZERO, ownerSignature(owner)],
  })
  return sendFrom(anvil, owner, safe, exec)
}

module.exports = { createSafe, safeExec }
