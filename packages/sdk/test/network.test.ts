import { createPublicClient, http, keccak256, toHex, zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  ADDRESSES,
  ADDRESSES_TESTNET,
  computePoolId,
  coreAgentAbi,
  coreSystemAddress,
  counterbookHookAbi,
  counterbookVaultAbi,
  coreWriterAbi,
  DYNAMIC_FEE_FLAG,
  explorer,
  getDeployment,
  getNetworkConfig,
  hyperEvm,
  hyperEvmTestnet,
  MANDATE_HYPE_USDC,
  MANDATE_HYPE_USDC_TESTNET,
  poolManagerAbi,
  PRECOMPILES,
  RAW_ACTION_TOPIC,
  readMarketSnapshot,
  stateViewAbi,
  v4QuoterAbi,
  erc20Abi,
} from '../src';

describe('chains', () => {
  it('HyperEVM mainnet and testnet', () => {
    expect(hyperEvm.id).toBe(999);
    expect(hyperEvm.rpcUrls.default.http[0]).toBe('https://rpc.hyperliquid.xyz/evm');
    expect(hyperEvm.blockExplorers?.default.url).toBe('https://hyperevmscan.io');
    expect(hyperEvm.nativeCurrency).toEqual({ name: 'HYPE', symbol: 'HYPE', decimals: 18 });
    expect(hyperEvmTestnet.id).toBe(998);
    expect(hyperEvmTestnet.rpcUrls.default.http[0]).toBe('https://rpc.hyperliquid-testnet.xyz/evm');
  });
});

describe('constants', () => {
  it('precompile addresses are full 20-byte addresses', () => {
    for (const a of Object.values(PRECOMPILES)) expect(a).toMatch(/^0x0{36}08[0-9a-f]{2}$/);
    expect(PRECOMPILES.bbo).toBe('0x000000000000000000000000000000000000080e');
  });
  it('mandate', () => {
    expect(MANDATE_HYPE_USDC.spotAsset).toBe(10_000 + MANDATE_HYPE_USDC.spotIndex);
    expect(MANDATE_HYPE_USDC.base.address).toBe(zeroAddress);
    expect(MANDATE_HYPE_USDC.quote.address).toBe(ADDRESSES.usdc);
    expect(MANDATE_HYPE_USDC_TESTNET.spotAsset).toBe(11035);
    expect(MANDATE_HYPE_USDC_TESTNET.quote.address).toBe(ADDRESSES_TESTNET.usdc);
  });
  it('system addresses', () => {
    expect(coreSystemAddress(150)).toBe(ADDRESSES.hypeSystem);
    expect(coreSystemAddress(0)).toBe('0x2000000000000000000000000000000000000000');
    expect(coreSystemAddress(200)).toBe('0x20000000000000000000000000000000000000c8');
    expect(coreSystemAddress(1105, 1105)).toBe(ADDRESSES_TESTNET.hypeSystem);
  });
});

describe('getNetworkConfig', () => {
  it('999', () => {
    const c = getNetworkConfig(999);
    expect(c.chain.id).toBe(999);
    expect(c.mandate).toBe(MANDATE_HYPE_USDC);
    expect(c.infoApiUrl).toBe('https://api.hyperliquid.xyz/info');
    expect(c.wsUrl).toBe('wss://api.hyperliquid.xyz/ws');
    expect(c.v4?.poolManager).toBe(ADDRESSES.poolManager);
    expect(c.deployment).toBeNull();
  });
  it('998: no Uniswap v4 until our own deployment is recorded', () => {
    const c = getNetworkConfig(998);
    expect(c.chain.id).toBe(998);
    expect(c.addresses).toBe(ADDRESSES_TESTNET);
    expect(c.mandate).toBe(MANDATE_HYPE_USDC_TESTNET);
    expect(c.infoApiUrl).toBe('https://api.hyperliquid-testnet.xyz/info');
    expect(c.wsUrl).toBe('wss://api.hyperliquid-testnet.xyz/ws');
    expect(c.v4).toBeNull();
    expect(c.deployment).toBeNull();
  });
  it('rejects other chains', () => {
    expect(() => getNetworkConfig(1)).toThrow(/Unsupported chainId 1/);
  });
});

describe('deployments', () => {
  it('not deployed yet on 999 or 998', () => {
    expect(getDeployment(999)).toBeNull();
    expect(getDeployment(998)).toBeNull();
    expect(getDeployment(1)).toBeNull();
  });
});

describe('explorer', () => {
  const tx = '0x404a0fa1a034ff94f640096a95cb878744be7063bfbf5ed817580cb483f1916c' as const;
  it('hyperevmscan + HyperCore explorer', () => {
    expect(explorer.txUrl(tx)).toBe(`https://hyperevmscan.io/tx/${tx}`);
    expect(explorer.addressUrl(ADDRESSES.whype)).toBe(`https://hyperevmscan.io/address/${ADDRESSES.whype}`);
    expect(explorer.txUrl(tx, 998)).toBeNull();
    expect(explorer.coreAddressUrl(ADDRESSES.whype)).toBe(`https://app.hyperliquid.xyz/explorer/address/${ADDRESSES.whype}`);
    expect(explorer.coreAddressUrl(ADDRESSES.whype, 998)).toBe(`https://app.hyperliquid-testnet.xyz/explorer/address/${ADDRESSES.whype}`);
    expect(explorer.coreTxUrl('0xabc')).toBe('https://app.hyperliquid.xyz/explorer/tx/0xabc');
  });
});

describe('abis', () => {
  it('generated from forge output', () => {
    const names = (abi: readonly { type: string; name?: string }[]) => abi.map((x) => x.name);
    expect(names(counterbookHookAbi)).toEqual(expect.arrayContaining(['quoteFee', 'liveOrder', 'SwapPriced', 'MakerOrderPlaced']));
    expect(names(counterbookVaultAbi)).toEqual(expect.arrayContaining(['nav', 'deposit', 'redeem', 'Deposited']));
    expect(names(coreAgentAbi)).toEqual(expect.arrayContaining(['coreAccountActive', 'CoreActionSent']));
  });
  it('hand-written', () => {
    expect(RAW_ACTION_TOPIC).toBe(keccak256(toHex('RawAction(address,bytes)')));
    expect(coreWriterAbi.find((x) => x.type === 'event')?.name).toBe('RawAction');
    expect(poolManagerAbi[0].inputs.map((i) => i.type)).toEqual(['bytes32', 'address', 'int128', 'int128', 'uint160', 'uint128', 'int24', 'uint24']);
    expect(stateViewAbi.map((x) => x.name)).toEqual(['getSlot0', 'getLiquidity']);
    expect(v4QuoterAbi[0].name).toBe('quoteExactInputSingle');
    expect(erc20Abi.map((x) => x.name)).toEqual(['approve', 'allowance', 'balanceOf', 'decimals']);
  });
});

describe('v4 helpers', () => {
  it('computePoolId = keccak256(abi.encode(PoolKey))', () => {
    const id = computePoolId({ currency0: zeroAddress, currency1: ADDRESSES.usdc, fee: DYNAMIC_FEE_FLAG, tickSpacing: 60, hooks: zeroAddress });
    // cast keccak $(cast abi-encode "f(address,address,uint24,int24,address)" 0x0 USDC 8388608 60 0x0)
    expect(id).toBe('0x874829d9245edc3a8638efc7eb173359033d4599b2cb429afceb62c0aa189caf');
  });
});

describe('types', () => {
  it('a viem PublicClient satisfies PrecompileClient (compile-time check)', () => {
    const client = createPublicClient({ chain: hyperEvm, transport: http(undefined, { batch: true }) });
    const fn = () => readMarketSnapshot(client, MANDATE_HYPE_USDC);
    expect(typeof fn).toBe('function');
  });
});

describe('address hygiene', () => {
  it('every address constant is EIP-55 checksummed (viem strict)', async () => {
    const { getAddress } = await import('viem');
    const all = [
      ...(Object.values(ADDRESSES).filter((v) => typeof v === 'string') as string[]),
      ...(Object.values(ADDRESSES_TESTNET).filter((v) => typeof v === 'string') as string[]),
    ];
    for (const a of all) expect(getAddress(a)).toBe(a);
  });
});
