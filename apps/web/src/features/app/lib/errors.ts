import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

/**
 * Plain-words message for a wallet or contract error, with the next step where there is one.
 * Errors say what happened and how to fix it; they don't apologise.
 */
/** Which form the error came from, where the same revert means different things. */
export type ErrorContext = "deposit" | "redeem" | "claim";

export function describeError(err: unknown, context?: ErrorContext): string {
  if (!err) return "";
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) return "Rejected in your wallet. Nothing was sent.";
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name === "Slippage" && context === "deposit") return DEPOSIT_SLIPPAGE;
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

/**
 * Custom errors from CounterbookVault, VaultLib (linked), CounterbookHook and CoreAgent, matched by exact
 * name (the SDK ABIs carry these errors so viem can decode them). Each says what happened and what to do.
 */
const REVERT_HINTS: Record<string, string> = {
  DepositsArePaused: "Deposits are paused by the curator. Redemptions stay open.",
  InTransit: "Funds are moving between HyperEVM and HyperCore. Try again once the transfer lands (usually a few blocks).",
  ReadsFailed: "A HyperCore read failed in the contract. Try again next block.",
  BasisTooWide: "The HyperCore spot price is too far from the perp oracle, so vault actions are paused. Try again when it settles.",
  SpreadTooWide: "The HyperCore book spread is wider than the vault allows, so vault actions are paused. Try again when it narrows.",
  GapTooWide: "The pool price is too far from the book. Try again after the next recenter or arbitrage.",
  Slippage: "The result moved past your minimum. Raise slippage tolerance or try again.",
  ClaimNotReady: "Your claim isn't ready yet. It becomes claimable after the next sweep brings the funds to HyperEVM.",
  NoClaim: "This address has no claim to collect.",
  DepositTooSmall: "The deposit is below the vault's minimum. Increase the amount.",
  NativeAmountMismatch: "The HYPE sent doesn't match the amount entered. Enter the amount again.",
  ZeroAmount: "Enter an amount greater than zero.",
  ERC20InsufficientBalance: "Your balance is too low for this amount. Lower the amount.",
  ERC20InsufficientAllowance: "The vault isn't approved to spend this much USDC. Approve and try again.",
  NotCurator: "Only the curator can do this.",
  NoPendingParams: "There is no pending parameter change.",
  ParamsDelayNotElapsed: "The parameter change is still in its waiting period.",
  InvalidParams: "Those parameters are outside the vault's fixed bounds.",
  CrystallizeTooEarly: "The performance fee was settled recently. Try again later.",
  RecenterCooldown: "The position was recentered recently. Try again after the cooldown.",
  NothingToRecenter: "The position is already centred on the book.",
  NothingToSweep: "The book leg is already within its target band; nothing to move.",
  SweepCooldown: "The book leg was rebalanced recently. Try again after the cooldown.",
  TransferFailed: "A token transfer in the transaction failed. Nothing was taken; try again.",
};

/** Deposits are proportional: a one-sided or off-ratio deposit mints too few shares and trips Slippage. */
const DEPOSIT_SLIPPAGE =
  "Deposits take both tokens in the vault's current mix, so a one-sided or off-mix amount mints too few shares. Use the paired amount shown, or raise slippage tolerance if the mix just moved.";

function revertHint(name: string): string {
  return REVERT_HINTS[name] ?? `The vault rejected the transaction (${name}).`;
}
