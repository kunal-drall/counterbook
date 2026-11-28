import { explorer, type NetworkConfig } from "@counterbook/sdk";
import type { Address, Hex } from "viem";

/** HyperEVM transaction link, or null where no explorer is verified (testnet). */
export function explorerTxUrl(net: NetworkConfig, hash: string): string | null {
  return explorer.txUrl(hash as Hex, net.chainId);
}

/** HyperEVM address link, or null where no explorer is verified (testnet). */
export function explorerAddressUrl(net: NetworkConfig, address: string): string | null {
  return explorer.addressUrl(address as Address, net.chainId);
}

/** HyperCore explorer page for an address (the CoreAgent's Core account). */
export function coreAddressUrl(net: NetworkConfig, address: string): string {
  return explorer.coreAddressUrl(address as Address, net.chainId);
}

/** HyperCore L1 transaction link (fills). */
export function coreTxUrl(net: NetworkConfig, hash: string): string {
  return explorer.coreTxUrl(hash, net.chainId);
}

/** Relative: served directly on localhost and previews; the app host redirects /docs to counterbook.xyz/docs. */
export const DOCS_URL = "/docs";
