"use client";

import { useSyncExternalStore } from "react";

/**
 * Where per-block reads come from:
 *  - "server": /api/snapshot, a one-second cache shared by every viewer (protects the public RPC)
 *  - "browser": this browser calls the HyperEVM RPC itself (same bytes, no intermediary)
 * Stored per viewer as a convenience; the default is "server".
 */
export type ReadPath = "server" | "browser";

const KEY = "cb.readPath";
const listeners = new Set<() => void>();
let current: ReadPath | null = null;

function load(): ReadPath {
  if (current) return current;
  try {
    const v = window.localStorage.getItem(KEY);
    current = v === "browser" ? "browser" : "server";
  } catch {
    current = "server";
  }
  return current;
}

export function setReadPath(p: ReadPath) {
  current = p;
  try {
    window.localStorage.setItem(KEY, p);
  } catch {
    /* private mode: keep it in memory */
  }
  listeners.forEach((l) => l());
}

export function useReadPath(): ReadPath {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    load,
    () => "server",
  );
}
