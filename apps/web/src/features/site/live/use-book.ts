"use client";

import { useSyncExternalStore } from "react";
import { getBookSnapshot, getServerBookSnapshot, subscribeBook, type BookSnapshot } from "./book-store";

const noop = () => () => {};

/** Live HyperCore HYPE/USDC book. Pass `enabled = false` to skip the subscription. */
export function useBook(enabled = true): BookSnapshot {
  return useSyncExternalStore(enabled ? subscribeBook : noop, enabled ? getBookSnapshot : getServerBookSnapshot, getServerBookSnapshot);
}
