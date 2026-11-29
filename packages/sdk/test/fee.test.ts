import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  computeFee,
  computeSkewPips,
  DEFAULT_PARAMS_HYPE_USDC,
  feeParamsFromChain,
  refSqrtPriceX96,
  REGIME,
  type FeeInputs,
  type FeeParams,
  type FeeResult,
  verifySwapPriced,
} from '../src';

const here = dirname(fileURLToPath(import.meta.url));
const CONTRACT_VECTORS = resolve(here, '../../../contracts/test/vectors/fee_vectors.json');
const SDK_VECTORS = resolve(here, 'fixtures/fee_vectors_sdk.json');
const RANDOM_VECTORS = resolve(here, 'fixtures/fee_vectors_random.json');

type Json = Record<string, unknown>;

const toBig = (v: unknown): bigint => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(v);
  if (typeof v === 'string') return BigInt(v);
  if (typeof v === 'boolean') return v ? 1n : 0n;
  throw new Error(`not an integer: ${JSON.stringify(v)}`);
};
const toBool = (v: unknown): boolean => v === true || v === 'true' || v === 1 || v === '1';

/** Map a vector (contracts' FeeMath.Inputs/Market/Params naming, or ours) onto computeFee args. */
function toArgs(doc: Json, v: Json): { params: FeeParams; inputs: FeeInputs } {
  const p = { ...((doc.params as Json) ?? {}), ...((v.params as Json) ?? {}) };
  const market = { ...((doc.market as Json) ?? {}), ...((v.market as Json) ?? {}) };
  const i = (v.inputs as Json) ?? v;
  const fallbackFee = v.fallbackFee ?? p.fallbackFee ?? doc.fallbackFee;
  if (fallbackFee === undefined) throw new Error('vector has no fallbackFee');
  const params: FeeParams = {
    baseFee: toBig(p.baseFee),
    minFee: toBig(p.minFee),
    maxFee: toBig(p.maxFee),
    alpha: toBig(p.alpha),
    beta: toBig(p.beta),
    gamma: toBig(p.gamma),
    softBand: toBig(p.softBand),
    basisCap: toBig(p.basisCap),
    spreadCap: toBig(p.spreadCap),
    gapCap: toBig(p.gapCap),
    fallbackFee: toBig(fallbackFee),
  };
  const readsOk = i.readsOk === undefined ? true : toBool(i.readsOk);
  const inputs: FeeInputs = {
    bid: toBig(i.bid),
    ask: toBig(i.ask),
    oraclePx: toBig(i.oraclePx),
    sqrtPriceX96: toBig(i.sqrtPriceX96),
    zeroForOne: toBool(i.zeroForOne),
    skewPips: toBig(i.skewPips ?? 0),
    liveOrder: i.liveOrder === undefined ? false : toBool(i.liveOrder),
    readFailed: !readsOk,
    ...(market.szDecimalsBase !== undefined ? { szDecimalsBase: Number(market.szDecimalsBase) } : {}),
    ...(market.szDecimalsPerp !== undefined ? { szDecimalsPerp: Number(market.szDecimalsPerp) } : {}),
    ...(market.decimals0 !== undefined ? { decimals0: Number(market.decimals0) } : {}),
    ...(market.decimals1 !== undefined ? { decimals1: Number(market.decimals1) } : {}),
  };
  return { params, inputs };
}

const RESULT_KEYS = ['fee', 'regime', 'gapPips', 'spreadPips', 'basisPips', 'toxicPips', 'feeRaw', 'refPriceX18', 'oraclePriceX18', 'poolPriceX18'] as const;

/** Compare every expected field present in the vector; returns mismatches. */
function compare(expected: Json, got: FeeResult): string[] {
  const diffs: string[] = [];
  for (const k of RESULT_KEYS) {
    if (expected[k] === undefined) continue;
    const want = toBig(expected[k]);
    const have = toBig(got[k]);
    if (want !== have) diffs.push(`${k}: expected ${want} got ${have}`);
  }
  return diffs;
}

function loadVectors(path: string): { doc: Json; vectors: Json[] } {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const doc: Json = Array.isArray(raw) ? {} : (raw as Json);
  const vectors = (Array.isArray(raw) ? raw : ((doc.vectors ?? doc.cases) as Json[] | undefined)) ?? [];
  return { doc, vectors };
}

describe('computeFee: SDK vectors (independent Python reference, live sample 2026-11-28)', () => {
  const { doc, vectors } = loadVectors(SDK_VECTORS);
  it('has vectors', () => expect(vectors.length).toBeGreaterThan(10));
  for (const v of vectors) {
    it(String(v.name), () => {
      const { params, inputs } = toArgs(doc, v);
      const got = computeFee(params, inputs);
      expect(compare(v.expected as Json, got)).toEqual([]);
    });
  }
});

describe('computeFee: 150 randomized vectors (also asserted against FeeMath.sol with forge)', () => {
  const { doc, vectors } = loadVectors(RANDOM_VECTORS);
  it('every vector matches on all FeeMath.Result fields', () => {
    expect(vectors.length).toBe(150);
    const failures: string[] = [];
    for (const v of vectors) {
      const { params, inputs } = toArgs(doc, v);
      const diffs = compare(v.expected as Json, computeFee(params, inputs));
      if (diffs.length) failures.push(`${String(v.name)}: ${diffs.join('; ')}`);
    }
    expect(failures).toEqual([]);
  });
});

describe('computeFee: contracts vectors (contracts/test/vectors/fee_vectors.json)', () => {
  if (!existsSync(CONTRACT_VECTORS)) {
    it.skip('contracts/test/vectors/fee_vectors.json not found yet; the contracts agent writes it (skipped)', () => {});
    return;
  }
  const { doc, vectors } = loadVectors(CONTRACT_VECTORS);
  it('file has at least one vector', () => expect(vectors.length).toBeGreaterThan(0));
  vectors.forEach((v, idx) => {
    it(`vector ${idx}: ${String(v.name ?? v.label ?? '')}`, () => {
      const { params, inputs } = toArgs(doc, v);
      const expected = (v.expected ?? v.result ?? v.output) as Json | undefined;
      expect(expected, 'vector has no expected/result/output object').toBeTruthy();
      expect(compare(expected as Json, computeFee(params, inputs))).toEqual([]);
    });
  });
});

describe('contracts vectors: skew and reference sqrt price (contracts/test/vectors/fee_vectors.json)', () => {
  if (!existsSync(CONTRACT_VECTORS)) {
    it.skip('contracts vectors not found (skipped)', () => {});
    return;
  }
  const doc = JSON.parse(readFileSync(CONTRACT_VECTORS, 'utf8')) as Json;
  const skewCases = (doc.skewCases as Json[] | undefined) ?? [];
  const refSqrtCases = (doc.refSqrtCases as Json[] | undefined) ?? [];
  it('computeSkewPips matches every skew case', () => {
    expect(skewCases.length).toBeGreaterThan(0);
    for (const c of skewCases) {
      expect(computeSkewPips(toBig(c.value0X18), toBig(c.navX18), toBig(c.targetWeight))).toBe(toBig(c.expected));
    }
  });
  it('refSqrtPriceX96 matches every reference sqrt price case', () => {
    expect(refSqrtCases.length).toBeGreaterThan(0);
    for (const c of refSqrtCases) {
      expect(
        refSqrtPriceX96(toBig(c.mid), Number(c.szDecimalsBase), Number(c.decimals0), Number(c.decimals1)),
      ).toBe(toBig(c.expected));
    }
  });
});

describe('computeFee: semantics', () => {
  const BID = 62_844_000n;
  const ASK = 62_845_000n;
  const ORACLE = 628_535n;
  const sqrtRef = refSqrtPriceX96((BID + ASK) / 2n, 2, 18, 6);
  const base: FeeInputs = { bid: BID, ask: ASK, oraclePx: ORACLE, sqrtPriceX96: sqrtRef, zeroForOne: true, skewPips: 0n };

  it('live sample, pool at reference: 5 bp base + 3 pips spread term', () => {
    const r = computeFee(DEFAULT_PARAMS_HYPE_USDC, base);
    expect(r.regime).toBe(REGIME.CALM);
    expect(r.regimeName).toBe('CALM');
    expect(r.refPriceX18).toBe(62_844_500_000_000_000_000n); // $62.8445
    expect(r.oraclePriceX18).toBe(62_853_500_000_000_000_000n); // $62.8535
    expect(r.spreadPips).toBe(15n); // 1000 * 1e6 / 62_844_500
    expect(r.basisPips).toBe(143n); // |62.8445 - 62.8535| / 62.8445
    expect(r.gapPips).toBe(0n); // pool is 1 wei below ref: -0.0000159 truncates toward zero
    expect(r.terms).toEqual({ base: 500n, gap: 0n, spread: 3n, inventory: 0n });
    expect(r.fee).toBe(503);
  });

  it('signed division truncates toward zero (not floor)', () => {
    // skew -1 pip with gamma 5000: 5000 * -1 / 1e6 = -0.005 -> 0 (floor would give -1)
    const r = computeFee(DEFAULT_PARAMS_HYPE_USDC, { ...base, skewPips: -1n });
    expect(r.terms.inventory).toBe(0n);
  });

  it('zero bid / zero oracle / crossed book are FALLBACK with all metrics 0', () => {
    for (const over of [{ bid: 0n }, { oraclePx: 0n }, { bid: ASK + 1n }, { readFailed: true }] as Partial<FeeInputs>[]) {
      const r = computeFee(DEFAULT_PARAMS_HYPE_USDC, { ...base, ...over });
      expect(r.regime).toBe(REGIME.FALLBACK);
      expect(r.fee).toBe(3000);
      expect(r.poolPriceX18).toBe(0n);
      expect(r.feeRaw).toBe(0n);
    }
  });

  it('accepts on-chain Params shape (numbers) plus a fallback fee', () => {
    const { fallbackFee: _ignored, ...chainParams } = DEFAULT_PARAMS_HYPE_USDC;
    const p = feeParamsFromChain(chainParams, { fallbackFee: 3000 });
    expect(computeFee(p, base).fee).toBe(503);
    expect(feeParamsFromChain(chainParams, 2500).fallbackFee).toBe(2500);
  });

  it('fee is always within [minFee, maxFee] outside FALLBACK', () => {
    for (const skew of [-1_000_000n, -100_000n, 0n, 100_000n, 1_000_000n]) {
      for (const zeroForOne of [true, false]) {
        const r = computeFee(DEFAULT_PARAMS_HYPE_USDC, { ...base, skewPips: skew, zeroForOne });
        expect(r.fee).toBeGreaterThanOrEqual(100);
        expect(r.fee).toBeLessThanOrEqual(10_000);
      }
    }
  });

  it('testnet-like thin book reads DISLOCATED under mainnet params', () => {
    // bbo(11035) on 998, 2026-11-28: bid 155_140_000 ask 176_510_000, oracle 1_658_200
    const bid = 155_140_000n;
    const ask = 176_510_000n;
    const r = computeFee(DEFAULT_PARAMS_HYPE_USDC, {
      bid,
      ask,
      oraclePx: 1_658_200n,
      sqrtPriceX96: refSqrtPriceX96((bid + ask) / 2n, 2, 18, 6),
      zeroForOne: true,
      skewPips: 0n,
    });
    expect(r.regime).toBe(REGIME.DISLOCATED);
    expect(r.fee).toBe(10_000);
  });
});

describe('computeSkewPips (FeeMath.skewPips)', () => {
  it('matches the formula, truncates and clamps', () => {
    expect(computeSkewPips(60n, 100n, 500_000)).toBe(100_000n); // 60% base vs 50% target
    expect(computeSkewPips(40n, 100n, 500_000)).toBe(-100_000n);
    expect(computeSkewPips(1n, 3n, 0)).toBe(333_333n);
    expect(computeSkewPips(-5n, 3n, 0)).toBe(-1_000_000n); // clamp
    expect(computeSkewPips(5n, 0n, 500_000)).toBe(0n);
  });
});

describe('verifySwapPriced (off-chain verifier)', () => {
  it('recomputes the fee from SwapPriced fields for every SDK vector', () => {
    const { doc, vectors } = loadVectors(SDK_VECTORS);
    for (const v of vectors) {
      const { params, inputs } = toArgs(doc, v);
      const r = computeFee(params, inputs);
      const check = verifySwapPriced(params, {
        zeroForOne: inputs.zeroForOne,
        fee: r.fee,
        gapPips: r.gapPips,
        spreadPips: r.spreadPips,
        skewPips: inputs.skewPips,
        regime: r.regime,
      });
      expect(check.matches, String(v.name)).toBe(true);
      expect(check.expectedFee).toBe(r.fee);
    }
  });
  it('flags a wrong fee', () => {
    const check = verifySwapPriced(DEFAULT_PARAMS_HYPE_USDC, { zeroForOne: true, fee: 600, gapPips: 0, spreadPips: 15, skewPips: 0, regime: 0 });
    expect(check).toEqual({ expectedFee: 503, matches: false, regimeConsistent: true });
  });
});
