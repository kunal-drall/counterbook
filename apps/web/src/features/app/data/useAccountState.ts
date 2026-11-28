"use client";

import { erc20Abi, zeroAddress, type Address } from "viem";
import { useBalance, useReadContracts } from "wagmi";
import { counterbookVaultAbi } from "@counterbook/sdk";
import { useDocumentVisible } from "../lib/hooks";
import { useNetwork } from "../state/network";

/**
 * The connected wallet's balances on the terminal's network: native HYPE, USDC, and once deployed,
 * vault shares, USDC allowance to the vault and any open claim.
 */
export function useAccountState(address: Address | undefined) {
  const { chainId, net } = useNetwork();
  const visible = useDocumentVisible();
  const dep = net.deployment;
  const usdc = net.mandate.quote.address;
  const enabled = !!address;
  const refetchInterval = visible ? 4_000 : false;

  const native = useBalance({ address, chainId, query: { enabled, refetchInterval } });

  const usdcRead = useReadContracts({
    allowFailure: true,
    contracts: [{ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [address ?? zeroAddress], chainId }],
    query: { enabled, refetchInterval },
  });

  const vaultAddr = dep?.vault ?? zeroAddress;
  const vaultReads = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: usdc, abi: erc20Abi, functionName: "allowance", args: [address ?? zeroAddress, vaultAddr], chainId },
      { address: vaultAddr, abi: erc20Abi, functionName: "balanceOf", args: [address ?? zeroAddress], chainId },
      { address: vaultAddr, abi: counterbookVaultAbi, functionName: "claimOf", args: [address ?? zeroAddress], chainId },
    ],
    query: { enabled: enabled && !!dep, refetchInterval },
  });

  const okAt = <T,>(rows: readonly { status: string; result?: unknown }[] | undefined, i: number): T | undefined => {
    const x = rows?.[i];
    return x && x.status === "success" ? (x.result as T) : undefined;
  };
  const claim = okAt<readonly [bigint, bigint, boolean]>(vaultReads.data, 2);

  return {
    hype: native.data?.value,
    usdc: okAt<bigint>(usdcRead.data, 0),
    allowance: dep ? okAt<bigint>(vaultReads.data, 0) : undefined,
    shares: dep ? okAt<bigint>(vaultReads.data, 1) : undefined,
    claim: claim ? { amount0: claim[0], amount1: claim[1], ready: claim[2] } : undefined,
    isLoading: native.isPending || usdcRead.isPending,
    error: native.error ?? usdcRead.error ?? vaultReads.error,
    refetch: async () => {
      await Promise.all([native.refetch(), usdcRead.refetch(), vaultReads.refetch()]);
    },
  };
}
