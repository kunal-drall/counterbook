import { describe, expect, it } from 'vitest';
import {
  coreWeiToEvm,
  evmToCoreWei,
  formatUnitsFixed,
  formatX18,
  fromCoreWriterUnits,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  perpPxToX18,
  priceX18ToSqrtPriceX96,
  pxRules,
  refSqrtPriceX96,
  roundSpotPx,
  roundSz,
  spotPxToX18,
  sqrtBigInt,
  sqrtPriceX96ToPriceX18,
  toCoreWriterUnits,
} from '../src';

describe('price scaling (PROTOCOL_DESIGN 4.3 live values)', () => {
  it('spot BBO 62,844,000 / 62,845,000 -> $62.844 / $62.845', () => {
    expect(spotPxToX18(62_844_000n, 2)).toBe(62_844_000_000_000_000_000n);
    expect(spotPxToX18(62_845_000, 2)).toBe(62_845_000_000_000_000_000n);
  });
  it('perp oracle 628,535 -> $62.8535', () => {
    expect(perpPxToX18(628_535n, 2)).toBe(62_853_500_000_000_000_000n);
  });
});

describe('sqrtPriceX96 <-> priceX18', () => {
  it('pins sqrtPriceX96 for P_int = 62,845,000 (HYPE/USDC 18/6)', () => {
    const s = refSqrtPriceX96(62_845_000n, 2, 18, 6);
    expect(s).toBe(628_079_977_837_517_084_947_467n); // ~6.28e23 as the design doc says
    expect(priceX18ToSqrtPriceX96(spotPxToX18(62_845_000n, 2), 18, 6)).toBe(s);
  });
  it('FeeMath.poolPriceX18 steps: $62.845 back within 1 wei (floors)', () => {
    expect(sqrtPriceX96ToPriceX18(628_079_977_837_517_084_947_467n, 18, 6)).toBe(62_844_999_999_999_999_999n);
  });
  it('dec0 < dec1 branch and equal decimals', () => {
    const q96 = 2n ** 96n;
    expect(sqrtPriceX96ToPriceX18(q96, 18, 18)).toBe(10n ** 18n); // price 1
    expect(sqrtPriceX96ToPriceX18(q96, 6, 18)).toBe(1_000_000n); // raw 1 -> human 1e-12 -> X18 1e6
  });
  it('refSqrtPriceX96 clamps to TickMath bounds', () => {
    expect(refSqrtPriceX96(0n, 2, 18, 6)).toBe(MIN_SQRT_PRICE);
    expect(refSqrtPriceX96(10n ** 70n, 2, 6, 18)).toBe(MAX_SQRT_PRICE - 1n);
  });
  it('integer sqrt', () => {
    for (const v of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 10n ** 40n, 10n ** 40n - 1n, 2n ** 255n]) {
      const r = sqrtBigInt(v);
      expect(r * r <= v && (r + 1n) * (r + 1n) > v).toBe(true);
    }
  });
});

describe('Core <-> EVM amounts', () => {
  it('HYPE wei 8 -> 18, USDC wei 8 -> 6', () => {
    expect(coreWeiToEvm(100_000_000n, 8, 18)).toBe(10n ** 18n);
    expect(coreWeiToEvm(100_000_000n, 8, 6)).toBe(1_000_000n);
    expect(coreWeiToEvm(199n, 8, 6)).toBe(1n); // floors
    expect(evmToCoreWei(10n ** 18n + 1n, 8, 18)).toBe(100_000_000n);
    expect(evmToCoreWei(1_000_000n, 8, 6)).toBe(100_000_000n);
  });
});

describe('formatting', () => {
  it('formatX18 rounds half away from zero', () => {
    expect(formatX18(62_844_500_000_000_000_000n, 4)).toBe('62.8445');
    expect(formatX18(62_844_500_000_000_000_000n, 2)).toBe('62.84');
    expect(formatX18(62_845_000_000_000_000_000n, 2)).toBe('62.85');
    expect(formatX18(-62_845_000_000_000_000_000n, 2)).toBe('-62.85');
    expect(formatX18(4n, 2)).toBe('0.00');
    expect(formatX18(10n ** 18n, 0)).toBe('1');
  });
  it('formatUnitsFixed pads and scales', () => {
    expect(formatUnitsFixed(62_844_000n, 6, 6)).toBe('62.844000');
    expect(formatUnitsFixed(1n, 6, 8)).toBe('0.00000100');
    expect(formatUnitsFixed(-1n, 6, 2)).toBe('0.00');
  });
});

describe('tick and lot rules (docs + PxRules.sol)', () => {
  it('5 significant figures and 8 - szDecimals decimals', () => {
    expect(roundSpotPx('62.84567', 2)).toBe('62.845');
    expect(roundSpotPx('62.84567', 2, 'up')).toBe('62.846');
    expect(roundSpotPx('62.84567', 2, 'nearest')).toBe('62.846');
    expect(roundSpotPx('62.845', 2)).toBe('62.845');
  });
  it('docs spot example: 0.0001234 valid for szDecimals 0 or 1, not for 3', () => {
    expect(roundSpotPx('0.0001234', 0)).toBe('0.0001234');
    expect(roundSpotPx('0.0001234', 1)).toBe('0.0001234');
    expect(roundSpotPx('0.0001234', 3)).toBe('0.00012');
  });
  it('integer prices are always allowed', () => {
    expect(roundSpotPx('123456', 2)).toBe('123456');
    expect(roundSpotPx('12345.6', 2)).toBe('12345');
    expect(roundSpotPx(12_345_600_000_000n, 2)).toBe(12_345_600_000_000n);
  });
  it('bigint (CoreWriter units) path equals PxRules.roundPx', () => {
    expect(roundSpotPx(6_284_567_000n, 2)).toBe(6_284_500_000n);
    expect(roundSpotPx(6_284_567_000n, 2, 'up')).toBe(6_284_600_000n);
    for (const px of [1n, 99n, 12_345n, 6_284_567_000n, 9_999_950_000n, 12_345_678_901_234n]) {
      for (const sz of [0, 2, 5]) {
        expect(roundSpotPx(px, sz, 'down')).toBe(pxRules.roundPx(px, sz, false));
        expect(roundSpotPx(px, sz, 'up')).toBe(pxRules.roundPx(px, sz, true));
        for (const up of [false, true]) {
          const r = pxRules.roundPx(px, sz, up);
          if (r !== 0n) expect(pxRules.isValidPx(r, sz)).toBe(true);
        }
      }
    }
  });
  it('PxRules tick, lot and notional', () => {
    expect(pxRules.tickSize(6_284_500_000n, 2)).toBe(100_000n);
    expect(pxRules.tickSize(1_000n, 2)).toBe(100n); // decimals bound dominates
    expect(pxRules.tickSize(12_345_678_901_234n, 2)).toBe(100_000_000n); // integer cap
    expect(pxRules.lotSize(2)).toBe(1_000_000n);
    expect(pxRules.roundSzDown(123_456_789n, 2)).toBe(123_000_000n);
    expect(pxRules.isValidSz(123_000_000n, 2)).toBe(true);
    expect(pxRules.meetsMinNotional(6_284_500_000n, 16_000_000n)).toBe(true); // 62.845 * 0.16 = 10.05
    expect(pxRules.meetsMinNotional(6_284_500_000n, 15_000_000n)).toBe(false);
  });
  it('roundSz', () => {
    expect(roundSz('1.23456', 2)).toBe('1.23');
    expect(roundSz('1.2', 2)).toBe('1.2');
    expect(roundSz(123_456_789n, 2)).toBe(123_000_000n);
    expect(roundSz(123_456_789n, 2, 'up')).toBe(124_000_000n);
  });
});

describe('CoreWriter units (1e8)', () => {
  it('converts human values', () => {
    expect(toCoreWriterUnits('62.845')).toBe(6_284_500_000n);
    expect(toCoreWriterUnits(62.845)).toBe(6_284_500_000n);
    expect(toCoreWriterUnits('1.5')).toBe(150_000_000n);
    expect(toCoreWriterUnits('0.000000010')).toBe(1n);
    expect(() => toCoreWriterUnits('0.123456789')).toThrow(/more than 8 decimals/);
    expect(() => toCoreWriterUnits('-1')).toThrow();
    expect(fromCoreWriterUnits(6_284_500_000n)).toBe('62.845');
    expect(fromCoreWriterUnits(1n)).toBe('0.00000001');
  });
});
