/**
 * Unit conversions between HyperCore integers, HyperEVM token units and v4 prices.
 * All math is BigInt; division floors (operands are non-negative unless stated).
 */

export const WAD = 10n ** 18n;
export const Q64 = 2n ** 64n;
export const Q96 = 2n ** 96n;
export const Q128 = 2n ** 128n;
export const Q192 = 2n ** 192n;
/** CoreWriter limitPx / sz scale: 10^8 x the human value. */
export const CORE_WRITER_SCALE = 10n ** 8n;
/** Spot prices from precompiles are scaled by 10^(SPOT_MAX_DECIMALS - szDecimals). */
export const SPOT_MAX_DECIMALS = 8;
/** Perp prices from precompiles are scaled by 10^(PERP_MAX_DECIMALS - szDecimals). */
export const PERP_MAX_DECIMALS = 6;

function pow10(n: number): bigint {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`pow10: exponent must be a non-negative integer, got ${n}`);
  return 10n ** BigInt(n);
}

function toBig(v: bigint | number): bigint {
  if (typeof v === 'bigint') return v;
  if (!Number.isSafeInteger(v)) throw new RangeError(`expected a safe integer, got ${v}`);
  return BigInt(v);
}

/** Spot precompile price (0x808, 0x80e) to a 1e18-scaled human price: px * 1e18 / 10^(8 - szDecimals). */
export function spotPxToX18(px: bigint | number, szDecimals: number): bigint {
  return (toBig(px) * WAD) / pow10(SPOT_MAX_DECIMALS - szDecimals);
}

/** Perp precompile price (0x806, 0x807) to a 1e18-scaled human price: px * 1e18 / 10^(6 - szDecimals). */
export function perpPxToX18(px: bigint | number, szDecimals: number): bigint {
  return (toBig(px) * WAD) / pow10(PERP_MAX_DECIMALS - szDecimals);
}

/**
 * v4 sqrtPriceX96 to the human price of token0 in token1 (e.g. USDC per HYPE), 1e18-scaled.
 * Bit-exact port of `FeeMath.poolPriceX18` (contracts/src/libraries/FeeMath.sol); each step floors
 * like `FullMath.mulDiv`:
 *   q = sqrtP * sqrtP / 2^64
 *   dec0 >= dec1:  priceX18 = q * (1e18 * 10^(dec0 - dec1)) / 2^128
 *   dec0 <  dec1:  priceX18 = (q * 1e18 / 2^128) / 10^(dec1 - dec0)
 */
export function sqrtPriceX96ToPriceX18(sqrtPriceX96: bigint, decimals0: number, decimals1: number): bigint {
  if (sqrtPriceX96 < 0n) throw new RangeError('sqrtPriceX96 must be non-negative');
  const q = (sqrtPriceX96 * sqrtPriceX96) / Q64;
  if (decimals0 >= decimals1) return (q * (WAD * pow10(decimals0 - decimals1))) / Q128;
  return (q * WAD) / Q128 / pow10(decimals1 - decimals0);
}

/** Integer square root (floor) for non-negative BigInt. */
export function sqrtBigInt(value: bigint): bigint {
  if (value < 0n) throw new RangeError('sqrtBigInt of negative value');
  if (value < 2n) return value;
  // Newton iteration from a power-of-two upper bound.
  let x = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (;;) {
    const y = (x + value / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/**
 * Inverse of `sqrtPriceX96ToPriceX18`: floor( sqrt( priceX18 * 2^192 / 10^(18 + dec0 - dec1) ) ).
 * For HYPE/USDC (18/6) and a spot mid P_int (precompile units) this equals
 * sqrt(P_int * 2^192 / 10^18) from PROTOCOL_DESIGN 4.3 when priceX18 = P_int * 10^12.
 */
export function priceX18ToSqrtPriceX96(priceX18: bigint, decimals0: number, decimals1: number): bigint {
  if (priceX18 < 0n) throw new RangeError('priceX18 must be non-negative');
  const k = 18 + decimals0 - decimals1;
  const ratioX192 = k >= 0 ? (priceX18 * Q192) / pow10(k) : priceX18 * Q192 * pow10(-k);
  return sqrtBigInt(ratioX192);
}

/** Uniswap v4 TickMath bounds. */
export const MIN_SQRT_PRICE = 4295128739n;
export const MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342n;

/**
 * sqrtPriceX96 of a HyperCore BBO mid (spot price units), used for pool init, NAV and recentering.
 * Bit-exact port of `FeeMath.refSqrtPriceX96`:
 *   e = dec1 - dec0 - (8 - szDecimalsBase)
 *   e < 0:  sqrt(mid * 2^192 / 10^-e)       e >= 0:  sqrt(mid * 10^e) * 2^96
 * floored, then clamped to [MIN_SQRT_PRICE, MAX_SQRT_PRICE - 1].
 * HYPE/USDC: e = 6 - 18 - 6 = -18, i.e. sqrt(P_int * 2^192 / 10^18) (PROTOCOL_DESIGN 4.3).
 */
export function refSqrtPriceX96(mid: bigint | number, szDecimalsBase: number, decimals0: number, decimals1: number): bigint {
  const m = toBig(mid);
  const e = decimals1 - decimals0 - (SPOT_MAX_DECIMALS - szDecimalsBase);
  const s = e < 0 ? sqrtBigInt((m * Q192) / pow10(-e)) : sqrtBigInt(m * pow10(e)) << 96n;
  if (s < MIN_SQRT_PRICE) return MIN_SQRT_PRICE;
  if (s >= MAX_SQRT_PRICE) return MAX_SQRT_PRICE - 1n;
  return s;
}

/**
 * HyperCore wei amount to EVM token units. HYPE: weiDecimals 8 -> evmDecimals 18 (x 1e10);
 * USDC: weiDecimals 8 -> evmDecimals 6 (/ 100, floored).
 */
export function coreWeiToEvm(amount: bigint | number, weiDecimals: number, evmDecimals: number): bigint {
  const a = toBig(amount);
  return evmDecimals >= weiDecimals ? a * pow10(evmDecimals - weiDecimals) : a / pow10(weiDecimals - evmDecimals);
}

/** EVM token units to HyperCore wei (floored). Inverse of `coreWeiToEvm`. */
export function evmToCoreWei(amount: bigint | number, weiDecimals: number, evmDecimals: number): bigint {
  const a = toBig(amount);
  return weiDecimals >= evmDecimals ? a * pow10(weiDecimals - evmDecimals) : a / pow10(evmDecimals - weiDecimals);
}

/**
 * Format a fixed-point integer with `decimals` to a string with exactly `fractionDigits`
 * digits after the point, rounding half away from zero. Example: (62844500n, 6, 2) -> "62.84".
 */
export function formatUnitsFixed(value: bigint, decimals: number, fractionDigits: number): string {
  if (!Number.isInteger(fractionDigits) || fractionDigits < 0) throw new RangeError('fractionDigits must be >= 0');
  const negative = value < 0n;
  let abs = negative ? -value : value;
  if (fractionDigits < decimals) {
    const drop = pow10(decimals - fractionDigits);
    abs = (abs + drop / 2n) / drop;
  } else {
    abs = abs * pow10(fractionDigits - decimals);
  }
  const s = abs.toString().padStart(fractionDigits + 1, '0');
  const intPart = s.slice(0, s.length - fractionDigits) || '0';
  const fracPart = fractionDigits > 0 ? `.${s.slice(s.length - fractionDigits)}` : '';
  const out = `${intPart}${fracPart}`;
  return negative && /[1-9]/.test(out) ? `-${out}` : out;
}

/** Format a 1e18-scaled value with `fractionDigits` digits (half away from zero). */
export function formatX18(value: bigint, fractionDigits = 4): string {
  return formatUnitsFixed(value, 18, fractionDigits);
}

/** Parse a non-negative decimal string ("62.845", "1e-3" is not accepted) into digits + scale. */
export function parseDecimal(input: string): { digits: bigint; scale: number } {
  const s = input.trim();
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[1] === '' && (m[2] === undefined || m[2] === ''))) {
    throw new SyntaxError(`not a non-negative decimal string: "${input}"`);
  }
  const intPart = m[1] ?? '';
  const frac = m[2] ?? '';
  return { digits: BigInt(`${intPart || '0'}${frac}`), scale: frac.length };
}

function decimalToString(digits: bigint, scale: number): string {
  if (scale === 0) return digits.toString();
  const s = digits.toString().padStart(scale + 1, '0');
  const int = s.slice(0, s.length - scale);
  const frac = s.slice(s.length - scale).replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int;
}

function numberToDecimalString(v: number): string {
  if (!Number.isFinite(v) || v < 0) throw new RangeError(`expected a finite non-negative number, got ${v}`);
  // toFixed(8) would silently round; use the shortest round-trip repr and reject exponents.
  const s = String(v);
  if (/e/i.test(s)) throw new RangeError(`number ${v} needs exponent notation; pass a decimal string instead`);
  return s;
}

/**
 * Human value to CoreWriter units (10^8 x human), as used for `limitPx` and `sz` in action 1.
 * Throws if the value has more than 8 decimals (round it first with `roundSpotPx` / `roundSz`).
 */
export function toCoreWriterUnits(value: string | number): bigint {
  const { digits, scale } = parseDecimal(typeof value === 'number' ? numberToDecimalString(value) : value);
  if (scale > 8) {
    const excess = pow10(scale - 8);
    if (digits % excess !== 0n) throw new RangeError(`"${value}" has more than 8 decimals`);
    return digits / excess;
  }
  return digits * pow10(8 - scale);
}

/** CoreWriter units (10^8 x human) back to a human decimal string without trailing zeros. */
export function fromCoreWriterUnits(value: bigint): string {
  if (value < 0n) throw new RangeError('CoreWriter units are unsigned');
  return decimalToString(value, 8);
}

export type RoundingMode = 'down' | 'up' | 'nearest';

function roundToStep(v: bigint, step: bigint, mode: RoundingMode): bigint {
  const r = v % step;
  if (r === 0n) return v;
  if (mode === 'down') return v - r;
  if (mode === 'up') return v - r + step;
  return r * 2n >= step ? v - r + step : v - r;
}

/**
 * Round a spot price to HyperCore's tick rules: at most 5 significant figures and at most
 * `8 - szDecimals` decimals; integer prices are always allowed (docs, "Tick and lot size").
 *
 * - string input: a human decimal ("62.84567") -> human string without trailing zeros ("62.845").
 * - bigint input: CoreWriter units (10^8 x human) -> CoreWriter units.
 *
 * `mode` defaults to 'down' (truncate). For a passive maker order use 'up' for sells and 'down'
 * for buys so rounding never moves the order toward the touch.
 */
export function roundSpotPx(px: string, szDecimals: number, mode?: RoundingMode): string;
export function roundSpotPx(px: bigint, szDecimals: number, mode?: RoundingMode): bigint;
export function roundSpotPx(px: string | bigint, szDecimals: number, mode: RoundingMode = 'down'): string | bigint {
  const maxDecimals = SPOT_MAX_DECIMALS - szDecimals;
  if (maxDecimals < 0) throw new RangeError(`szDecimals ${szDecimals} exceeds ${SPOT_MAX_DECIMALS}`);
  if (typeof px === 'bigint') {
    if (px < 0n) throw new RangeError('price must be non-negative');
    if (px === 0n) return 0n;
    return roundToStep(px, pxRules.tickSize(px, szDecimals), mode);
  }
  const { digits, scale } = parseDecimal(px);
  if (digits === 0n) return '0';
  // Same rule as PxRules.tickSize, evaluated at the input's own decimal scale.
  const one = pow10(scale);
  const nDigits = digits.toString().length;
  let sigStep = nDigits > 5 ? pow10(nDigits - 5) : 1n;
  if (sigStep > one) sigStep = one; // integer prices are always valid
  const decStep = scale > maxDecimals ? pow10(scale - maxDecimals) : 1n;
  const step = sigStep > decStep ? sigStep : decStep;
  return decimalToString(roundToStep(digits, step, mode), scale);
}

const bigDigits = (x: bigint): number => (x === 0n ? 0 : x.toString().length);

/**
 * Bit-exact port of contracts/src/libraries/PxRules.sol (all values in CoreWriter units,
 * 10^8 x human). Tick at price px = max(10^szDecimals, min(10^max(0, digits(px) - 5), 1e8)).
 */
export const pxRules = {
  ONE: CORE_WRITER_SCALE,
  /** px * sz (1e8 * 1e8 units) for the 10 quote-unit minimum notional. */
  MIN_NOTIONAL_PX_SZ: 10n * 10n ** 16n,
  tickSize(px: bigint, szDecimals: number): bigint {
    if (px === 0n) return 0n;
    const d = bigDigits(px);
    let sigStep = d > 5 ? pow10(d - 5) : 1n;
    if (sigStep > CORE_WRITER_SCALE) sigStep = CORE_WRITER_SCALE;
    const decStep = pow10(szDecimals);
    return sigStep > decStep ? sigStep : decStep;
  },
  /** Down if `up` is false, else up. Buys round down and sells round up (more passive). */
  roundPx(px: bigint, szDecimals: number, up: boolean): bigint {
    if (px === 0n) return 0n;
    const step = pxRules.tickSize(px, szDecimals);
    let r = (px / step) * step;
    if (up && r < px) r += step;
    return r;
  },
  isValidPx(px: bigint, szDecimals: number): boolean {
    if (px === 0n) return false;
    return px % pxRules.tickSize(px, szDecimals) === 0n;
  },
  lotSize(szDecimals: number): bigint {
    return pow10(8 - szDecimals);
  },
  roundSzDown(sz: bigint, szDecimals: number): bigint {
    const lot = pxRules.lotSize(szDecimals);
    return (sz / lot) * lot;
  },
  isValidSz(sz: bigint, szDecimals: number): boolean {
    return sz !== 0n && sz % pxRules.lotSize(szDecimals) === 0n;
  },
  meetsMinNotional(px: bigint, sz: bigint): boolean {
    return px * sz >= pxRules.MIN_NOTIONAL_PX_SZ;
  },
};

/**
 * Round a size to the asset's lot (`szDecimals` decimals). string -> string (human);
 * bigint -> bigint in CoreWriter units (10^8 x human). Defaults to 'down'.
 */
export function roundSz(sz: string, szDecimals: number, mode?: RoundingMode): string;
export function roundSz(sz: bigint, szDecimals: number, mode?: RoundingMode): bigint;
export function roundSz(sz: string | bigint, szDecimals: number, mode: RoundingMode = 'down'): string | bigint {
  if (typeof sz === 'bigint') {
    if (sz < 0n) throw new RangeError('size must be non-negative');
    return roundToStep(sz, pow10(8 - szDecimals), mode);
  }
  const { digits, scale } = parseDecimal(sz);
  if (scale <= szDecimals) return decimalToString(digits, scale);
  return decimalToString(roundToStep(digits, pow10(scale - szDecimals), mode), scale);
}
