/**
 * HyperCore info API / WebSocket response types. Field sets follow the official docs
 * (info endpoint, info endpoint > spot, websocket > subscriptions) and were checked against live
 * mainnet responses on 2026-11-28. Fields seen live but not in the docs are marked optional with
 * "live" in the comment. Numbers that HyperCore sends as strings stay strings (exact decimals).
 */

/** "B" = bid / buy, "A" = ask / sell. */
export type Side = 'A' | 'B';

export interface L2Level {
  px: string;
  sz: string;
  /** Number of orders at this level. */
  n: number;
}

export interface L2Book {
  coin: string;
  time: number;
  /** [bids (best first), asks (best first)], at most 20 levels per side. */
  levels: [L2Level[], L2Level[]];
}

export interface SpotToken {
  name: string;
  szDecimals: number;
  weiDecimals: number;
  index: number;
  tokenId: string;
  isCanonical: boolean;
  /**
   * Linked EVM contract. The docs example shows `null`; live responses carry an object
   * `{ address, evm_extra_wei_decimals }` for linked tokens (USDC's address is the CoreDepositWallet).
   */
  evmContract: { address: string; evm_extra_wei_decimals: number } | null;
  fullName: string | null;
  /** live */
  deployerTradingFeeShare?: string;
}

export interface SpotPair {
  name: string;
  /** [base token index, quote token index]. */
  tokens: [number, number];
  index: number;
  isCanonical: boolean;
}

export interface SpotMeta {
  tokens: SpotToken[];
  universe: SpotPair[];
}

/** `openOrders` row. */
export interface OpenOrder {
  coin: string;
  side: Side;
  limitPx: string;
  sz: string;
  oid: number;
  timestamp: number;
  /** live (not in the docs example) */
  origSz?: string;
  /** live: 16-byte hex client order id, absent/undefined if none. */
  cloid?: string | null;
}

/** `frontendOpenOrders` row; also the inner order of `orderStatus`. */
export interface FrontendOpenOrder {
  coin: string;
  side: Side;
  limitPx: string;
  sz: string;
  oid: number;
  timestamp: number;
  origSz: string;
  orderType: string;
  reduceOnly: boolean;
  isTrigger: boolean;
  isPositionTpsl: boolean;
  triggerCondition: string;
  triggerPx: string;
  /** live */
  children?: unknown[];
  /** live, e.g. "Alo" | "Gtc" | "Ioc" | "FrontendMarket" */
  tif?: string | null;
  /** live */
  cloid?: string | null;
}

export interface UserFill {
  coin: string;
  px: string;
  sz: string;
  side: Side;
  time: number;
  startPosition: string;
  dir: string;
  closedPnl: string;
  /** L1 transaction hash. */
  hash: string;
  oid: number;
  /** true if the order crossed the spread (taker). */
  crossed: boolean;
  /** Total fee incl. builder fee; negative = rebate. */
  fee: string;
  tid: number;
  feeToken: string;
  builderFee?: string;
  liquidation?: { liquidatedUser?: string; markPx: string; method: 'market' | 'backstop' };
  /** live */
  twapId?: number | null;
  /** live: client order id when set */
  cloid?: string | null;
}

/** Order status strings documented for `orderStatus` (also used by `orderUpdates`). */
export type OrderStatusValue =
  | 'open'
  | 'filled'
  | 'canceled'
  | 'triggered'
  | 'rejected'
  | 'marginCanceled'
  | 'vaultWithdrawalCanceled'
  | 'openInterestCapCanceled'
  | 'selfTradeCanceled'
  | 'reduceOnlyCanceled'
  | 'siblingFilledCanceled'
  | 'delistedCanceled'
  | 'liquidatedCanceled'
  | 'scheduledCancel'
  | 'tickRejected'
  | 'minTradeNtlRejected'
  | 'perpMarginRejected'
  | 'reduceOnlyRejected'
  | 'badAloPxRejected'
  | 'iocCancelRejected'
  | 'badTriggerPxRejected'
  | 'marketOrderNoLiquidityRejected'
  | 'positionIncreaseAtOpenInterestCapRejected'
  | 'positionFlipAtOpenInterestCapRejected'
  | 'tooAggressiveAtOpenInterestCapRejected'
  | 'openInterestIncreaseRejected'
  | 'insufficientSpotBalanceRejected'
  | 'oracleRejected'
  | 'perpMaxPositionRejected'
  // Unknown future values stay representable.
  | (string & {});

export type OrderStatusResponse =
  | {
      status: 'order';
      order: { order: FrontendOpenOrder; status: OrderStatusValue; statusTimestamp: number };
    }
  | { status: 'unknownOid' };

export interface SpotBalance {
  coin: string;
  /** Token index (absent for some outcome tokens per docs). */
  token?: number;
  hold: string;
  total: string;
  entryNtl: string;
  /** live (portfolio-margin / borrow-lend accounts) */
  spotHold?: string;
  ltv?: string;
  supplied?: string;
}

export interface SpotClearinghouseState {
  balances: SpotBalance[];
  /** live */
  portfolioMarginEnabled?: boolean;
  [extra: string]: unknown;
}

export type CandleInterval = '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '2h' | '4h' | '8h' | '12h' | '1d' | '3d' | '1w' | '1M';

export interface Candle {
  /** open time, ms */
  t: number;
  /** close time, ms */
  T: number;
  /** coin */
  s: string;
  /** interval */
  i: string;
  o: string;
  c: string;
  h: string;
  l: string;
  /** volume in base units */
  v: string;
  /** number of trades */
  n: number;
}

// ---- WebSocket payloads

export interface WsTrade {
  coin: string;
  side: Side;
  px: string;
  sz: string;
  hash: string;
  time: number;
  tid: number;
  /** [buyer, seller] */
  users: [string, string];
}

export interface WsBbo {
  coin: string;
  time: number;
  bbo: [L2Level | null, L2Level | null];
}

export interface WsBasicOrder {
  coin: string;
  side: Side;
  limitPx: string;
  sz: string;
  oid: number;
  timestamp: number;
  origSz: string;
  cloid?: string;
}

export interface WsOrder {
  order: WsBasicOrder;
  status: OrderStatusValue;
  statusTimestamp: number;
}

export interface WsUserFills {
  isSnapshot?: boolean;
  user: string;
  fills: UserFill[];
}
