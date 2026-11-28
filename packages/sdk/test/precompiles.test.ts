import { CallExecutionError, HttpRequestError, RpcRequestError, encodeAbiParameters, type Address, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  computeFee,
  DEFAULT_PARAMS_HYPE_USDC,
  encodePrecompileArgs,
  MANDATE_HYPE_USDC,
  PRECOMPILES,
  PrecompileError,
  readBbo,
  readCoreUserExists,
  readMarketSnapshot,
  readOraclePx,
  readSpotBalance,
  readSpotPx,
  refSqrtPriceX96,
  tryReadPrecompile,
  type PrecompileClient,
} from '../src';

const word = (n: bigint | number) => encodeAbiParameters([{ type: 'uint256' }], [BigInt(n)]);
const words = (...n: (bigint | number)[]) => `0x${n.map((x) => word(x).slice(2)).join('')}` as Hex;

/** Fake client: maps `${to}:${data}` to a return value or an error. */
function mockClient(table: Record<string, Hex | Error>, blockNumber = 52_487_219n): PrecompileClient & { calls: { to: Address; data: Hex }[] } {
  const calls: { to: Address; data: Hex }[] = [];
  return {
    calls,
    async call({ to, data }) {
      calls.push({ to, data });
      const r = table[`${to.toLowerCase()}:${data}`];
      if (r === undefined) throw new Error(`unexpected call ${to} ${data}`);
      if (r instanceof Error) throw r;
      return { data: r };
    },
    async getBlockNumber() {
      return blockNumber;
    },
  };
}

const BBO_IN = encodePrecompileArgs('bbo', [10107]);
const ORACLE_IN = encodePrecompileArgs('oraclePx', [159]);
const SPOT_IN = encodePrecompileArgs('spotPx', [107]);
const key = (name: keyof typeof PRECOMPILES, input: Hex) => `${PRECOMPILES[name].toLowerCase()}:${input}`;

describe('encodePrecompileArgs: raw abi.encode, no selector', () => {
  it('bbo(10107) is one 32-byte word', () => {
    expect(BBO_IN).toBe('0x000000000000000000000000000000000000000000000000000000000000277b');
  });
  it('spotBalance(user, token) is two words; l1BlockNumber is empty', () => {
    const u = '0x00000000000000000000000000000000000000aa' as const;
    expect(encodePrecompileArgs('spotBalance', [u, 150])).toBe(`${word(0xaa)}${word(150).slice(2)}`);
    expect(encodePrecompileArgs('l1BlockNumber', [])).toBe('0x');
  });
});

describe('typed reads', () => {
  const user = '0x00000000000000000000000000000000000000aa' as const;
  const client = mockClient({
    [key('bbo', BBO_IN)]: words(62_844_000, 62_845_000),
    [key('oraclePx', ORACLE_IN)]: word(628_535),
    [key('spotPx', SPOT_IN)]: word(62_844_500),
    [key('spotBalance', encodePrecompileArgs('spotBalance', [user, 150]))]: words(500_000_000, 100_000_000, 0),
    [key('coreUserExists', encodePrecompileArgs('coreUserExists', [user]))]: word(1),
  });
  it('decode values', async () => {
    expect(await readBbo(client, 10107)).toEqual({ bid: 62_844_000n, ask: 62_845_000n });
    expect(await readOraclePx(client, 159)).toBe(628_535n);
    expect(await readSpotPx(client, 107)).toBe(62_844_500n);
    expect(await readSpotBalance(client, user, 150)).toEqual({ total: 500_000_000n, hold: 100_000_000n, entryNtl: 0n });
    expect(await readCoreUserExists(client, user)).toBe(true);
    expect(client.calls.every((c) => !c.data.startsWith('0x') || c.data.length % 64 === 2)).toBe(true);
  });
});

describe('errors are typed', () => {
  it('precompile execution error -> call-failed (thrown by read*, returned by tryRead*)', async () => {
    const execErr = new CallExecutionError(new RpcRequestError({ body: {}, url: 'x', error: { code: -32003, message: 'EVM error: PrecompileError' } }), {});
    const client = mockClient({ [key('bbo', BBO_IN)]: execErr });
    const r = await tryReadPrecompile(client, 'bbo', [10107]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toBeInstanceOf(PrecompileError);
    expect(r.error.kind).toBe('call-failed');
    expect(r.call.input).toBe(BBO_IN);
    expect(r.call.output).toBeNull();
    await expect(readBbo(client, 10107)).rejects.toMatchObject({ name: 'PrecompileError', kind: 'call-failed', precompile: PRECOMPILES.bbo });
  });
  it('HTTP failure -> transport', async () => {
    const client = mockClient({ [key('oraclePx', ORACLE_IN)]: new HttpRequestError({ url: 'https://rpc', status: 503 }) });
    const r = await tryReadPrecompile(client, 'oraclePx', [159]);
    expect(!r.ok && r.error.kind).toBe('transport');
  });
  it('wrong return length / empty output', async () => {
    const client = mockClient({ [key('bbo', BBO_IN)]: word(1), [key('oraclePx', ORACLE_IN)]: '0x' });
    const a = await tryReadPrecompile(client, 'bbo', [10107]);
    expect(!a.ok && a.error.kind).toBe('bad-length');
    expect(!a.ok && a.call.output).toBe(word(1));
    const b = await tryReadPrecompile(client, 'oraclePx', [159]);
    expect(!b.ok && b.error.kind).toBe('empty-output');
  });
});

describe('readMarketSnapshot', () => {
  it('batches the three reads, decodes, and feeds computeFee', async () => {
    const client = mockClient({
      [key('bbo', BBO_IN)]: words(62_844_000, 62_845_000),
      [key('oraclePx', ORACLE_IN)]: word(628_535),
      [key('spotPx', SPOT_IN)]: word(62_844_500),
    });
    const s = await readMarketSnapshot(client, MANDATE_HYPE_USDC);
    expect(s.ok).toBe(true);
    expect(s.readFailed).toBe(false);
    expect(s.blockNumber).toBe(52_487_219n);
    expect(s.raw).toEqual({ bid: 62_844_000n, ask: 62_845_000n, oraclePx: 628_535n, spotPx: 62_844_500n });
    expect(s.decoded).toMatchObject({
      bid: '62.844000',
      ask: '62.845000',
      mid: '62.844500',
      oracle: '62.8535',
      spotPx: '62.844500',
      midX18: 62_844_500_000_000_000_000n,
      spreadPips: 15n,
      basisPips: 143n,
    });
    expect(s.calls.map((c) => [c.name, c.precompile, c.input])).toEqual([
      ['bbo', PRECOMPILES.bbo, BBO_IN],
      ['oraclePx', PRECOMPILES.oraclePx, ORACLE_IN],
      ['spotPx', PRECOMPILES.spotPx, SPOT_IN],
    ]);
    expect(s.calls[0]?.output).toBe(words(62_844_000, 62_845_000));
    const fee = computeFee(DEFAULT_PARAMS_HYPE_USDC, {
      bid: s.raw.bid ?? 0n,
      ask: s.raw.ask ?? 0n,
      oraclePx: s.raw.oraclePx ?? 0n,
      sqrtPriceX96: refSqrtPriceX96(62_844_500n, 2, 18, 6),
      zeroForOne: true,
      skewPips: 0n,
      readFailed: s.readFailed,
    });
    expect(fee.fee).toBe(503);
  });

  it('never throws; reports failures and HyperCoreReader value rules', async () => {
    const client = mockClient({
      [key('bbo', BBO_IN)]: words(62_845_001, 62_845_000), // crossed
      [key('oraclePx', ORACLE_IN)]: new Error('boom'),
      [key('spotPx', SPOT_IN)]: word(0),
    });
    const s = await readMarketSnapshot(client, MANDATE_HYPE_USDC);
    expect(s.ok).toBe(false);
    expect(s.feeReadsOk).toBe(false);
    expect(s.failures.map((f) => [f.name, f.kind])).toEqual([
      ['oraclePx', 'call-failed'],
      ['bbo', 'invalid-value'],
      ['spotPx', 'invalid-value'],
    ]);
    expect(s.raw.oraclePx).toBeNull();
    expect(s.decoded.oracle).toBeNull();
    expect(s.decoded.basisPips).toBeNull();
  });

  it('spotPx failure alone does not fail the fee reads', async () => {
    const client = mockClient({
      [key('bbo', BBO_IN)]: words(62_844_000, 62_845_000),
      [key('oraclePx', ORACLE_IN)]: word(628_535),
      [key('spotPx', SPOT_IN)]: new Error('x'),
    });
    const s = await readMarketSnapshot(client, MANDATE_HYPE_USDC);
    expect(s.ok).toBe(false);
    expect(s.feeReadsOk).toBe(true);
    expect(s.readFailed).toBe(false);
  });
});
