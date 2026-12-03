#!/usr/bin/env bash
# (Re)forks Base at the latest block in a running anvil, deploys LeverageExecutorV2 with Velora's and KyberSwap's
# routers whitelisted and Morpho Blue as free flash lender (fixed for good: the contract has no owner), and gives the
# test user (anvil account 1) 1.5 WETH. V1=1 deploys the old LeverageExecutor instead (to test v1 executors).
#   anvil --fork-url https://mainnet.base.org --chain-id 8453   # once, in another terminal
#   bash e2e/fork.sh                                            # before each run: the fork must be fresh
# NO_DEPLOY=1 skips the deployment (to test the app's own "Déployer le contrat" button).
# NET=ethereum forks Ethereum instead (anvil started with --chain-id 1): the executor also whitelists Pendle's router,
# live Pendle PTs are listed on Aave Core (contracts/script/ForkListPt.s.sol, SPLIT=1 for separate eModes) and the
# user gets 1 ETH, 20 000 USDC and 5000 USDe. NET=arbitrum does the same on Arbitrum (anvil --chain-id 42161): PT-sUSDai
# 25FEB2027 and 24JUN2027 listed against USDC and USDT, 20 000 USDC to the user (needs an archive RPC: FORK_URL=…).
# NET=morpho: Ethereum (anvil --chain-id 1) for Morpho Blue, 20 000 USDC to the user, no executor (deployed from the app).
# NET=v4: the same fork as NET=morpho, for Aave v4 (its executor is deployed from the app, flash loans come from Morpho).
# NET=base-pendle: Base (anvil --chain-id 8453) with PT-yUTY-17DEC2026 listed against USDC, 20 000 USDC to the user.
# NET=plasma: Plasma (anvil --chain-id 9745), no executor (deployed from the app), 5000 USDe and 5000 USDT0 to the user,
# taken from their aTokens (weekly test pair USDe/USDT0; GHO has almost no DEX liquidity there). NET=monad: Monad (anvil --chain-id 143), same with
# 5000 USDC and 1 WETH. On Monad, run vite with VITE_KYBER_INCLUDED_SOURCES=uniswapv3,uniswap-v4,pancake-v3,curve-stable-ng
# (its prop AMMs and order books revert on a fork) and use SLIP='1 %' in run.cjs (the fork drifts from live quotes).
# NET=gnosis: Gnosis (anvil --chain-id 100), same with 5000 sDAI and 5000 USDC.e (sDAI / USDC.e in eMode, Velora only).
# Optional: SOLC=/path/to/solc-0.8.27 when forge cannot download solc.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
R=${RPC:-http://127.0.0.1:8545}
U=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
DEPLOYER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # anvil account 0, public test key
MORPHO=0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb
if [ "${NET:-base}" = ethereum ]; then
  POOL=0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2
  ROUTERS="[0x6A000F20005980200259B80c5102003040001068,0x6131B5fae19EA4f9D964eAc0408E4408b66337b5,0x888888888889758F76e7103c6CbF23ABbF58F946]"
  DEFAULT_FORK=https://ethereum-rpc.publicnode.com
  ADMIN=0x5300A1a15135EA4dc7aD5a167152C01EFc9b192A # Aave ACL admin (governance executor)
  FUNDS="0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48:20000000000 0x4c9EDD5852cd905f086C759E8383e09bff1E68B3:5000000000000000000000"
  LIST_ENV=""
elif [ "${NET:-base}" = arbitrum ]; then
  POOL=0x794a61358D6845594F94dc1DB02A252b5b4814aD
  ROUTERS="[0x6A000F20005980200259B80c5102003040001068,0x6131B5fae19EA4f9D964eAc0408E4408b66337b5,0x888888888889758F76e7103c6CbF23ABbF58F946]"
  DEFAULT_FORK=https://arbitrum-one-rpc.publicnode.com
  MORPHO=0x6c247b1F6182318877311737BaC0844bAa518F5e
  ADMIN=0xFF1137243698CaA18EE364Cc966CF0e02A4e6327 # Aave ACL admin on Arbitrum (governance executor)
  FUNDS="0xaf88d065e77c8cC2239327C5EDb3A432268e5831:20000000000"
  # USDC as reference reserve; PT-sUSDai-25FEB2027 and 24JUN2027; USDC and USD₮0 borrowable
  LIST_ENV="POOL=$POOL REF=0xaf88d065e77c8cC2239327C5EDb3A432268e5831 BORROW=0xaf88d065e77c8cC2239327C5EDb3A432268e5831,0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9 PTS=0xe9d07c2a3588b9a25edd55664be44ecfe5f92fce,0x9f3c962c7ab12cc823164e2b87e8eeddbf7400c6 DISCOUNTS=${DISCOUNTS:-900,900}"
elif [ "${NET:-base}" = base-pendle ]; then
  # Base with a live PT listed on Aave: PT-yUTY-17DEC2026 (bought with USDC straight through Pendle), USDC borrowable
  POOL=0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
  ROUTERS="[0x6A000F20005980200259B80c5102003040001068,0x6131B5fae19EA4f9D964eAc0408E4408b66337b5,0x888888888889758F76e7103c6CbF23ABbF58F946]"
  DEFAULT_FORK=https://mainnet.base.org
  ADMIN=0x9390B1735def18560c509E2d0bc090E9d6BA257a # Aave ACL admin on Base (governance executor)
  FUNDS="0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913:20000000000"
  LIST_ENV="POOL=$POOL REF=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 BORROW=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 PTS=0x0112e4D09bc228534eef9D52D5A06d6b94244E8E DISCOUNTS=${DISCOUNTS:-1150}"
elif [ "${NET:-base}" = morpho ] || [ "${NET:-base}" = v4 ]; then
  # Ethereum for Morpho Blue: no executor deployed (the app's "Déployer le contrat Morpho" button does it), 20 000 USDC
  # to the user, taken from Aave's aUSDC
  POOL=0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2
  DEFAULT_FORK=https://ethereum-rpc.publicnode.com
elif [ "${NET:-base}" = plasma ]; then
  POOL=0x925a2A7214Ed92428B5b1B090F80b25700095e12
  DEFAULT_FORK=https://rpc.plasma.to
  FUNDS="0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34:5000000000000000000000 0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb:5000000000"
elif [ "${NET:-base}" = gnosis ]; then
  POOL=0xb50201558B00496A145fE76f7424749556E326D8
  DEFAULT_FORK=https://gnosis-rpc.publicnode.com
  FUNDS="0xaf204776c7245bF4147c2612BF6e5972Ee483701:5000000000000000000000 0x2a22f9c3b484c3629090FeED35F17Ff8F88f76F0:5000000000"
elif [ "${NET:-base}" = monad ]; then
  POOL=0x69a5F9AD4f96ebf0a0C792dD42a01cC5C0102fef
  DEFAULT_FORK=https://rpc.monad.xyz
  FUNDS="0x754704Bc059F8C67012fEd69BC8A327a5aafb603:5000000000 0xEE8c0E9f1BFFb4Eb878d8f15f368A02a35481242:1000000000000000000"
else
  POOL=0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
  ROUTERS="[0x6A000F20005980200259B80c5102003040001068,0x6131B5fae19EA4f9D964eAc0408E4408b66337b5]"
  DEFAULT_FORK=https://mainnet.base.org
fi
cast rpc --rpc-url $R anvil_reset "{\"forking\":{\"jsonRpcUrl\":\"${FORK_URL:-$DEFAULT_FORK}\"}}" >/dev/null
if [ "${NET:-base}" = morpho ] || [ "${NET:-base}" = v4 ]; then
  USDC=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
  A=$(cast call --rpc-url $R $POOL "getReserveAToken(address)(address)" $USDC)
  cast rpc --rpc-url $R anvil_impersonateAccount $A >/dev/null
  cast rpc --rpc-url $R anvil_setBalance $A 0xDE0B6B3A7640000 >/dev/null
  cast send --rpc-url $R --unlocked --from $A $USDC "transfer(address,uint256)" $U 20000000000 >/dev/null
  # on mainnet the test account carries an EIP-7702 delegation: Aave v4's Taker would then check its permits through
  # ERC-1271 and refuse them. Cleared so that the account signs as a plain EOA (KEEP_CODE=1 keeps it, to test the
  # approvals by transaction of an account with code)
  [ "${NET:-base}" = v4 ] && [ -z "${KEEP_CODE:-}" ] && cast rpc --rpc-url $R anvil_setCode $U 0x >/dev/null
  echo "fork block $(cast block-number --rpc-url $R), user $U: 20 000 USDC (Morpho Blue, executor to deploy from the app)"
  exit 0
fi
if [ "${NET:-base}" = plasma ] || [ "${NET:-base}" = monad ] || [ "${NET:-base}" = gnosis ]; then
  for T in $FUNDS; do
    A=$(cast call --rpc-url $R $POOL "getReserveAToken(address)(address)" ${T%%:*})
    cast rpc --rpc-url $R anvil_impersonateAccount $A >/dev/null
    cast rpc --rpc-url $R anvil_setBalance $A 0xDE0B6B3A7640000 >/dev/null
    cast send --rpc-url $R --unlocked --from $A ${T%%:*} "transfer(address,uint256)" $U ${T##*:} >/dev/null
  done
  cast rpc --rpc-url $R anvil_setBalance $U 0x3635C9ADC5DEA00000 >/dev/null
  echo "fork block $(cast block-number --rpc-url $R), user $U: $FUNDS (executor to deploy from the app)"
  exit 0
fi
cd "$HERE/../../contracts"
if [ -n "${NO_DEPLOY:-}" ]; then cd - >/dev/null; else
# the address depends on the deployer's nonce at the fork block: pass the printed one to the app (VITE_EXECUTORS)
if [ -n "${V1:-}" ]; then
  forge create ${SOLC:+--use $SOLC} --broadcast --rpc-url $R --private-key $DEPLOYER_KEY \
    src/LeverageExecutor.sol:LeverageExecutor \
    --constructor-args $POOL "$ROUTERS" | grep Deployed
else
  # forge create does not take the lenders' tuple array: deploy the build output with cast
  forge build ${SOLC:+--use $SOLC} >/dev/null
  BYTECODE=$(jq -r .bytecode.object out/LeverageExecutorV2.sol/LeverageExecutorV2.json)
  ARGS=$(cast abi-encode "f(address,address[],(uint8,address)[])" $POOL "$ROUTERS" "[(1,$MORPHO)]")
  echo "Deployed to: $(cast send --rpc-url $R --private-key $DEPLOYER_KEY --create "$BYTECODE${ARGS#0x}" --json | jq -r .contractAddress)"
fi
fi
if [ -n "${ADMIN:-}" ]; then
  cast rpc --rpc-url $R anvil_impersonateAccount $ADMIN >/dev/null
  cast rpc --rpc-url $R anvil_setBalance $ADMIN 0xDE0B6B3A7640000 >/dev/null
  (cd "$HERE/../../contracts" && env $LIST_ENV forge script script/ForkListPt.s.sol --tc ForkListPt ${SOLC:+--use $SOLC} --rpc-url $R --unlocked --sender $ADMIN --broadcast | grep eMode)
  for T in $FUNDS; do
    A=$(cast call --rpc-url $R $POOL "getReserveAToken(address)(address)" ${T%%:*})
    cast rpc --rpc-url $R anvil_impersonateAccount $A >/dev/null
    cast rpc --rpc-url $R anvil_setBalance $A 0xDE0B6B3A7640000 >/dev/null
    cast send --rpc-url $R --unlocked --from $A ${T%%:*} "transfer(address,uint256)" $U ${T##*:} >/dev/null
  done
  echo "fork block $(cast block-number --rpc-url $R), user $U: $FUNDS"
  exit 0
fi
cast send --rpc-url $R --unlocked --from $U 0x4200000000000000000000000000000000000006 "deposit()" --value 1.5ether >/dev/null
# FUND=1: also 5000 USDC and 1 wstETH, taken from their Aave aToken contracts (they hold the underlying)
if [ -n "${FUND:-}" ]; then
  for T in 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913:5000000000 0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452:1000000000000000000; do
    A=$(cast call --rpc-url $R $POOL "getReserveAToken(address)(address)" ${T%%:*})
    cast rpc --rpc-url $R anvil_impersonateAccount $A >/dev/null
    cast rpc --rpc-url $R anvil_setBalance $A 0xDE0B6B3A7640000 >/dev/null
    cast send --rpc-url $R --unlocked --from $A ${T%%:*} "transfer(address,uint256)" $U ${T##*:} >/dev/null
  done
fi
echo "fork block $(cast block-number --rpc-url $R), user $U: 1.5 WETH${FUND:+, 5000 USDC, 1 wstETH}"
