/**
 * Minimal hand-written ABIs for external contracts. Signatures checked against the sources in
 * contracts/lib (v4-core IPoolManager, v4-periphery IStateView / IV4Quoter, hyper-evm-lib
 * ICoreWriter + CoreWriterSim) and, for RawAction, against live logs from 0x3333...3333 on 999
 * (topic0 0x8c7f585fb295f7eb1e6aeb8fba61b23a4fe60beda405f0045073b185c74412e3 =
 * keccak256("RawAction(address,bytes)")).
 */

const poolKeyComponents = [
  { name: 'currency0', type: 'address', internalType: 'Currency' },
  { name: 'currency1', type: 'address', internalType: 'Currency' },
  { name: 'fee', type: 'uint24', internalType: 'uint24' },
  { name: 'tickSpacing', type: 'int24', internalType: 'int24' },
  { name: 'hooks', type: 'address', internalType: 'contract IHooks' },
] as const;

/** v4-periphery StateView: getSlot0, getLiquidity. */
export const stateViewAbi = [
  {
    type: 'function',
    name: 'getSlot0',
    stateMutability: 'view',
    inputs: [{ name: 'poolId', type: 'bytes32', internalType: 'PoolId' }],
    outputs: [
      { name: 'sqrtPriceX96', type: 'uint160', internalType: 'uint160' },
      { name: 'tick', type: 'int24', internalType: 'int24' },
      { name: 'protocolFee', type: 'uint24', internalType: 'uint24' },
      { name: 'lpFee', type: 'uint24', internalType: 'uint24' },
    ],
  },
  {
    type: 'function',
    name: 'getLiquidity',
    stateMutability: 'view',
    inputs: [{ name: 'poolId', type: 'bytes32', internalType: 'PoolId' }],
    outputs: [{ name: 'liquidity', type: 'uint128', internalType: 'uint128' }],
  },
] as const;

/**
 * v4-periphery V4Quoter.quoteExactInputSingle. Not a view function (it reverts internally to
 * return the quote); call it with `publicClient.simulateContract` or `readContract`.
 */
export const v4QuoterAbi = [
  {
    type: 'function',
    name: 'quoteExactInputSingle',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'params',
        type: 'tuple',
        internalType: 'struct IV4Quoter.QuoteExactSingleParams',
        components: [
          { name: 'poolKey', type: 'tuple', internalType: 'struct PoolKey', components: poolKeyComponents },
          { name: 'zeroForOne', type: 'bool', internalType: 'bool' },
          { name: 'exactAmount', type: 'uint128', internalType: 'uint128' },
          { name: 'hookData', type: 'bytes', internalType: 'bytes' },
        ],
      },
    ],
    outputs: [
      { name: 'amountOut', type: 'uint256', internalType: 'uint256' },
      { name: 'gasEstimate', type: 'uint256', internalType: 'uint256' },
    ],
  },
] as const;

/** ERC-20 subset: approve, allowance, balanceOf, decimals. */
export const erc20Abi = [
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint8' }],
  },
] as const;

/** v4-core PoolManager Swap event (`fee` is the LP fee actually charged, in pips). */
export const poolManagerAbi = [
  {
    type: 'event',
    name: 'Swap',
    anonymous: false,
    inputs: [
      { name: 'id', type: 'bytes32', indexed: true, internalType: 'PoolId' },
      { name: 'sender', type: 'address', indexed: true, internalType: 'address' },
      { name: 'amount0', type: 'int128', indexed: false, internalType: 'int128' },
      { name: 'amount1', type: 'int128', indexed: false, internalType: 'int128' },
      { name: 'sqrtPriceX96', type: 'uint160', indexed: false, internalType: 'uint160' },
      { name: 'liquidity', type: 'uint128', indexed: false, internalType: 'uint128' },
      { name: 'tick', type: 'int24', indexed: false, internalType: 'int24' },
      { name: 'fee', type: 'uint24', indexed: false, internalType: 'uint24' },
    ],
  },
] as const;

/** CoreWriter system contract (0x3333...3333): sendRawAction and the RawAction event. */
export const coreWriterAbi = [
  {
    type: 'function',
    name: 'sendRawAction',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'data', type: 'bytes' }],
    outputs: [],
  },
  {
    type: 'event',
    name: 'RawAction',
    anonymous: false,
    inputs: [
      { name: 'user', type: 'address', indexed: true },
      { name: 'data', type: 'bytes', indexed: false },
    ],
  },
] as const;

/** keccak256("RawAction(address,bytes)"), verified against live CoreWriter logs on 999. */
export const RAW_ACTION_TOPIC = '0x8c7f585fb295f7eb1e6aeb8fba61b23a4fe60beda405f0045073b185c74412e3' as const;
