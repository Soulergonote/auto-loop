import { parseAbi } from 'viem'

const swap = '(address router, bytes data, uint256 minOut)'
const sig = '(uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)'
const openParams = `(address collateralAsset, address debtAsset, uint256 initialCollateral, uint256 debtAmount, ${swap} swap)`
const closeParams = `(address collateralAsset, address debtAsset, uint256 repayAmount, uint256 collateralToWithdraw, uint256 collateralToSell, ${swap} swap)`

/** LeverageExecutor v1: still used by executors deployed before v2 (positions live in the user's Aave account). */
export const executorAbiV1 = parseAbi([
  'constructor(address pool, address[] routers)',
  'function POOL() view returns (address)',
  `function open(${openParams} p)`,
  `function openWithSig(${openParams} p, ${sig} delegation)`,
  `function close(${closeParams} p)`,
  `function closeWithSig(${closeParams} p, ${sig} aTokenPermit)`,
  'function isRouterAllowed(address) view returns (bool)',
  'error SameAsset()',
  'error ZeroAmount()',
  'error RouterNotAllowed(address router)',
  'error InvalidFlashLoan()',
  'error InsufficientOutput(uint256 received, uint256 minOut)',
  'error ExcessiveInput(uint256 spent, uint256 maxIn)',
  'error SellExceedsWithdrawn(uint256 toSell, uint256 withdrawn)',
  'error InsufficientToRepayFlashLoan(uint256 balance, uint256 owed)',
  'error ZeroAddress()',
  'error InvalidRouter(address router)',
])

const step = '(address router, address tokenOut, bytes data, uint256 minOut)'
const guard = '(uint256 minHealthFactor, uint256 deadline)'
const openV2 = `(address collateralAsset, address debtAsset, address capitalToken, uint256 capitalAmount, ${step}[] capitalSteps, uint256 debtAmount, ${step}[] steps, ${guard} guard)`
const closeV2 = `(address collateralAsset, address debtAsset, uint256 repayAmount, uint256 collateralToWithdraw, uint256 collateralToSell, ${step}[] steps, address flashLender, ${guard} guard)`
const swapCollV2 = `(address fromAsset, address toAsset, uint256 fromAmount, uint256 toAmount, ${step}[] steps, address flashLender, ${guard} guard)`
const swapCollResult = '(uint256 withdrawn, uint256 supplied, uint256 flashPremium, uint256 healthFactor)'
const swapDebtV2 = `(address fromAsset, address toAsset, uint256 newDebtAmount, uint256 minRepaid, ${step}[] steps, ${guard} guard)`
const swapDebtResult = '(uint256 repaid, uint256 borrowed, uint256 returned, uint256 healthFactor)'
const closeResult =
  '(uint256 debtRepaid, uint256 collateralWithdrawn, uint256 collateralReturned, uint256 debtReturned, uint256 flashPremium, uint256 healthFactor)'

/** LeverageExecutorV2, deployed by the app. */
export const executorAbi = parseAbi([
  'constructor(address pool, address[] routers, (uint8 kind, address lender)[] lenders)',
  'function POOL() view returns (address)',
  `function open(${openV2} p) returns (uint256 collateralSupplied, uint256 debtBorrowed, uint256 healthFactor)`,
  `function openWithSig(${openV2} p, ${sig} delegation) returns (uint256 collateralSupplied, uint256 debtBorrowed, uint256 healthFactor)`,
  `function close(${closeV2} p) returns (${closeResult})`,
  `function closeWithSig(${closeV2} p, ${sig} aTokenPermit) returns (${closeResult})`,
  `function swapCollateral(${swapCollV2} p) returns (${swapCollResult})`,
  `function swapCollateralWithSig(${swapCollV2} p, ${sig} aTokenPermit) returns (${swapCollResult})`,
  `function swapDebt(${swapDebtV2} p) returns (${swapDebtResult})`,
  `function swapDebtWithSig(${swapDebtV2} p, ${sig} delegation) returns (${swapDebtResult})`,
  'function isRouterAllowed(address) view returns (bool)',
  'function flashLenderKind(address) view returns (uint8)',
  'error ZeroAddress()',
  'error SameAsset()',
  'error ZeroAmount()',
  'error Expired(uint256 deadline)',
  'error HealthFactorTooLow(uint256 healthFactor, uint256 minHealthFactor)',
  'error InvalidRouter(address router)',
  'error RouterNotAllowed(address router)',
  'error InvalidFlashLender(address lender)',
  'error FlashLenderNotAllowed(address lender)',
  'error CallerNotLender()',
  'error InitiatorNotSelf()',
  'error InvalidFlashLoan()',
  'error UnexpectedFlashLoan()',
  'error FlashLoanNotExecuted()',
  'error InvalidSteps()',
  'error UnexpectedSteps()',
  'error WrongFinalToken(address tokenOut, address expected)',
  'error InsufficientOutput(uint256 received, uint256 minOut)',
  'error ExcessiveInput(uint256 spent, uint256 maxIn)',
  'error SellExceedsWithdrawn(uint256 toSell, uint256 withdrawn)',
  'error InsufficientToRepayFlashLoan(uint256 balance, uint256 owed)',
  'error RepaidTooLittle(uint256 repaid, uint256 minRepaid)',
])

export const poolAbi = parseAbi([
  'struct ReserveDataLegacy { uint256 configuration; uint128 liquidityIndex; uint128 currentLiquidityRate; uint128 variableBorrowIndex; uint128 currentVariableBorrowRate; uint128 currentStableBorrowRate; uint40 lastUpdateTimestamp; uint16 id; address aTokenAddress; address stableDebtTokenAddress; address variableDebtTokenAddress; address interestRateStrategyAddress; uint128 accruedToTreasury; uint128 unbacked; uint128 isolationModeTotalDebt; }',
  'function getReserveData(address asset) view returns (ReserveDataLegacy)',
  'function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)',
  'function getUserEMode(address user) view returns (uint256)',
  'function getUserConfiguration(address user) view returns ((uint256 data))',
  'function FLASHLOAN_PREMIUM_TOTAL() view returns (uint128)',
  'function ADDRESSES_PROVIDER() view returns (address)',
  'function getReservesList() view returns (address[])',
  'function getEModeCategoryLabel(uint8 id) view returns (string)',
  'function getEModeCategoryCollateralConfig(uint8 id) view returns ((uint16 ltv, uint16 liquidationThreshold, uint16 liquidationBonus))',
  'function getEModeCategoryCollateralBitmap(uint8 id) view returns (uint128)',
  'function getEModeCategoryBorrowableBitmap(uint8 id) view returns (uint128)',
  'function getEModeCategoryLtvzeroBitmap(uint8 id) view returns (uint128)',
  // before Aave v3.2 (SparkLend): one call per category, the reserves carry their category in their configuration
  'function getEModeCategoryData(uint8 id) view returns ((uint16 ltv, uint16 liquidationThreshold, uint16 liquidationBonus, address priceSource, string label))',
  'function setUserEMode(uint8 categoryId)',
  'function withdraw(address asset, uint256 amount, address to) returns (uint256)',
])

export const providerAbi = parseAbi(['function getPriceOracle() view returns (address)'])

export const oracleAbi = parseAbi(['function getAssetsPrices(address[] assets) view returns (uint256[])'])

export const erc20Abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function nonces(address owner) view returns (uint256)',
  'function DOMAIN_SEPARATOR() view returns (bytes32)',
])

export const debtTokenAbi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function borrowAllowance(address fromUser, address toUser) view returns (uint256)',
  'function approveDelegation(address delegatee, uint256 amount)',
  'function name() view returns (string)',
  'function nonces(address owner) view returns (uint256)',
  'function DOMAIN_SEPARATOR() view returns (bytes32)',
])

const marketParams = '(address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)'
const openMorpho = `(${marketParams} market, address capitalToken, uint256 capitalAmount, ${step}[] capitalSteps, uint256 debtAmount, ${step}[] steps, ${guard} guard)`
const closeMorpho = `(${marketParams} market, uint256 repayAmount, uint256 collateralToWithdraw, uint256 collateralToSell, ${step}[] steps, ${guard} guard)`
const rollMorpho = `(${marketParams} from, ${marketParams} to, uint256 repayAmount, uint256 collateralToMove, ${step}[] steps, ${guard} guard)`
const authSigs = '(uint256 nonce, uint256 deadline, (uint8 v, bytes32 r, bytes32 s) grant, (uint8 v, bytes32 r, bytes32 s) revoke)'
const closeMorphoResult = '(uint256 debtRepaid, uint256 collateralWithdrawn, uint256 collateralReturned, uint256 loanReturned, uint256 healthFactor)'
const rollMorphoResult = '(uint256 debtRepaid, uint256 collateralWithdrawn, uint256 collateralSupplied, uint256 debtBorrowed, uint256 healthFactor)'

/** LeverageExecutorMorpho: the same swap steps against Morpho Blue markets, deployed by the app (one per chain). */
/** LeverageExecutorMorpho.refinance: Aave v3 <-> Morpho, same pair, no swap */
const refinanceMorpho = `(address pool, ${marketParams} market, bool toMorpho, uint256 debtAmount, uint256 collateralAmount, (uint256 minHealthFactor, uint256 deadline) guard)`
const refinanceResult = '(uint256 debtMoved, uint256 collateralMoved, uint256 healthFactor)'

export const morphoExecutorAbi = parseAbi([
  'constructor(address morpho, address[] routers, address[] aavePools)',
  'function MORPHO() view returns (address)',
  'function isAavePool(address) view returns (bool)',
  `function refinance(${refinanceMorpho} p) returns (${refinanceResult})`,
  `function refinanceWithAuth(${refinanceMorpho} p, ${authSigs} auth, (uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) aaveSig) returns (${refinanceResult})`,
  `event Refinanced(address indexed user, address indexed pool, bytes32 indexed marketId, bool toMorpho, ${refinanceResult} result)`,
  'error PoolNotAllowed(address pool)',
  `function open(${openMorpho} p) returns (uint256 collateralSupplied, uint256 debtBorrowed, uint256 healthFactor)`,
  `function openWithAuth(${openMorpho} p, ${authSigs} auth) returns (uint256 collateralSupplied, uint256 debtBorrowed, uint256 healthFactor)`,
  `function close(${closeMorpho} p) returns (${closeMorphoResult})`,
  `function closeWithAuth(${closeMorpho} p, ${authSigs} auth) returns (${closeMorphoResult})`,
  `function roll(${rollMorpho} p) returns (${rollMorphoResult})`,
  `function rollWithAuth(${rollMorpho} p, ${authSigs} auth) returns (${rollMorphoResult})`,
  `function healthFactor(${marketParams} market, address user) view returns (uint256)`,
  'function isRouterAllowed(address) view returns (bool)',
  `event PositionOpened(address indexed user, bytes32 indexed marketId, address capitalToken, uint256 capitalAmount, uint256 collateralSupplied, uint256 debtBorrowed, uint256 healthFactor)`,
  `event PositionClosed(address indexed user, bytes32 indexed marketId, ${closeMorphoResult} result)`,
  `event PositionRolled(address indexed user, bytes32 indexed fromId, bytes32 indexed toId, ${rollMorphoResult} result)`,
  'event Swapped(address indexed user, address indexed router, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)',
  'error ZeroAddress()',
  'error SameAsset()',
  'error SameMarket()',
  'error LoanTokenMismatch()',
  'error ZeroAmount()',
  'error Expired(uint256 deadline)',
  'error HealthFactorTooLow(uint256 healthFactor, uint256 minHealthFactor)',
  'error InvalidRouter(address router)',
  'error RouterNotAllowed(address router)',
  'error CallerNotLender()',
  'error UnexpectedFlashLoan()',
  'error FlashLoanNotExecuted()',
  'error InvalidSteps()',
  'error UnexpectedSteps()',
  'error WrongFinalToken(address tokenOut, address expected)',
  'error InsufficientOutput(uint256 received, uint256 minOut)',
  'error ExcessiveInput(uint256 spent, uint256 maxIn)',
  'error SellExceedsWithdrawn(uint256 toSell, uint256 withdrawn)',
  'error InsufficientToRepayFlashLoan(uint256 balance, uint256 owed)',
  'error AuthorizationNotRevoked()',
])

/** Morpho Blue (the singleton), the reads and the authorization the app uses. */
export const morphoAbi = parseAbi([
  `function idToMarketParams(bytes32 id) view returns (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)`,
  'function market(bytes32 id) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)',
  'function position(bytes32 id, address user) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)',
  'function isAuthorized(address authorizer, address authorized) view returns (bool)',
  'function nonce(address authorizer) view returns (uint256)',
  'function setAuthorization(address authorized, bool newIsAuthorized)',
])

export const morphoOracleAbi = parseAbi(['function price() view returns (uint256)'])

/** Morpho's AdaptiveCurveIrm (and any IRM with the same view): borrow rate per second, WAD. */
export const morphoIrmAbi = parseAbi([
  `function borrowRateView(${marketParams} marketParams, (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee) market) view returns (uint256)`,
])

/** Aave v3.2+ DefaultReserveInterestRateStrategyV2: rate curve of a reserve, in bps */
export const rateStrategyAbi = parseAbi([
  'struct InterestRateDataRay { uint16 optimalUsageRatio; uint32 baseVariableBorrowRate; uint32 variableRateSlope1; uint32 variableRateSlope2; }',
  'function getInterestRateDataBps(address reserve) view returns (InterestRateDataRay)',
])

/** Wrapped native token (WETH, WXPL, WMON…): `deposit` wraps the value sent. */
export const wrappedNativeAbi = parseAbi(['function deposit() payable'])

const openV4 = `(address spoke, uint256 collateralId, uint256 debtId, address capitalToken, uint256 capitalAmount, ${step}[] capitalSteps, uint256 debtAmount, ${step}[] steps, ${guard} guard)`
const closeV4 = `(address spoke, uint256 collateralId, uint256 debtId, uint256 repayAmount, uint256 collateralToWithdraw, uint256 collateralToSell, ${step}[] steps, ${guard} guard)`
const permitV4 = '(uint256 amount, uint256 nonce, uint256 deadline, bytes signature)'
const closeV4Result = '(uint256 debtRepaid, uint256 collateralWithdrawn, uint256 collateralReturned, uint256 debtAssetReturned, uint256 healthFactor)'
const swapCollV4 = `(address spoke, uint256 fromId, uint256 toId, uint256 fromAmount, uint256 toAmount, ${step}[] steps, ${guard} guard)`
const swapCollV4Result = '(uint256 withdrawn, uint256 supplied, uint256 healthFactor)'
const swapDebtV4 = `(address spoke, uint256 fromId, uint256 toId, uint256 newDebtAmount, uint256 minRepaid, ${step}[] steps, ${guard} guard)`
const placeV4 = `(uint8 venue, address target, uint256 collateralId, uint256 debtId, ${marketParams} market)`
const refiV4 = `(${placeV4} from, ${placeV4} to, uint256 debtAmount, uint256 collateralAmount, ${guard} guard)`
const refiAuthV4 = `(${permitV4} exit, ${permitV4} enter, ${authSigs} morpho)`

/** LeverageExecutorV4: the same swap steps against Aave v4 spokes, through Aave's Giver and Taker position managers. */
export const v4ExecutorAbi = parseAbi([
  'constructor(address morpho, address giver, address taker, address[] routers, address[] aavePools)',
  'function MORPHO() view returns (address)',
  'function GIVER() view returns (address)',
  'function TAKER() view returns (address)',
  'function isAavePool(address) view returns (bool)',
  `function open(${openV4} p, ${permitV4} permit) returns (uint256 collateralSupplied, uint256 debtBorrowed, uint256 hf)`,
  `function close(${closeV4} p, ${permitV4} permit) returns (${closeV4Result})`,
  `function swapCollateral(${swapCollV4} p, ${permitV4} permit) returns (${swapCollV4Result})`,
  `function swapDebt(${swapDebtV4} p, ${permitV4} permit) returns (${swapDebtResult})`,
  `function refinance(${refiV4} p, ${refiAuthV4} auth) returns (${refinanceResult})`,
  'function isRouterAllowed(address) view returns (bool)',
  'event PositionOpened(address indexed user, address indexed spoke, uint256 collateralId, uint256 debtId, address capitalToken, uint256 capitalAmount, uint256 collateralSupplied, uint256 debtBorrowed, uint256 healthFactor)',
  `event PositionClosed(address indexed user, address indexed spoke, uint256 collateralId, uint256 debtId, ${closeV4Result} result)`,
  `event CollateralSwapped(address indexed user, address indexed spoke, uint256 fromId, uint256 toId, ${swapCollV4Result} result)`,
  `event DebtSwapped(address indexed user, address indexed spoke, uint256 fromId, uint256 toId, ${swapDebtResult} result)`,
  `event Refinanced(address indexed user, ${placeV4} from, ${placeV4} to, ${refinanceResult} result)`,
  'event Swapped(address indexed user, address indexed router, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)',
  'error ZeroAddress()',
  'error SameAsset()',
  'error ZeroAmount()',
  'error Expired(uint256 deadline)',
  'error SpokeNotRegistered(address spoke)',
  'error PoolNotAllowed(address pool)',
  'error RepaidTooLittle(uint256 repaid, uint256 minRepaid)',
  'error NoAaveV4Side()',
  'error SamePlace()',
  'error TokenMismatch()',
  'error AuthorizationNotRevoked()',
  'error CollateralNotEnabled(uint256 reserveId)',
  'error HealthFactorTooLow(uint256 healthFactor, uint256 minHealthFactor)',
  'error InvalidRouter(address router)',
  'error RouterNotAllowed(address router)',
  'error CallerNotLender()',
  'error UnexpectedFlashLoan()',
  'error FlashLoanNotExecuted()',
  'error InvalidSteps()',
  'error UnexpectedSteps()',
  'error WrongFinalToken(address tokenOut, address expected)',
  'error InsufficientOutput(uint256 received, uint256 minOut)',
  'error ExcessiveInput(uint256 spent, uint256 maxIn)',
  'error SellExceedsWithdrawn(uint256 toSell, uint256 withdrawn)',
  'error InsufficientToRepayFlashLoan(uint256 balance, uint256 owed)',
  // what the spoke, the hub and the Taker answer when they refuse (aave-v4)
  'error Unauthorized()',
  'error HealthFactorBelowThreshold()',
  'error InsufficientBorrowAllowance(uint256 allowance, uint256 amount)',
  'error InsufficientWithdrawAllowance(uint256 allowance, uint256 amount)',
  'error AddCapExceeded(uint256 addCap)',
  'error DrawCapExceeded(uint256 drawCap)',
  'error InsufficientLiquidity(uint256 liquidity)',
  'error ReservePaused()',
  'error ReserveFrozen()',
  'error ReserveNotBorrowable()',
])

/** An Aave v4 Spoke: the reads of a position and the user's own setup calls. */
export const v4SpokeAbi = parseAbi([
  'function ORACLE() view returns (address)',
  'function getUserReserveStatus(uint256 reserveId, address user) view returns (bool, bool)',
  'function getUserSuppliedAssets(uint256 reserveId, address user) view returns (uint256)',
  'function getUserTotalDebt(uint256 reserveId, address user) view returns (uint256)',
  'function getUserAccountData(address user) view returns ((uint256 riskPremium, uint256 avgCollateralFactor, uint256 healthFactor, uint256 totalCollateralValue, uint256 totalDebtValueRay, uint256 activeCollateralCount, uint256 borrowCount))',
  'function getReserveCount() view returns (uint256)',
  'function isPositionManager(address user, address positionManager) view returns (bool)',
  'function setUserPositionManager(address positionManager, bool approve)',
  'function setUsingAsCollateral(uint256 reserveId, bool usingAsCollateral, address onBehalfOf)',
  'function multicall(bytes[] data) returns (bytes[])',
])

export const v4OracleAbi = parseAbi(['function getReservePrice(uint256 reserveId) view returns (uint256)'])

/** Aave v4 TakerPositionManager: the allowances the executor borrows and withdraws within. */
export const v4TakerAbi = parseAbi([
  'function isSpokeRegistered(address spoke) view returns (bool)',
  'function approveBorrow(address spoke, uint256 reserveId, address spender, uint256 amount)',
  'function approveWithdraw(address spoke, uint256 reserveId, address spender, uint256 amount)',
  'function borrowAllowance(address spoke, uint256 reserveId, address owner, address spender) view returns (uint256)',
  'function withdrawAllowance(address spoke, uint256 reserveId, address owner, address spender) view returns (uint256)',
  'function nonces(address owner, uint192 key) view returns (uint256)',
])

/** Merkl's Distributor (MERKL_DISTRIBUTOR): the claim and what was already claimed. */
export const distributorAbi = parseAbi([
  'function claim(address[] users, address[] tokens, uint256[] amounts, bytes32[][] proofs)',
  'function claimed(address user, address token) view returns (uint208 amount, uint48 timestamp, bytes32 merkleRoot)',
])

/** Aave Governance v3 (A14): payloads of each network, the executors that run them, and the proposals voted on Ethereum. */
export const aclProviderAbi = parseAbi(['function getACLAdmin() view returns (address)', 'function owner() view returns (address)'])

export const payloadsControllerAbi = parseAbi([
  'struct ExecutionAction { address target; bool withDelegateCall; uint8 accessLevel; uint256 value; string signature; bytes callData; }',
  'struct Payload { address creator; uint8 maximumAccessLevelRequired; uint8 state; uint40 createdAt; uint40 queuedAt; uint40 executedAt; uint40 cancelledAt; uint40 expirationTime; uint40 delay; uint40 gracePeriod; ExecutionAction[] actions; }',
  'function getPayloadsCount() view returns (uint40)',
  'function getPayloadById(uint40 payloadId) view returns (Payload)',
  'function getExecutorSettingsByAccessControl(uint8 accessControl) view returns ((address executor, uint40 delay))',
])

export const governanceExecutorAbi = parseAbi([
  'function executeTransaction(address target, uint256 value, string signature, bytes data, bool withDelegatecall) payable returns (bytes)',
])

export const governanceAbi = parseAbi([
  'struct PayloadRef { uint256 chain; uint8 accessLevel; address payloadsController; uint40 payloadId; }',
  'struct Proposal { uint8 state; uint8 accessLevel; uint40 creationTime; uint24 votingDuration; uint40 votingActivationTime; uint40 queuingTime; uint40 cancelTimestamp; address creator; address votingPortal; bytes32 snapshotBlockHash; bytes32 ipfsHash; uint128 forVotes; uint128 againstVotes; uint256 cancellationFee; PayloadRef[] payloads; }',
  'function getProposalsCount() view returns (uint256)',
  'function getProposal(uint256 proposalId) view returns (Proposal)',
])

/** Edge (Chaos Labs) steward injectors: an update of the risk oracle waiting to be applied, and how to apply it. */
export const stewardInjectorAbi = parseAbi([
  'function checkUpkeep(bytes) view returns (bool upkeepNeeded, bytes performData)',
  'function performUpkeep(bytes performData)',
])

export const multiSendAbi = parseAbi(['function multiSend(bytes transactions) payable'])

export const aaveOracleAbi = parseAbi(['function getAssetPrice(address asset) view returns (uint256)'])
