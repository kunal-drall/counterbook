// @counterbook/sdk: data and math layer for Counterbook (Uniswap v4 hook + vault on HyperEVM
// that prices swaps from HyperCore's order book and rebalances with maker orders via CoreWriter).

// chains & constants
export { hyperEvm, hyperEvmTestnet, SUPPORTED_CHAIN_IDS, isSupportedChainId, type SupportedChainId } from './chains';
export { ADDRESSES, ADDRESSES_TESTNET, PRECOMPILES, coreSystemAddress, type PrecompileName } from './addresses';
export { MANDATE_HYPE_USDC, MANDATE_HYPE_USDC_TESTNET, type Mandate, type MandateToken } from './mandate';
export {
  getNetworkConfig,
  INFO_API_URL,
  WS_URL,
  CORE_EXPLORER_URL,
  type NetworkConfig,
  type NetworkAddresses,
  type V4Addresses,
} from './network';

// precompiles
export {
  encodePrecompileArgs,
  decodePrecompileResult,
  tryReadPrecompile,
  readBbo,
  readOraclePx,
  readMarkPx,
  readSpotPx,
  readSpotBalance,
  readCoreUserExists,
  readL1BlockNumber,
  readMarketSnapshot,
  PrecompileError,
  PRECOMPILE_SPECS,
  type PrecompileClient,
  type PrecompileArgs,
  type PrecompileValues,
  type PrecompileCall,
  type PrecompileResult,
  type PrecompileErrorKind,
  type MarketSnapshot,
} from './precompiles';

// units
export {
  spotPxToX18,
  perpPxToX18,
  sqrtPriceX96ToPriceX18,
  priceX18ToSqrtPriceX96,
  refSqrtPriceX96,
  sqrtBigInt,
  coreWeiToEvm,
  evmToCoreWei,
  formatX18,
  formatUnitsFixed,
  parseDecimal,
  roundSpotPx,
  roundSz,
  pxRules,
  toCoreWriterUnits,
  fromCoreWriterUnits,
  WAD,
  Q64,
  Q96,
  Q128,
  Q192,
  CORE_WRITER_SCALE,
  MIN_SQRT_PRICE,
  MAX_SQRT_PRICE,
  type RoundingMode,
} from './units';

// fee
export {
  REGIME,
  REGIME_NAMES,
  DEFAULT_PARAMS_HYPE_USDC,
  computeFee,
  clampFee,
  feeParamsFromChain,
  computeSkewPips,
  value0X18,
  value1X18,
  formatFeeBps,
  verifySwapPriced,
  type SwapPricedArgs,
  type Regime,
  type RegimeName,
  type FeeParams,
  type FeeInputs,
  type FeeResult,
} from './fee';

// CoreWriter actions
export {
  encodeCoreAction,
  encodeLimitOrder,
  encodeCancelByCloid,
  encodeCancelByOid,
  encodeSpotSend,
  decodeCoreAction,
  CORE_ACTION,
  CORE_ACTION_SPECS,
  CORE_ACTION_VERSION,
  DEFAULT_CORE_TOKENS,
  TIF,
  SPOT_DEX,
  type CoreActionId,
  type LimitOrderArgs,
  type DecodedCoreAction,
  type DecodedField,
  type CoreTokenInfo,
  type TifName,
  type TifValue,
} from './coreActions';

// HyperCore info API + WebSocket
export * from './hyperCore';

// ABIs
export * from './abis';

// deployments, v4 helpers, explorer links
export { getDeployment, getLocalDevnetDeployment, InvalidDeploymentError, type Deployment, type PoolKey } from './deployments';
export { isLocalDevnet, localDevnetChainId, localDevnetEnv, withLocalDevnet, type LocalDevnetEnv } from './devnet';
export { computePoolId, DYNAMIC_FEE_FLAG, OVERRIDE_FEE_FLAG } from './v4';
export { explorer, EVM_EXPLORER_URL } from './explorer';

// post-quantum curator: hash-based one-time signatures (docs/spec/hashsig.md)
export {
  HASHSIG,
  HashSigError,
  hashSigDigits,
  deriveHashSigSeed,
  hashSigKeygen,
  hashSigProof,
  hashSigSign,
  hashSigComputeRoot,
  hashSigVerify,
  postQuantumExecuteDigest,
  signPostQuantumExecute,
  type HashSigKeys,
  type HashSigPublicKey,
  type HashSigSignature,
  type PostQuantumExecuteArgs,
} from './hashsig';
