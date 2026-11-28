import { isAddress, isHex, type Address, type Hex } from 'viem';
import deployment998 from './998.json';
import deployment999 from './999.json';

/** Uniswap v4 PoolKey as stored in the deployment file and returned by `vault.poolKey()`. */
export interface PoolKey {
  currency0: Address;
  currency1: Address;
  /** 0x800000 (DYNAMIC_FEE_FLAG) for the Counterbook pool. */
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

/**
 * A real Counterbook deployment, written by the deploy script after the transactions land.
 * Every value must come from an on-chain transaction; nothing here is ever filled in by hand.
 */
export interface Deployment {
  chainId: number;
  hook: Address;
  vault: Address;
  coreAgent: Address;
  poolId: Hex;
  poolKey: PoolKey;
  deployBlock: number;
  /** Named transaction hashes, e.g. { deployHook, deployVault, initializePool, activateCore, firstOrder }. */
  txs: Record<string, Hex>;
  /**
   * Uniswap v4 contracts used by this deployment. Required on 998 (no Uniswap v4 there, so we
   * deploy our own PoolManager/StateView); optional on 999 (Uniswap's listed addresses are used).
   */
  uniswap?: {
    poolManager: Address;
    stateView: Address;
    quoter?: Address;
    positionManager?: Address;
    universalRouter?: Address;
    permit2?: Address;
  };
}

const RAW: Record<number, unknown> = {
  999: deployment999,
  998: deployment998,
};

export class InvalidDeploymentError extends Error {
  constructor(chainId: number, reason: string) {
    super(`deployments/${chainId}.json is invalid: ${reason}`);
    this.name = 'InvalidDeploymentError';
  }
}

function assertDeployment(chainId: number, value: unknown): asserts value is Deployment {
  if (typeof value !== 'object' || value === null) throw new InvalidDeploymentError(chainId, 'not an object');
  const d = value as Record<string, unknown>;
  for (const k of ['hook', 'vault', 'coreAgent'] as const) {
    if (typeof d[k] !== 'string' || !isAddress(d[k] as string, { strict: false })) {
      throw new InvalidDeploymentError(chainId, `${k} is not an address`);
    }
  }
  if (typeof d.poolId !== 'string' || !isHex(d.poolId) || (d.poolId as string).length !== 66) {
    throw new InvalidDeploymentError(chainId, 'poolId is not a bytes32 hex string');
  }
  if (typeof d.poolKey !== 'object' || d.poolKey === null) throw new InvalidDeploymentError(chainId, 'poolKey missing');
  if (typeof d.deployBlock !== 'number') throw new InvalidDeploymentError(chainId, 'deployBlock is not a number');
  if (typeof d.txs !== 'object' || d.txs === null) throw new InvalidDeploymentError(chainId, 'txs missing');
  if (chainId === 998 && (typeof d.uniswap !== 'object' || d.uniswap === null)) {
    throw new InvalidDeploymentError(chainId, 'uniswap { poolManager, stateView } is required on 998');
  }
}

/**
 * Counterbook deployment for `chainId`, read from `src/deployments/<chainId>.json`.
 * Returns `null` when the file holds `null` (not deployed yet) or the chain is unknown; the app
 * must then show an explicit "not deployed" state. Throws `InvalidDeploymentError` if the file is
 * present but malformed.
 */
export function getDeployment(chainId: number): Deployment | null {
  const raw = RAW[chainId];
  if (raw === undefined || raw === null) return null;
  assertDeployment(chainId, raw);
  return { ...raw, chainId };
}
