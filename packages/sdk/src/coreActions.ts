/**
 * CoreWriter action codec. Layout (docs, "Interacting with HyperCore" > Action encoding details):
 *   byte 0      encoding version, currently 0x01
 *   bytes 1..3  action id, big-endian uint24
 *   bytes 4..   abi.encode(fields...)
 * The bytes are the `data` argument of CoreWriter.sendRawAction and of the RawAction event.
 */
import {
  concatHex,
  decodeAbiParameters,
  encodeAbiParameters,
  isHex,
  numberToHex,
  size,
  sliceHex,
  type AbiParameter,
  type Address,
  type Hex,
} from 'viem';
import { fromCoreWriterUnits } from './units';

export const CORE_ACTION_VERSION = 1;

/** uint32::MAX: "spot" for the dex fields of action 13 (and the CoreDepositWallet destination). */
export const SPOT_DEX = 0xffffffff;

export const TIF = { ALO: 1, GTC: 2, IOC: 3 } as const;
export type TifName = keyof typeof TIF;
export type TifValue = (typeof TIF)[TifName];

/** Every action id documented on 2026-11-28 (the docs now also list 16 and 17). */
export const CORE_ACTION = {
  LIMIT_ORDER: 1,
  VAULT_TRANSFER: 2,
  TOKEN_DELEGATE: 3,
  STAKING_DEPOSIT: 4,
  STAKING_WITHDRAW: 5,
  SPOT_SEND: 6,
  USD_CLASS_TRANSFER: 7,
  FINALIZE_EVM_CONTRACT: 8,
  ADD_API_WALLET: 9,
  CANCEL_BY_OID: 10,
  CANCEL_BY_CLOID: 11,
  APPROVE_BUILDER_FEE: 12,
  SEND_ASSET: 13,
  BORROW_LEND: 15,
  SET_ABSTRACTION: 16,
  OUTCOME_OPERATION: 17,
} as const;
export type CoreActionId = (typeof CORE_ACTION)[keyof typeof CORE_ACTION];

interface ActionSpec {
  name: string;
  label: string;
  params: readonly AbiParameter[];
}

/** Field names and Solidity types exactly as in the docs table. */
export const CORE_ACTION_SPECS: Record<CoreActionId, ActionSpec> = {
  1: {
    name: 'limitOrder',
    label: 'Limit order',
    params: [
      { name: 'asset', type: 'uint32' },
      { name: 'isBuy', type: 'bool' },
      { name: 'limitPx', type: 'uint64' },
      { name: 'sz', type: 'uint64' },
      { name: 'reduceOnly', type: 'bool' },
      { name: 'encodedTif', type: 'uint8' },
      { name: 'cloid', type: 'uint128' },
    ],
  },
  2: {
    name: 'vaultTransfer',
    label: 'Vault transfer',
    params: [
      { name: 'vault', type: 'address' },
      { name: 'isDeposit', type: 'bool' },
      { name: 'usd', type: 'uint64' },
    ],
  },
  3: {
    name: 'tokenDelegate',
    label: 'Token delegate',
    params: [
      { name: 'validator', type: 'address' },
      { name: 'wei', type: 'uint64' },
      { name: 'isUndelegate', type: 'bool' },
    ],
  },
  4: { name: 'stakingDeposit', label: 'Staking deposit', params: [{ name: 'wei', type: 'uint64' }] },
  5: { name: 'stakingWithdraw', label: 'Staking withdraw', params: [{ name: 'wei', type: 'uint64' }] },
  6: {
    name: 'spotSend',
    label: 'Spot send',
    params: [
      { name: 'destination', type: 'address' },
      { name: 'token', type: 'uint64' },
      { name: 'wei', type: 'uint64' },
    ],
  },
  7: {
    name: 'usdClassTransfer',
    label: 'USD class transfer',
    params: [
      { name: 'ntl', type: 'uint64' },
      { name: 'toPerp', type: 'bool' },
    ],
  },
  8: {
    name: 'finalizeEvmContract',
    label: 'Finalize EVM contract',
    params: [
      { name: 'token', type: 'uint64' },
      { name: 'encodedFinalizeEvmContractVariant', type: 'uint8' },
      { name: 'createNonce', type: 'uint64' },
    ],
  },
  9: {
    name: 'addApiWallet',
    label: 'Add API wallet',
    params: [
      { name: 'apiWallet', type: 'address' },
      { name: 'apiWalletName', type: 'string' },
    ],
  },
  10: {
    name: 'cancelByOid',
    label: 'Cancel order by oid',
    params: [
      { name: 'asset', type: 'uint32' },
      { name: 'oid', type: 'uint64' },
    ],
  },
  11: {
    name: 'cancelByCloid',
    label: 'Cancel order by cloid',
    params: [
      { name: 'asset', type: 'uint32' },
      { name: 'cloid', type: 'uint128' },
    ],
  },
  12: {
    name: 'approveBuilderFee',
    label: 'Approve builder fee',
    params: [
      { name: 'maxFeeRate', type: 'uint64' },
      { name: 'builder', type: 'address' },
    ],
  },
  13: {
    name: 'sendAsset',
    label: 'Send asset',
    params: [
      { name: 'destination', type: 'address' },
      { name: 'subAccount', type: 'address' },
      { name: 'sourceDex', type: 'uint32' },
      { name: 'destinationDex', type: 'uint32' },
      { name: 'token', type: 'uint64' },
      { name: 'wei', type: 'uint64' },
    ],
  },
  15: {
    name: 'borrowLend',
    label: 'Borrow lend operation',
    params: [
      { name: 'encodedOperation', type: 'uint8' },
      { name: 'token', type: 'uint64' },
      { name: 'wei', type: 'uint64' },
    ],
  },
  16: {
    name: 'setAbstraction',
    label: 'Set abstraction',
    params: [
      { name: 'user', type: 'address' },
      { name: 'abstraction', type: 'uint8' },
    ],
  },
  17: {
    name: 'outcomeOperation',
    label: 'Outcome operation',
    params: [
      { name: 'encodedOperation', type: 'uint8' },
      { name: 'question', type: 'uint32' },
      { name: 'outcome', type: 'uint32' },
      { name: 'wei', type: 'uint64' },
    ],
  },
};

function header(actionId: number): Hex {
  if (!Number.isInteger(actionId) || actionId < 0 || actionId > 0xffffff) throw new RangeError(`action id ${actionId} is not a uint24`);
  return concatHex([numberToHex(CORE_ACTION_VERSION, { size: 1 }), numberToHex(actionId, { size: 3 })]);
}

/** Encode any documented action from its positional field values (Solidity order). */
export function encodeCoreAction(actionId: CoreActionId, values: readonly unknown[]): Hex {
  const spec = CORE_ACTION_SPECS[actionId];
  if (!spec) throw new RangeError(`unknown CoreWriter action id ${actionId}`);
  return concatHex([header(actionId), encodeAbiParameters(spec.params, values)]);
}

function tifValue(tif: TifValue | TifName | Lowercase<TifName>): TifValue {
  if (typeof tif === 'number') {
    if (tif !== 1 && tif !== 2 && tif !== 3) throw new RangeError(`tif must be 1 (ALO), 2 (GTC) or 3 (IOC), got ${tif}`);
    return tif;
  }
  const v = TIF[tif.toUpperCase() as TifName];
  if (v === undefined) throw new RangeError(`unknown tif "${tif}"`);
  return v;
}

export interface LimitOrderArgs {
  /** Spot: 10000 + spotIndex (HYPE/USDC = 10107). Perp: perp index. */
  asset: number;
  isBuy: boolean;
  /** CoreWriter units: 10^8 x human price, already tick-rounded (see `roundSpotPx`). */
  limitPx: bigint;
  /** CoreWriter units: 10^8 x human size, lot-rounded (see `roundSz`). */
  sz: bigint;
  reduceOnly?: boolean;
  /** 1 / 'ALO', 2 / 'GTC', 3 / 'IOC'. */
  tif: TifValue | TifName | Lowercase<TifName>;
  /** Client order id; 0 = none. */
  cloid?: bigint;
}

/** Action 1. */
export function encodeLimitOrder(a: LimitOrderArgs): Hex {
  return encodeCoreAction(1, [a.asset, a.isBuy, a.limitPx, a.sz, a.reduceOnly ?? false, tifValue(a.tif), a.cloid ?? 0n]);
}

/** Action 11. */
export function encodeCancelByCloid(a: { asset: number; cloid: bigint }): Hex {
  return encodeCoreAction(11, [a.asset, a.cloid]);
}

/** Action 10. */
export function encodeCancelByOid(a: { asset: number; oid: bigint }): Hex {
  return encodeCoreAction(10, [a.asset, a.oid]);
}

/** Action 6. `wei` is in the token's Core wei (weiDecimals). */
export function encodeSpotSend(a: { destination: Address; token: number | bigint; wei: bigint }): Hex {
  return encodeCoreAction(6, [a.destination, BigInt(a.token), a.wei]);
}

/** Token metadata used only to render human amounts in decoded actions. */
export interface CoreTokenInfo {
  symbol: string;
  weiDecimals: number;
}

/** Known tokens for display (mainnet + testnet HYPE, USDC). Verified against spotMeta 2026-11-28. */
export const DEFAULT_CORE_TOKENS: Record<string, CoreTokenInfo> = {
  '0': { symbol: 'USDC', weiDecimals: 8 },
  '150': { symbol: 'HYPE', weiDecimals: 8 },
  '1105': { symbol: 'HYPE', weiDecimals: 8 },
};

export interface DecodedField {
  name: string;
  type: string;
  value: unknown;
  /** Human-readable rendering. Units the docs don't define are shown raw with "(raw)". */
  display: string;
}

export type DecodedCoreAction =
  | {
      ok: true;
      version: number;
      actionId: CoreActionId;
      name: string;
      label: string;
      args: Record<string, unknown>;
      fields: DecodedField[];
      /** One-line summary, e.g. "Limit order: BUY 1.5 @ 62.845 asset 10107 ALO cloid 0x..". */
      summary: string;
      /** abi.encode payload after the 4-byte header. */
      payload: Hex;
    }
  | {
      ok: false;
      error: string;
      version: number | null;
      actionId: number | null;
      raw: Hex;
    };

function fmtWei(wei: bigint, token: bigint | undefined, tokens: Record<string, CoreTokenInfo>): string {
  const info = token !== undefined ? tokens[token.toString()] : undefined;
  if (!info) return `${wei.toString()} wei (raw)`;
  const s = wei.toString().padStart(info.weiDecimals + 1, '0');
  const int = s.slice(0, s.length - info.weiDecimals);
  const frac = s.slice(s.length - info.weiDecimals).replace(/0+$/, '');
  return `${frac ? `${int}.${frac}` : int} ${info.symbol}`;
}

const VARIANT_8 = ['', 'Create', 'FirstStorageSlot', 'CustomStorageSlot'];
const BORROW_LEND_OP = ['Supply', 'Withdraw'];
const ABSTRACTION = ['', 'disabled', 'unifiedAccount', 'portfolioMargin'];
const OUTCOME_OP = ['SplitOutcome', 'MergeOutcome', 'MergeQuestion', 'NegateOutcome'];
const TIF_NAME = ['', 'ALO', 'GTC', 'IOC'];
const named = (table: string[], v: number): string => (table[v] ? `${v} (${table[v]})` : `${v} (unknown)`);
const dex = (v: number): string => (v === SPOT_DEX ? `${v} (spot)` : `${v} (perp dex ${v})`);
const cloidHex = (v: bigint): string => (v === 0n ? '0 (none)' : `0x${v.toString(16).padStart(32, '0')}`);

function displayField(actionId: CoreActionId, name: string, value: unknown, args: Record<string, unknown>, tokens: Record<string, CoreTokenInfo>): string {
  const token = typeof args.token === 'bigint' ? (args.token as bigint) : undefined;
  switch (`${actionId}:${name}`) {
    case '1:limitPx':
    case '1:sz':
      return fromCoreWriterUnits(value as bigint);
    case '1:isBuy':
      return value ? 'buy' : 'sell';
    case '1:encodedTif':
      return named(TIF_NAME, Number(value));
    case '1:cloid':
    case '11:cloid':
      return cloidHex(value as bigint);
    case '1:asset':
    case '10:asset':
    case '11:asset': {
      const a = Number(value);
      return a >= 10000 && a < 100000 ? `${a} (spot @${a - 10000})` : `${a}`;
    }
    case '3:wei':
    case '4:wei':
    case '5:wei':
      return fmtWei(value as bigint, 150n, tokens); // staking is in HYPE
    case '6:wei':
    case '13:wei':
    case '15:wei':
      return name === 'wei' && actionId === 15 && value === 0n ? '0 (maximal)' : fmtWei(value as bigint, token, tokens);
    case '6:token':
    case '13:token':
    case '15:token':
    case '8:token': {
      const info = tokens[String(value)];
      return info ? `${value} (${info.symbol})` : String(value);
    }
    case '8:encodedFinalizeEvmContractVariant':
      return named(VARIANT_8, Number(value));
    case '12:maxFeeRate': {
      const decibps = Number(value);
      return `${decibps} decibps (${(decibps / 1000).toFixed(3)}%)`;
    }
    case '13:sourceDex':
    case '13:destinationDex':
      return dex(Number(value));
    case '15:encodedOperation':
      return named(BORROW_LEND_OP, Number(value));
    case '16:abstraction':
      return named(ABSTRACTION, Number(value));
    case '17:encodedOperation':
      return named(OUTCOME_OP, Number(value));
    case '2:usd':
    case '7:ntl':
      return `${String(value)} (raw)`;
    default:
      return typeof value === 'bigint' ? value.toString() : typeof value === 'boolean' ? String(value) : String(value);
  }
}

function summarize(actionId: CoreActionId, label: string, fields: DecodedField[]): string {
  const f = Object.fromEntries(fields.map((x) => [x.name, x.display]));
  if (actionId === 1) {
    return `${label}: ${String(f.isBuy).toUpperCase()} ${f.sz} @ ${f.limitPx} asset ${f.asset} ${f.encodedTif}${f.reduceOnly === 'true' ? ' reduceOnly' : ''} cloid ${f.cloid}`;
  }
  return `${label}: ${fields.map((x) => `${x.name}=${x.display}`).join(' ')}`;
}

/**
 * Decode CoreWriter action bytes (e.g. `RawAction.data`). Never throws: malformed input returns
 * `{ ok: false, error }`. `tokens` maps Core token index -> symbol/weiDecimals for display.
 */
export function decodeCoreAction(data: Hex, tokens: Record<string, CoreTokenInfo> = DEFAULT_CORE_TOKENS): DecodedCoreAction {
  if (!isHex(data, { strict: true })) return { ok: false, error: 'not a hex string', version: null, actionId: null, raw: data };
  if (size(data) < 4) return { ok: false, error: `too short: ${size(data)} bytes (need >= 4)`, version: null, actionId: null, raw: data };
  const version = Number.parseInt(data.slice(2, 4), 16);
  const actionId = Number.parseInt(data.slice(4, 10), 16);
  if (version !== CORE_ACTION_VERSION) return { ok: false, error: `unsupported encoding version ${version}`, version, actionId, raw: data };
  const spec = CORE_ACTION_SPECS[actionId as CoreActionId];
  if (!spec) return { ok: false, error: `unknown action id ${actionId}`, version, actionId, raw: data };
  const payload = sliceHex(data, 4);
  let values: readonly unknown[];
  try {
    values = decodeAbiParameters(spec.params, payload);
  } catch (e) {
    return { ok: false, error: `payload does not decode as ${spec.name}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`, version, actionId, raw: data };
  }
  const args: Record<string, unknown> = {};
  spec.params.forEach((p, i) => {
    args[p.name as string] = values[i];
  });
  const fields: DecodedField[] = spec.params.map((p, i) => ({
    name: p.name as string,
    type: p.type,
    value: values[i],
    display: displayField(actionId as CoreActionId, p.name as string, values[i], args, tokens),
  }));
  return {
    ok: true,
    version,
    actionId: actionId as CoreActionId,
    name: spec.name,
    label: spec.label,
    args,
    fields,
    summary: summarize(actionId as CoreActionId, spec.label, fields),
    payload,
  };
}
