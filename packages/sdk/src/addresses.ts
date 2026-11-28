import type { Address } from 'viem';

/**
 * HyperCore read precompiles (same addresses on 999 and 998). Inputs are raw `abi.encode(...)`
 * with no 4-byte selector. Source: Hyperliquid docs ("Interacting with HyperCore") and
 * hyper-evm-lib `HLConstants.sol`.
 */
export const PRECOMPILES = {
  position: '0x0000000000000000000000000000000000000800',
  spotBalance: '0x0000000000000000000000000000000000000801',
  markPx: '0x0000000000000000000000000000000000000806',
  oraclePx: '0x0000000000000000000000000000000000000807',
  spotPx: '0x0000000000000000000000000000000000000808',
  l1BlockNumber: '0x0000000000000000000000000000000000000809',
  bbo: '0x000000000000000000000000000000000000080e',
  coreUserExists: '0x0000000000000000000000000000000000000810',
} as const satisfies Record<string, Address>;

export type PrecompileName = keyof typeof PRECOMPILES;

/**
 * HyperEVM mainnet (999) addresses.
 * - Uniswap v4 (poolManager, positionManager, quoter, stateView, universalRouter, permit2): the
 *   "HyperEVM: 999" table on https://docs.uniswap.org/contracts/v4/deployments (checked 2026-11-28;
 *   bytecode present at every address).
 * - coreWriter, usdc, whype, coreDepositWallet, hypeSystem: verified live on 2026-11-28
 *   (USDC `symbol()` = USDC, WHYPE `symbol()` = WHYPE, RawAction logs emitted by 0x3333...3333).
 */
export const ADDRESSES = {
  poolManager: '0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F',
  positionManager: '0x0d7Ab5B3db668128Aff6F70C4eBC71D7d4DA9bf9',
  quoter: '0x108Bfe38532C98f8Cd8D7Ab49c9dDAa3675a1c5e',
  stateView: '0x1656326235cb9E34Cb58CaDe53AE30789AB32A1A',
  universalRouter: '0x9aFe3C497e19501DB228F28CdBdD29bC98F65DBa',
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
  coreWriter: '0x3333333333333333333333333333333333333333',
  usdc: '0xb88339CB7199b77E23DB6E890353E22632Ba630f',
  whype: '0x5555555555555555555555555555555555555555',
  // EIP-55 checksummed (the lowercase-c spelling 0x6B9E...c2c60935ee2DE2... fails viem's checksum check).
  coreDepositWallet: '0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24',
  hypeSystem: '0x2222222222222222222222222222222222222222',
  precompiles: PRECOMPILES,
} as const;

/**
 * HyperEVM testnet (998) addresses. Uniswap has no v4 deployment on 998; Counterbook's own
 * PoolManager / StateView for testnet live in `src/deployments/998.json` (see `getDeployment`).
 * Values verified live on 2026-11-28 (USDC `symbol()` = USDC, decimals 6; WHYPE at 0x5555...5555;
 * CoreDepositWallet matches testnet `spotMeta` token 0 `evmContract`; also hyper-evm-lib HLConstants).
 */
export const ADDRESSES_TESTNET = {
  coreWriter: '0x3333333333333333333333333333333333333333',
  usdc: '0x2B3370eE501B4a559b57D449569354196457D8Ab',
  whype: '0x5555555555555555555555555555555555555555',
  coreDepositWallet: '0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206',
  hypeSystem: '0x2222222222222222222222222222222222222222',
  precompiles: PRECOMPILES,
} as const;

/** HyperCore system address that receives spot sends of `tokenIndex` to bridge to EVM (non-HYPE tokens). */
export function coreSystemAddress(tokenIndex: number | bigint, hypeTokenIndex: number | bigint = 150): Address {
  const idx = BigInt(tokenIndex);
  if (idx === BigInt(hypeTokenIndex)) return ADDRESSES.hypeSystem;
  const value = (0x20n << 152n) + idx; // 0x2000...0000 + index
  return `0x${value.toString(16).padStart(40, '0')}` as Address;
}
