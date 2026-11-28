import { encodeAbiParameters, keccak256, type Hex } from 'viem';
import type { PoolKey } from './deployments';

/** LPFeeLibrary.DYNAMIC_FEE_FLAG: `PoolKey.fee` of a dynamic-fee pool. */
export const DYNAMIC_FEE_FLAG = 0x800000;
/** LPFeeLibrary.OVERRIDE_FEE_FLAG: set on every beforeSwap fee return by the hook. */
export const OVERRIDE_FEE_FLAG = 0x400000;

/** v4 PoolId = keccak256(abi.encode(PoolKey)), as PoolIdLibrary.toId computes it. */
export function computePoolId(key: PoolKey): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { name: 'currency0', type: 'address' },
        { name: 'currency1', type: 'address' },
        { name: 'fee', type: 'uint24' },
        { name: 'tickSpacing', type: 'int24' },
        { name: 'hooks', type: 'address' },
      ],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    ),
  );
}
