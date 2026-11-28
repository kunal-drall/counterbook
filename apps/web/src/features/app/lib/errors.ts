import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

/**
 * Plain-words message for a wallet or contract error, with the next step where there is one.
 * Errors say what happened and how to fix it; they don't apologise.
 */
export function describeError(err: unknown): string {
  if (!err) return "";
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) return "Rejected in your wallet. Nothing was sent.";
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name) return revertHint(name);
      if (revert.reason) return `The vault rejected the transaction: ${revert.reason}.`;
    }
    const msg = err.shortMessage || err.message;
    if (/insufficient funds/i.test(msg)) return "Not enough HYPE to pay for gas and the amount. Lower the amount.";
    if (/chain mismatch|does not match the target chain/i.test(msg)) return "Your wallet is on another network. Switch networks and try again.";
    if (/Connector not found|Provider not found/i.test(msg)) return "No browser wallet answered. Unlock your wallet and try again.";
    return firstLine(msg);
  }
  const anyErr = err as { code?: number; message?: string };
  if (anyErr?.code === 4001) return "Rejected in your wallet. Nothing was sent.";
  if (err instanceof Error) return firstLine(err.message);
  return String(err);
}

function firstLine(s: string): string {
  return (s.split("\n")[0] ?? s).trim();
}

/** Custom errors the vault is expected to revert with, translated to the guard the user hit. */
function revertHint(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("paused")) return "Deposits are paused by the curator. Redemptions stay open.";
  if (n.includes("transit")) return "Funds are moving between HyperEVM and HyperCore. Try again once the transfer lands (usually a few blocks).";
  if (n.includes("dislocat") || n.includes("basis") || n.includes("spread")) return "The HyperCore book is dislocated from the perp oracle, so vault actions are paused. Try again when it settles.";
  if (n.includes("gap") || n.includes("price")) return "The pool price is too far from the book. Try again after the next recenter or arbitrage.";
  if (n.includes("slippage") || n.includes("minshares") || n.includes("minout") || n.includes("insufficient")) return "The result moved past your minimum. Raise slippage tolerance or try again.";
  if (n.includes("readfail") || n.includes("read")) return "A HyperCore read failed in the contract. Try again next block.";
  if (n.includes("notready") || n.includes("claim")) return "Your claim isn't ready yet. It becomes claimable after the next sweep brings the funds to HyperEVM.";
  return `The vault rejected the transaction (${name}).`;
}
