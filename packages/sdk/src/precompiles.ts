/**
 * HyperCore read precompiles over viem `eth_call`.
 *
 * Precompiles take the raw `abi.encode(args)` as calldata with NO 4-byte selector. Invalid input
 * (unknown asset, malformed calldata) makes the precompile error and burn all gas forwarded to it;
 * over JSON-RPC that surfaces as an execution error ("EVM error: PrecompileError" on
 * rpc.hyperliquid.xyz). Every failure is surfaced as a typed `PrecompileError` (thrown by the
 * `read*` helpers, returned in `{ ok: false }` results by `tryReadPrecompile` / `readMarketSnapshot`).
 *
 * Observed 2026-11-28 on rpc.hyperliquid.xyz: `eth_call` to a precompile at a past block number
 * returns the CURRENT HyperCore value, not the historical one. Treat every read as "latest".
 */
import {
  BaseError,
  HttpRequestError,
  TimeoutError,
  decodeAbiParameters,
  encodeAbiParameters,
  size,
  type AbiParameter,
  type Address,
  type Hex,
} from 'viem';
import { PRECOMPILES, type PrecompileName } from './addresses';
import type { Mandate } from './mandate';
import { formatUnitsFixed, formatX18, perpPxToX18, spotPxToX18 } from './units';

/**
 * Minimal client surface used here. A viem `PublicClient` satisfies it.
 * (Declared with method syntax so clients with narrower chain generics are assignable.)
 */
export interface PrecompileClient {
  call(args: { to: Address; data: Hex }): Promise<{ data?: Hex | undefined }>;
  getBlockNumber?(): Promise<bigint>;
}

/** Input/output ABI of each precompile (hyper-evm-lib PrecompileLib / docs L1Read.sol). */
export const PRECOMPILE_SPECS = {
  position: {
    inputs: [{ name: 'user', type: 'address' }, { name: 'perp', type: 'uint16' }],
    outputs: [
      { name: 'szi', type: 'int64' },
      { name: 'entryNtl', type: 'uint64' },
      { name: 'isolatedRawUsd', type: 'int64' },
      { name: 'leverage', type: 'uint32' },
      { name: 'isIsolated', type: 'bool' },
    ],
  },
  spotBalance: {
    inputs: [{ name: 'user', type: 'address' }, { name: 'token', type: 'uint64' }],
    outputs: [
      { name: 'total', type: 'uint64' },
      { name: 'hold', type: 'uint64' },
      { name: 'entryNtl', type: 'uint64' },
    ],
  },
  markPx: { inputs: [{ name: 'perpIndex', type: 'uint32' }], outputs: [{ name: 'px', type: 'uint64' }] },
  oraclePx: { inputs: [{ name: 'perpIndex', type: 'uint32' }], outputs: [{ name: 'px', type: 'uint64' }] },
  spotPx: { inputs: [{ name: 'spotIndex', type: 'uint32' }], outputs: [{ name: 'px', type: 'uint64' }] },
  l1BlockNumber: { inputs: [], outputs: [{ name: 'blockNumber', type: 'uint64' }] },
  bbo: {
    inputs: [{ name: 'asset', type: 'uint32' }],
    outputs: [
      { name: 'bid', type: 'uint64' },
      { name: 'ask', type: 'uint64' },
    ],
  },
  coreUserExists: { inputs: [{ name: 'user', type: 'address' }], outputs: [{ name: 'exists', type: 'bool' }] },
} as const satisfies Record<PrecompileName, { inputs: readonly AbiParameter[]; outputs: readonly AbiParameter[] }>;

type IntArg = number | bigint;
export interface PrecompileArgs {
  position: readonly [user: Address, perp: number];
  spotBalance: readonly [user: Address, token: IntArg];
  markPx: readonly [perpIndex: number];
  oraclePx: readonly [perpIndex: number];
  spotPx: readonly [spotIndex: number];
  l1BlockNumber: readonly [];
  bbo: readonly [asset: number];
  coreUserExists: readonly [user: Address];
}

export interface PrecompileValues {
  position: { szi: bigint; entryNtl: bigint; isolatedRawUsd: bigint; leverage: number; isIsolated: boolean };
  spotBalance: { total: bigint; hold: bigint; entryNtl: bigint };
  markPx: bigint;
  oraclePx: bigint;
  spotPx: bigint;
  l1BlockNumber: bigint;
  bbo: { bid: bigint; ask: bigint };
  coreUserExists: boolean;
}

/** Expected return length in bytes (static ABI types only, so this is exact). */
const OUTPUT_BYTES: Record<PrecompileName, number> = {
  position: 160,
  spotBalance: 96,
  markPx: 32,
  oraclePx: 32,
  spotPx: 32,
  l1BlockNumber: 32,
  bbo: 64,
  coreUserExists: 32,
};

/** Raw precompile calldata: `abi.encode(args)` with no selector. */
export function encodePrecompileArgs<N extends PrecompileName>(name: N, args: PrecompileArgs[N]): Hex {
  const spec = PRECOMPILE_SPECS[name];
  // Safe: PrecompileArgs[N] is positionally aligned with PRECOMPILE_SPECS[N].inputs.
  return encodeAbiParameters(spec.inputs as readonly AbiParameter[], args as readonly unknown[]);
}

/** Decode raw precompile return data. Throws `PrecompileError` ('bad-length' | 'decode-failed'). */
export function decodePrecompileResult<N extends PrecompileName>(name: N, data: Hex): PrecompileValues[N] {
  const expected = OUTPUT_BYTES[name];
  const got = size(data);
  if (got !== expected) {
    throw new PrecompileError({
      kind: got === 0 ? 'empty-output' : 'bad-length',
      name,
      input: '0x',
      output: data,
      message: `${name}: expected ${expected} bytes, got ${got}`,
    });
  }
  let decoded: readonly unknown[];
  try {
    decoded = decodeAbiParameters(PRECOMPILE_SPECS[name].outputs as readonly AbiParameter[], data);
  } catch (cause) {
    throw new PrecompileError({ kind: 'decode-failed', name, input: '0x', output: data, message: `${name}: decode failed`, cause });
  }
  const outputs = PRECOMPILE_SPECS[name].outputs as readonly AbiParameter[];
  if (outputs.length === 1) return decoded[0] as PrecompileValues[N];
  const obj: Record<string, unknown> = {};
  outputs.forEach((o, i) => {
    obj[o.name as string] = decoded[i];
  });
  return obj as PrecompileValues[N];
}

export type PrecompileErrorKind =
  /** The node returned an execution error (precompile rejected the input, out of gas, ...). */
  | 'call-failed'
  /** Network / HTTP / timeout: the precompile was never evaluated. */
  | 'transport'
  /** Call succeeded with no return data. */
  | 'empty-output'
  /** Return data length differs from the ABI. */
  | 'bad-length'
  | 'decode-failed'
  /** Arguments could not be ABI-encoded (e.g. an address with a bad EIP-55 checksum). Nothing was sent. */
  | 'invalid-args'
  /**
   * Decoded value the contracts' HyperCoreReader rejects: a zero price (bbo, oraclePx, spotPx)
   * or a crossed book (bid > ask).
   */
  | 'invalid-value';

export class PrecompileError extends Error {
  readonly kind: PrecompileErrorKind;
  readonly precompileName: PrecompileName;
  readonly precompile: Address;
  readonly input: Hex;
  readonly output: Hex | null;
  override readonly cause?: unknown;

  constructor(args: {
    kind: PrecompileErrorKind;
    name: PrecompileName;
    input: Hex;
    output: Hex | null;
    message: string;
    cause?: unknown;
  }) {
    super(args.message);
    this.name = 'PrecompileError';
    this.kind = args.kind;
    this.precompileName = args.name;
    this.precompile = PRECOMPILES[args.name];
    this.input = args.input;
    this.output = args.output;
    this.cause = args.cause;
  }
}

/** One precompile round trip, for the app's byte-level inspector. */
export interface PrecompileCall {
  name: PrecompileName;
  precompile: Address;
  /** Calldata sent (raw abi.encode, no selector). */
  input: Hex;
  /** Return data, or null if the call failed. */
  output: Hex | null;
  error: { kind: PrecompileErrorKind; message: string } | null;
  durationMs: number;
}

export type PrecompileResult<T> =
  | { ok: true; value: T; call: PrecompileCall }
  | { ok: false; error: PrecompileError; call: PrecompileCall };

function classifyCallError(err: unknown): PrecompileErrorKind {
  if (err instanceof BaseError) {
    const transport = err.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError);
    if (transport) return 'transport';
  }
  return 'call-failed';
}

function errorMessage(err: unknown): string {
  if (err instanceof BaseError) return err.shortMessage || err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Call a precompile and decode it. Never throws; failures come back as `{ ok: false, error }`. */
export async function tryReadPrecompile<N extends PrecompileName>(
  client: PrecompileClient,
  name: N,
  args: PrecompileArgs[N],
): Promise<PrecompileResult<PrecompileValues[N]>> {
  const precompile = PRECOMPILES[name];
  let input: Hex;
  try {
    input = encodePrecompileArgs(name, args);
  } catch (cause) {
    const error = new PrecompileError({ kind: 'invalid-args', name, input: '0x', output: null, message: `${name}: cannot encode args: ${errorMessage(cause)}`, cause });
    return { ok: false, error, call: { name, precompile, input: '0x', output: null, error: { kind: error.kind, message: error.message }, durationMs: 0 } };
  }
  const started = now();
  let output: Hex | null = null;
  try {
    const res = await client.call({ to: precompile, data: input });
    output = res.data ?? '0x';
    const value = decodePrecompileResult(name, output);
    return { ok: true, value, call: { name, precompile, input, output, error: null, durationMs: now() - started } };
  } catch (cause) {
    const error =
      cause instanceof PrecompileError
        ? new PrecompileError({ kind: cause.kind, name, input, output, message: cause.message, cause: cause.cause })
        : new PrecompileError({ kind: classifyCallError(cause), name, input, output: null, message: `${name}: ${errorMessage(cause)}`, cause });
    return {
      ok: false,
      error,
      call: { name, precompile, input, output: error.output, error: { kind: error.kind, message: error.message }, durationMs: now() - started },
    };
  }
}

async function readOrThrow<N extends PrecompileName>(client: PrecompileClient, name: N, args: PrecompileArgs[N]): Promise<PrecompileValues[N]> {
  const r = await tryReadPrecompile(client, name, args);
  if (!r.ok) throw r.error;
  return r.value;
}

/** Best bid/offer (0x80e) for a spot asset id (10000 + spotIndex) or perp index, in spot price units. Throws `PrecompileError`. */
export function readBbo(client: PrecompileClient, spotAsset: number): Promise<{ bid: bigint; ask: bigint }> {
  return readOrThrow(client, 'bbo', [spotAsset]);
}

/** Perp oracle price (0x807), scaled by 10^(6 - szDecimals). Throws `PrecompileError`. */
export function readOraclePx(client: PrecompileClient, perpIndex: number): Promise<bigint> {
  return readOrThrow(client, 'oraclePx', [perpIndex]);
}

/** Perp mark price (0x806), scaled by 10^(6 - szDecimals). Throws `PrecompileError`. */
export function readMarkPx(client: PrecompileClient, perpIndex: number): Promise<bigint> {
  return readOrThrow(client, 'markPx', [perpIndex]);
}

/** Spot price (0x808) for a spot pair index, scaled by 10^(8 - base szDecimals). Throws `PrecompileError`. */
export function readSpotPx(client: PrecompileClient, spotIndex: number): Promise<bigint> {
  return readOrThrow(client, 'spotPx', [spotIndex]);
}

/** HyperCore spot balance (0x801) in Core wei: `total` includes `hold` (resting orders). Throws `PrecompileError`. */
export function readSpotBalance(
  client: PrecompileClient,
  user: Address,
  token: number | bigint,
): Promise<{ total: bigint; hold: bigint; entryNtl: bigint }> {
  return readOrThrow(client, 'spotBalance', [user, token]);
}

/** Whether `user` exists on HyperCore (0x810). Unactivated accounts cannot send CoreWriter actions. Throws `PrecompileError`. */
export function readCoreUserExists(client: PrecompileClient, user: Address): Promise<boolean> {
  return readOrThrow(client, 'coreUserExists', [user]);
}

/** HyperCore (L1) block number (0x809). Throws `PrecompileError`. */
export function readL1BlockNumber(client: PrecompileClient): Promise<bigint> {
  return readOrThrow(client, 'l1BlockNumber', []);
}

export interface MarketSnapshot {
  /** True when all three reads succeeded and pass HyperCoreReader's validity rules. */
  ok: boolean;
  /** BBO and oracle both valid: the hook's `readsOk`. */
  feeReadsOk: boolean;
  /** `!feeReadsOk`; pass it to `computeFee` as `readFailed`. */
  readFailed: boolean;
  /** Every failure, including HyperCoreReader's value rules (zero price, crossed book). Empty when `ok`. */
  failures: Array<{ name: PrecompileName; kind: PrecompileErrorKind; message: string }>;
  /** EVM block number fetched alongside the reads (null if the client has no getBlockNumber or it failed). */
  blockNumber: bigint | null;
  /** Wall-clock ms when the snapshot completed. */
  timestamp: number;
  mandate: { spotIndex: number; spotAsset: number; perpIndex: number; coin: string; szDecimals: number };
  bbo: PrecompileResult<{ bid: bigint; ask: bigint }>;
  oracle: PrecompileResult<bigint>;
  spot: PrecompileResult<bigint>;
  /** Raw integers as returned (null when that read failed). */
  raw: { bid: bigint | null; ask: bigint | null; oraclePx: bigint | null; spotPx: bigint | null };
  /** Decoded values: X18 bigints plus exact human strings. */
  decoded: {
    bidX18: bigint | null;
    askX18: bigint | null;
    /** floor((bid + ask) / 2) as X18: the hook's reference price. */
    midX18: bigint | null;
    oracleX18: bigint | null;
    spotPxX18: bigint | null;
    bid: string | null;
    ask: string | null;
    mid: string | null;
    oracle: string | null;
    spotPx: string | null;
    /** (ask - bid) * 1e6 / mid, as in the fee function. */
    spreadPips: bigint | null;
    /** |mid - oracle| * 1e6 / mid, as in the fee function. */
    basisPips: bigint | null;
  };
  /** Byte-level record of each call (bbo, oraclePx, spotPx) for the inspector. */
  calls: PrecompileCall[];
}

/**
 * Read BBO (0x80e), perp oracle (0x807) and spot price (0x808) for a mandate in parallel, plus the
 * block number. Never throws: failed reads are reported in `failures` and the per-read results.
 * Tip: create the viem client with `http(url, { batch: true })` to send all four in one HTTP request.
 */
export async function readMarketSnapshot(
  client: PrecompileClient,
  mandate: Pick<Mandate, 'spotIndex' | 'spotAsset' | 'perpIndex' | 'coin'> & { base: { szDecimals: number } },
): Promise<MarketSnapshot> {
  const sz = mandate.base.szDecimals;
  const blockP: Promise<bigint | null> = client.getBlockNumber
    ? client.getBlockNumber().then(
        (b) => b,
        () => null,
      )
    : Promise.resolve(null);
  const [bbo, oracle, spot, blockNumber] = await Promise.all([
    tryReadPrecompile(client, 'bbo', [mandate.spotAsset]),
    tryReadPrecompile(client, 'oraclePx', [mandate.perpIndex]),
    tryReadPrecompile(client, 'spotPx', [mandate.spotIndex]),
    blockP,
  ]);

  const failures: MarketSnapshot['failures'] = [];
  for (const r of [bbo, oracle, spot]) {
    if (!r.ok) failures.push({ name: r.call.name, kind: r.error.kind, message: r.error.message });
  }
  const bid = bbo.ok ? bbo.value.bid : null;
  const ask = bbo.ok ? bbo.value.ask : null;
  const oraclePx = oracle.ok ? oracle.value : null;
  const spotPx = spot.ok ? spot.value : null;
  // Same value rules as contracts/src/libraries/HyperCoreReader.sol.
  if (bbo.ok && (bbo.value.bid === 0n || bbo.value.ask === 0n)) {
    failures.push({ name: 'bbo', kind: 'invalid-value', message: 'bbo: bid or ask is 0 (empty book side)' });
  } else if (bbo.ok && bbo.value.bid > bbo.value.ask) {
    failures.push({ name: 'bbo', kind: 'invalid-value', message: 'bbo: crossed book (bid > ask)' });
  }
  if (oracle.ok && oracle.value === 0n) {
    failures.push({ name: 'oraclePx', kind: 'invalid-value', message: 'oraclePx: oracle is 0' });
  }
  if (spot.ok && spot.value === 0n) {
    failures.push({ name: 'spotPx', kind: 'invalid-value', message: 'spotPx: price is 0' });
  }

  const spotDec = 8 - sz;
  const perpDec = 6 - sz;
  const bidX18 = bid !== null ? spotPxToX18(bid, sz) : null;
  const askX18 = ask !== null ? spotPxToX18(ask, sz) : null;
  const midRaw = bid !== null && ask !== null ? (bid + ask) / 2n : null;
  const midX18 = midRaw !== null ? spotPxToX18(midRaw, sz) : null;
  const oracleX18 = oraclePx !== null ? perpPxToX18(oraclePx, sz) : null;
  const spotPxX18 = spotPx !== null ? spotPxToX18(spotPx, sz) : null;
  const spreadPips = bid !== null && ask !== null && midRaw !== null && midRaw > 0n ? ((ask - bid) * 1_000_000n) / midRaw : null;
  const basisPips =
    midX18 !== null && oracleX18 !== null && midX18 > 0n
      ? ((midX18 > oracleX18 ? midX18 - oracleX18 : oracleX18 - midX18) * 1_000_000n) / midX18
      : null;

  const ok = failures.length === 0;
  const feeReadsOk = !failures.some((f) => f.name === 'bbo' || f.name === 'oraclePx');
  return {
    ok,
    feeReadsOk,
    readFailed: !feeReadsOk,
    failures,
    blockNumber,
    timestamp: Date.now(),
    mandate: { spotIndex: mandate.spotIndex, spotAsset: mandate.spotAsset, perpIndex: mandate.perpIndex, coin: mandate.coin, szDecimals: sz },
    bbo,
    oracle,
    spot,
    raw: { bid, ask, oraclePx, spotPx },
    decoded: {
      bidX18,
      askX18,
      midX18,
      oracleX18,
      spotPxX18,
      bid: bid !== null ? formatUnitsFixed(bid, spotDec, spotDec) : null,
      ask: ask !== null ? formatUnitsFixed(ask, spotDec, spotDec) : null,
      mid: midX18 !== null ? formatX18(midX18, spotDec) : null,
      oracle: oraclePx !== null ? formatUnitsFixed(oraclePx, perpDec, perpDec) : null,
      spotPx: spotPx !== null ? formatUnitsFixed(spotPx, spotDec, spotDec) : null,
      spreadPips,
      basisPips,
    },
    calls: [bbo.call, oracle.call, spot.call],
  };
}
