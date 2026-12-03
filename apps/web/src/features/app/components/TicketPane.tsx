"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { erc20Abi, zeroAddress, type Hex } from "viem";
import { useBalance, useReadContract, useReadContracts, useSimulateContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { counterbookVaultAbi } from "@counterbook/sdk";
import { describeError, type ErrorContext } from "../lib/errors";
import { fmtNum, fmtUnits, parseAmount, shortHex, unitsToNumber } from "../lib/format";
import { explorerTxUrl } from "../lib/links";
import { DEVNET_HOSTED, NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import { useAccountState } from "../data/useAccountState";
import type { VaultView } from "../data/vaultView";
import { AmountField, Button, Note, Pane, Tabs, TabPanel, cx, type TabItem } from "./ui";
import { ConnectButton, SwitchChainButton, useDevnetWalletCheck, useWallet } from "./Wallet";

type Mode = "deposit" | "redeem" | "claim";
const MODES: readonly TabItem<Mode>[] = [
  { key: "deposit", label: "Deposit" },
  { key: "redeem", label: "Redeem" },
  { key: "claim", label: "Claim" },
];

const SLIPPAGE_OPTIONS = [10, 50, 100] as const; // bp
/** Native HYPE kept back for gas when using Max. */
const GAS_RESERVE_WEI = 20_000_000_000_000_000n; // 0.02 HYPE
const SHARE_DECIMALS = 18;

export function TicketPane({ vault, className }: { vault: VaultView | null; className?: string }) {
  const [mode, setMode] = useState<Mode>("deposit");
  const { net, chainId } = useNetwork();
  const deployed = !!net.deployment;
  const id = useId();

  return (
    <Pane
      title="Your position"
      source={deployed ? (net.localDevnet ? (DEVNET_HOSTED ? "Hosted devnet" : "Local devnet") : `${NETWORK_LABEL[chainId].long}`) : "Not deployed"}
      className={className}
      // The desktop layout fixes pane heights; the form scrolls inside its pane instead of spilling over the next one.
      bodyClassName="pane-scroll flex flex-col"
    >
      {DEVNET_HOSTED ? (
        <div className="p-3">
          <Note tone="neutral" title="Deposit, redeem and claim">
            This hosted devnet is read-only. Run <code className="font-mono text-[11px] text-fog">pnpm devnet</code> locally to try deposits.
          </Note>
        </div>
      ) : (
        <>
          <Tabs items={MODES} value={mode} onChange={setMode} label="Vault action" idPrefix={`${id}-ticket`} className="border-b border-slate px-1" size="sm" />
          {MODES.map((m) => (
            <TabPanel key={m.key} idPrefix={`${id}-ticket`} tab={m.key} active={mode === m.key} className="flex flex-col gap-3 p-3">
              {m.key === "deposit" ? <Deposit vault={vault} /> : m.key === "redeem" ? <Redeem vault={vault} /> : <Claim />}
            </TabPanel>
          ))}
        </>
      )}
    </Pane>
  );
}

/* ------------------------------------------------------------------ shared pieces */

function WalletBalances() {
  const w = useWallet();
  const { net } = useNetwork();
  const acct = useAccountState(w.address);
  if (!w.connected) return null;
  return (
    <div className="flex items-baseline justify-between gap-2 border-t border-slate pt-2">
      <span className="type-label">Wallet on this network</span>
      <span className="type-dense num text-fog">
        {acct.hype != null ? fmtUnits(acct.hype, 18, 4) : ""} {net.mandate.base.symbol}
        <span className="mx-1.5 text-slate">|</span>
        {acct.usdc != null ? fmtUnits(acct.usdc, net.mandate.quote.evmDecimals, 2) : ""} {net.mandate.quote.symbol}
      </span>
    </div>
  );
}

function NotDeployedNote({ action }: { action: string }) {
  const { chainId } = useNetwork();
  return (
    <Note tone="transit" title={`${action} opens once the vault is deployed`}>
      The vault, hook and CoreAgent are not live on {NETWORK_LABEL[chainId].long} yet. When they are, this form previews your shares
      from <code className="font-mono text-[11px] text-fog">previewDeposit</code> and sends the transaction from your wallet.
    </Note>
  );
}

/** Blocks the action and says why, in the order a user would hit them. */
function guardFor(vault: VaultView | null, kind: Mode): string | null {
  if (!vault) return "Reading the vault…";
  if (kind === "deposit" && vault.depositsPaused) return "Deposits are paused by the curator. Redemptions stay open.";
  // Only deposits wait for a sweep's transfer; redemptions are pro rata per bucket and go through.
  if (kind === "deposit" && vault.inTransit)
    return "Funds are moving between HyperEVM and HyperCore. Deposits resume when the transfer lands, usually within a few blocks. Redemptions stay open.";
  if (kind !== "claim" && !vault.ok)
    return "The HyperCore book is dislocated from the perp oracle or a read failed, so the vault is not accepting deposits or redemptions this block.";
  return null;
}

function Slippage({ value, onChange }: { value: number; onChange: (bp: number) => void }) {
  return (
    <fieldset className="flex items-center justify-between gap-2">
      <legend className="type-label float-left">Slippage tolerance</legend>
      <div className="flex">
        {SLIPPAGE_OPTIONS.map((bp) => (
          <label
            key={bp}
            className={cx(
              "num flex h-7 cursor-pointer items-center border border-slate px-2 text-[12px] [font-stretch:87.5%] first:rounded-l-[2px] last:rounded-r-[2px] [&+&]:border-l-0 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-paper",
              value === bp ? "bg-slate font-semibold text-fog" : "font-medium text-steel hover:text-fog",
            )}
          >
            <input type="radio" name="slippage" value={bp} checked={value === bp} onChange={() => onChange(bp)} className="sr-only" />
            {(bp / 100).toFixed(1)}%
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function TxStatus({
  hash,
  confirmed,
  error,
  doneText,
  context,
}: {
  hash?: Hex;
  confirmed: boolean;
  error: unknown;
  doneText: string;
  context?: ErrorContext;
}) {
  const { net } = useNetwork();
  const url = hash ? explorerTxUrl(net, hash) : null;
  if (!hash && !error) return null;
  return (
    <div role="status" aria-live="polite" className="text-[12.5px] leading-[1.5]">
      {error ? <p className="text-oxide-bright">{describeError(error, context)}</p> : null}
      {hash ? (
        <p className={confirmed ? "text-patina-bright" : "text-transit"}>
          {confirmed ? doneText : "Submitted. Waiting for the block…"}{" "}
          {url ? (
            <a href={url} target="_blank" rel="noreferrer noopener" className="font-mono text-[11.5px] text-fog underline decoration-slate underline-offset-2">
              {shortHex(hash, 8, 6)}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : (
            <span className="font-mono text-[11.5px] text-fog" translate="no">
              {shortHex(hash, 8, 6)}
            </span>
          )}
        </p>
      ) : null}
    </div>
  );
}

function ActionGate({ children }: { children: React.ReactNode }) {
  const w = useWallet();
  const { net } = useNetwork();
  const devnetCheck = useDevnetWalletCheck();
  if (!w.connected) {
    return (
      <div className="flex flex-col gap-1.5">
        <ConnectButton />
        <p className="text-[12px] text-steel">Connect a wallet to see your balances and send transactions.</p>
      </div>
    );
  }
  if (!w.onRightChain) return <SwitchChainButton />;
  if (devnetCheck === "checking") return <p className="text-[12.5px] text-steel">Checking that your wallet is connected to the local devnet…</p>;
  if (devnetCheck === "mismatch") {
    return (
      <Note tone="error" title="Your wallet is not on this local devnet">
        It reports chain {net.chainId}, but its RPC has a different chain history and no vault at this address, so a transaction would
        go to another network (HyperEVM mainnet uses the same chain id). Writes are blocked. Point the wallet&rsquo;s chain {net.chainId}{" "}
        RPC at <span className="font-mono text-[11px]">{net.chain.rpcUrls.default.http[0]}</span>, ideally in a separate browser profile.
      </Note>
    );
  }
  return <>{children}</>;
}

/* ------------------------------------------------------------------ deposit */

function Deposit({ vault }: { vault: VaultView | null }) {
  const { net } = useNetwork();
  const dep = net.deployment;
  const w = useWallet();
  const acct = useAccountState(w.address);
  const base = net.mandate.base;
  const quote = net.mandate.quote;
  const [a0, setA0] = useState("");
  const [a1, setA1] = useState("");
  // Deposits are proportional to the vault's net composition, so only one side is typed: the other is paired.
  const [lead, setLead] = useState<"base" | "quote">("base");
  const [slip, setSlip] = useState<number>(50);
  const ids = useId();

  // The first deposit (empty vault) sets the composition: both amounts are free.
  const first = vault != null && (vault.totalSupply ?? 0) === 0;
  const mix =
    vault?.legs && vault.legs.total.base - vault.legs.claims.base > 0 && vault.legs.total.quote - vault.legs.claims.quote > 0
      ? (vault.legs.total.quote - vault.legs.claims.quote) / (vault.legs.total.base - vault.legs.claims.base)
      : null;
  const paired = !first && mix != null;

  const typed0 = parseAmount(a0, base.evmDecimals);
  const typed1 = parseAmount(a1, quote.evmDecimals);
  const bad0 = (!paired || lead === "base") && a0 !== "" && typed0 == null;
  const bad1 = (!paired || lead === "quote") && a1 !== "" && typed1 == null;

  // quoteDeposit arguments. Paired: the typed side exactly, the other side 0.1% above the vault's ratio so
  // the typed side is the limiting one; quoteDeposit then returns the exact amounts the vault takes.
  let q0: bigint | null = typed0;
  let q1: bigint | null = typed1;
  if (paired && lead === "base") q1 = typed0 != null ? floatToUnits(unitsToNumber(typed0, base.evmDecimals) * (mix ?? 0) * 1.001, quote.evmDecimals) : null;
  if (paired && lead === "quote") {
    q0 = typed1 != null && mix ? floatToUnits((unitsToNumber(typed1, quote.evmDecimals) / mix) * 1.001, base.evmDecimals) : null;
  }
  const any = (q0 ?? 0n) > 0n || (q1 ?? 0n) > 0n;
  const guard = guardFor(vault, "deposit");

  const preview = useReadContract({
    address: dep?.vault,
    abi: counterbookVaultAbi,
    functionName: "quoteDeposit",
    args: [q0 ?? 0n, q1 ?? 0n],
    chainId: net.chainId,
    query: { enabled: !!dep && any && !bad0 && !bad1, refetchInterval: 4_000 },
  });
  const quoted = any ? (preview.data as readonly [bigint, bigint, bigint] | undefined) : undefined;
  const shares = quoted?.[0];
  const minShares = shares != null ? (shares * BigInt(10_000 - slip)) / 10_000n : undefined;
  // What the transaction sends: the exact amounts the vault takes (msg.value = HYPE taken; only that USDC is approved and pulled).
  const send0 = paired ? quoted?.[1] : typed0;
  const send1 = paired ? quoted?.[2] : typed1;
  const over0 = send0 != null && acct.hype != null && send0 > acct.hype;
  const over1 = send1 != null && acct.usdc != null && send1 > acct.usdc;
  const derived0 = paired && lead === "quote" ? (quoted ? fmtPlain(quoted[1], base.evmDecimals, 6) : "") : a0;
  const derived1 = paired && lead === "base" ? (quoted ? fmtPlain(quoted[2], quote.evmDecimals, quote.evmDecimals) : "") : a1;

  const needsApproval = !!dep && (send1 ?? 0n) > 0n && (acct.allowance ?? 0n) < (send1 ?? 0n);
  // The paired USDC follows the live book every block, so approve with the slippage tolerance as headroom;
  // otherwise a tiny move right after the approval leaves the allowance short and the button flips back.
  const approveAmount = send1 != null && send1 > 0n ? (send1 * BigInt(10_000 + slip) + 9_999n) / 10_000n : 0n;

  const approve = useWriteContract();
  const approveRcpt = useWaitForTransactionReceipt({ hash: approve.data, chainId: net.chainId });
  const deposit = useWriteContract();
  const depositRcpt = useWaitForTransactionReceipt({ hash: deposit.data, chainId: net.chainId });

  useEffect(() => {
    if (approveRcpt.isSuccess || depositRcpt.isSuccess) void acct.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approveRcpt.isSuccess, depositRcpt.isSuccess]);

  const used0 = quoted ? quoted[1] : (send0 ?? 0n);
  const used1 = quoted ? quoted[2] : (send1 ?? 0n);
  const valueQuote = vault?.price != null ? unitsToNumber(used0, base.evmDecimals) * vault.price + unitsToNumber(used1, quote.evmDecimals) : null;
  const unused0 = !paired && quoted && typed0 != null && typed0 > quoted[1] ? typed0 - quoted[1] : 0n;
  const unused1 = !paired && quoted && typed1 != null && typed1 > quoted[2] ? typed1 - quoted[2] : 0n;

  if (!dep) {
    return (
      <>
        <NotDeployedNote action="Depositing" />
        <AmountField id={`${ids}-d0`} label={`${base.symbol} (native)`} unit={base.symbol} value="" onChange={() => {}} disabled />
        <AmountField id={`${ids}-d1`} label={quote.symbol} unit={quote.symbol} value="" onChange={() => {}} disabled />
        <WalletBalances />
      </>
    );
  }

  const busy = approve.isPending || deposit.isPending || (approve.data && approveRcpt.isLoading) || (deposit.data && depositRcpt.isLoading);
  const inputError = bad0 || bad1 ? "Enter a number, like 1.5." : over0 ? `More ${base.symbol} than your wallet holds.` : over1 ? `More ${quote.symbol} than your wallet holds.` : null;
  const set0 = (v: string) => {
    setA0(v);
    setLead("base");
  };
  const set1 = (v: string) => {
    setA1(v);
    setLead("quote");
  };

  return (
    <>
      <p className="text-[12px] leading-[1.5] text-steel">
        {first
          ? "The first deposit sets the vault's mix: enter any amounts of both."
          : paired
            ? `Deposits match the vault's current mix (about ${fmtNum(mix, 2)} ${quote.symbol} per ${base.symbol}). Type either side; the other is paired.`
            : "The vault holds one token only; the deposit takes what matches it."}
      </p>
      <AmountField
        id={`${ids}-d0`}
        label={`${base.symbol} (native)`}
        unit={base.symbol}
        value={derived0}
        onChange={set0}
        invalid={bad0 || over0}
        hint={acct.hype != null ? `Wallet ${fmtUnits(acct.hype, 18, 4)}` : undefined}
        onMax={acct.hype != null ? () => set0(fmtPlain(acct.hype! > GAS_RESERVE_WEI ? acct.hype! - GAS_RESERVE_WEI : 0n, 18, 6)) : undefined}
        maxLabel="Max"
        describedBy={inputError ? `${ids}-err` : undefined}
      />
      <AmountField
        id={`${ids}-d1`}
        label={quote.symbol}
        unit={quote.symbol}
        value={derived1}
        onChange={set1}
        invalid={bad1 || over1}
        hint={acct.usdc != null ? `Wallet ${fmtUnits(acct.usdc, quote.evmDecimals, 2)}` : undefined}
        onMax={acct.usdc != null ? () => set1(fmtPlain(acct.usdc!, quote.evmDecimals, quote.evmDecimals)) : undefined}
        describedBy={inputError ? `${ids}-err` : undefined}
      />
      {inputError ? (
        <p id={`${ids}-err`} role="alert" className="text-[12px] text-oxide-bright">
          {inputError}
        </p>
      ) : null}
      <Slippage value={slip} onChange={setSlip} />

      <dl className="flex flex-col border-y border-slate py-1.5">
        <PreviewRow label="Value at the book mid">{valueQuote != null && any ? `${fmtNum(valueQuote, 2)} ${quote.symbol}` : ""}</PreviewRow>
        <PreviewRow label="Shares, quoteDeposit">
          {preview.isFetching && shares == null ? "Reading…" : shares != null ? fmtUnits(shares, SHARE_DECIMALS, 4) : ""}
        </PreviewRow>
        {quoted ? (
          <PreviewRow label="The vault takes">
            {`${fmtUnits(quoted[1], base.evmDecimals, 4)} ${base.symbol} + ${fmtUnits(quoted[2], quote.evmDecimals, 2)} ${quote.symbol}`}
          </PreviewRow>
        ) : null}
        {unused0 > 0n || unused1 > 0n ? (
          <PreviewRow label="Not used">
            {[unused0 > 0n ? `${fmtUnits(unused0, base.evmDecimals, 4)} ${base.symbol}` : null, unused1 > 0n ? `${fmtUnits(unused1, quote.evmDecimals, 2)} ${quote.symbol}` : null]
              .filter(Boolean)
              .join(" + ")}
          </PreviewRow>
        ) : null}
        <PreviewRow label={`Minimum shares at ${(slip / 100).toFixed(1)}%`}>{minShares != null ? fmtUnits(minShares, SHARE_DECIMALS, 4) : ""}</PreviewRow>
      </dl>
      {preview.error ? <p className="text-[12px] text-oxide-bright">{describeError(preview.error, "deposit")}</p> : null}

      <ActionGate>
        {guard ? (
          <Note tone="warn">{guard}</Note>
        ) : needsApproval ? (
          <Button
            variant="primary"
            className="w-full"
            disabled={!!busy || !!inputError}
            onClick={() => approve.mutate({ address: quote.address, abi: erc20Abi, functionName: "approve", args: [dep.vault, approveAmount], chainId: net.chainId })}
          >
            {approve.isPending ? "Confirm in your wallet…" : approve.data && approveRcpt.isLoading ? "Approving…" : `Approve ${fmtUnits(approveAmount, quote.evmDecimals, 2)} ${quote.symbol}`}
          </Button>
        ) : (
          <Button
            variant="primary"
            className="w-full"
            disabled={!any || !!busy || !!inputError || minShares == null || send0 == null || send1 == null}
            onClick={() =>
              deposit.mutate({
                address: dep.vault,
                abi: counterbookVaultAbi,
                functionName: "deposit",
                args: [send0 ?? 0n, send1 ?? 0n, minShares ?? 0n, w.address!],
                value: send0 ?? 0n,
                chainId: net.chainId,
              })
            }
          >
            {deposit.isPending ? "Confirm in your wallet…" : deposit.data && depositRcpt.isLoading ? "Depositing…" : "Deposit"}
          </Button>
        )}
      </ActionGate>
      <TxStatus hash={approve.data} confirmed={approveRcpt.isSuccess} error={approve.error ?? approveRcpt.error} doneText={`Approved ${quote.symbol}.`} />
      <TxStatus hash={deposit.data} confirmed={depositRcpt.isSuccess} error={deposit.error ?? depositRcpt.error} doneText="Deposited." context="deposit" />
      <WalletBalances />
    </>
  );
}

/* ------------------------------------------------------------------ redeem */

function Redeem({ vault }: { vault: VaultView | null }) {
  const { net } = useNetwork();
  const dep = net.deployment;
  const w = useWallet();
  const acct = useAccountState(w.address);
  const base = net.mandate.base;
  const quote = net.mandate.quote;
  const [s, setS] = useState("");
  const [slip, setSlip] = useState<number>(50);
  const ids = useId();
  const guard = guardFor(vault, "redeem");

  const shares = parseAmount(s, SHARE_DECIMALS);
  const bad = s !== "" && shares == null;
  const over = shares != null && acct.shares != null && shares > acct.shares;

  // Before a wallet is connected: an estimate from vault.nav() (legs valued at the book mid).
  const est = useMemo(() => {
    if (!vault?.legs || !vault.totalSupply || shares == null || shares === 0n) return null;
    const f = unitsToNumber(shares, SHARE_DECIMALS) / vault.totalSupply;
    const L = vault.legs;
    return {
      now0: f * (L.pool.base + L.evm.base),
      now1: f * (L.pool.quote + L.evm.quote),
      claim0: f * L.core.base,
      claim1: f * L.core.quote,
    };
  }, [vault, shares]);

  // The minimums come from the exact amounts: redeem() simulated (eth_call) from the wallet on the latest
  // block. The position is removed at the pool price, not the book mid nav() values it at, and claims
  // already outstanding change the idle and book-leg split; a 2 bp pool-to-book gap moves a ±4% range's
  // legs by about 0.5%, so minimums derived from nav() would trip the default slippage tolerance.
  const sim = useSimulateContract({
    address: dep?.vault,
    abi: counterbookVaultAbi,
    functionName: "redeem",
    args: [shares ?? 0n, 0n, 0n, w.address ?? zeroAddress],
    account: w.address,
    chainId: net.chainId,
    query: { enabled: !!dep && !!w.address && w.onRightChain && shares != null && shares > 0n && !over && !guard, refetchInterval: 4_000 },
  });
  const exact = sim.data?.result as readonly [bigint, bigint, bigint, bigint] | undefined;
  const min0 = exact ? (exact[0] * BigInt(10_000 - slip)) / 10_000n : undefined;
  const min1 = exact ? (exact[1] * BigInt(10_000 - slip)) / 10_000n : undefined;

  const redeem = useWriteContract();
  const rcpt = useWaitForTransactionReceipt({ hash: redeem.data, chainId: net.chainId });
  useEffect(() => {
    if (rcpt.isSuccess) void acct.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rcpt.isSuccess]);

  if (!dep) {
    return (
      <>
        <NotDeployedNote action="Redeeming" />
        <p className="text-[12.5px] leading-[1.5] text-steel">
          Redeeming pays your share of the pool leg and idle funds at once. Your share of the book leg becomes a claim, paid after the
          next sweep brings it from HyperCore.
        </p>
      </>
    );
  }

  const busy = redeem.isPending || (redeem.data && rcpt.isLoading);
  const inputError = bad ? "Enter a number, like 1.5." : over ? "More shares than your wallet holds." : null;

  return (
    <>
      <AmountField
        id={`${ids}-r`}
        label="Shares"
        unit="Shares"
        value={s}
        onChange={setS}
        invalid={bad || over}
        hint={acct.shares != null ? `Wallet ${fmtUnits(acct.shares, SHARE_DECIMALS, 4)}` : undefined}
        onMax={acct.shares != null ? () => setS(fmtPlain(acct.shares!, SHARE_DECIMALS, 8)) : undefined}
      />
      {inputError ? (
        <p role="alert" className="text-[12px] text-oxide-bright">
          {inputError}
        </p>
      ) : null}
      <Slippage value={slip} onChange={setSlip} />
      <dl className="flex flex-col border-y border-slate py-1.5">
        <PreviewRow label={exact ? "Paid now" : "Paid now, estimate"}>
          {exact
            ? `${fmtUnits(exact[0], base.evmDecimals, 4)} ${base.symbol} + ${fmtUnits(exact[1], quote.evmDecimals, 2)} ${quote.symbol}`
            : est
              ? `${fmtNum(est.now0, 4)} ${base.symbol} + ${fmtNum(est.now1, 2)} ${quote.symbol}`
              : ""}
        </PreviewRow>
        <PreviewRow label="Claim on the book leg">
          {exact
            ? `${fmtUnits(exact[2], base.evmDecimals, 4)} ${base.symbol} + ${fmtUnits(exact[3], quote.evmDecimals, 2)} ${quote.symbol}`
            : est
              ? `${fmtNum(est.claim0, 4)} ${base.symbol} + ${fmtNum(est.claim1, 2)} ${quote.symbol}`
              : ""}
        </PreviewRow>
        {exact ? (
          <PreviewRow label={`Minimums at ${(slip / 100).toFixed(1)}%`}>
            {`${fmtUnits(min0 ?? 0n, base.evmDecimals, 4)} ${base.symbol} + ${fmtUnits(min1 ?? 0n, quote.evmDecimals, 2)} ${quote.symbol}`}
          </PreviewRow>
        ) : null}
      </dl>
      {sim.error && shares ? <p className="text-[12px] text-oxide-bright">{describeError(sim.error)}</p> : null}
      <p className="text-[12px] leading-[1.5] text-steel">
        {exact
          ? "Simulated from your wallet on the latest block; the contract enforces your minimums when the transaction lands."
          : "Estimated from vault.nav(). Connect a wallet holding shares for the exact amounts."}
      </p>
      <ActionGate>
        {guard ? (
          <Note tone="warn">{guard}</Note>
        ) : (
          <Button
            variant="primary"
            className="w-full"
            disabled={!shares || !!busy || !!inputError || min0 == null || min1 == null}
            onClick={() =>
              redeem.mutate({
                address: dep.vault,
                abi: counterbookVaultAbi,
                functionName: "redeem",
                args: [shares ?? 0n, min0 ?? 0n, min1 ?? 0n, w.address!],
                chainId: net.chainId,
              })
            }
          >
            {redeem.isPending ? "Confirm in your wallet…" : redeem.data && rcpt.isLoading ? "Redeeming…" : "Redeem"}
          </Button>
        )}
      </ActionGate>
      <TxStatus hash={redeem.data} confirmed={rcpt.isSuccess} error={redeem.error ?? rcpt.error} doneText="Redeemed." />
      <WalletBalances />
    </>
  );
}

/* ------------------------------------------------------------------ claim */

function Claim() {
  const { net } = useNetwork();
  const dep = net.deployment;
  const w = useWallet();
  const acct = useAccountState(w.address);
  const base = net.mandate.base;
  const quote = net.mandate.quote;
  const claim = useWriteContract();
  const rcpt = useWaitForTransactionReceipt({ hash: claim.data, chainId: net.chainId });
  // claim() pays per token as far as the EVM balances of the vault and its CoreAgent reach (first come,
  // first served); claimOf().ready means the whole claim is payable now.
  const c = acct.claim;
  const has = !!c && (c.amount0 > 0n || c.amount1 > 0n);
  const reads = { query: { enabled: !!dep && has, refetchInterval: 4_000 }, chainId: net.chainId } as const;
  const vaultHype = useBalance({ address: dep?.vault, ...reads });
  const agentHype = useBalance({ address: dep?.coreAgent, ...reads });
  const usdcBal = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: quote.address, abi: erc20Abi, functionName: "balanceOf", args: [dep?.vault ?? zeroAddress], chainId: net.chainId },
      { address: quote.address, abi: erc20Abi, functionName: "balanceOf", args: [dep?.coreAgent ?? zeroAddress], chainId: net.chainId },
    ],
    query: reads.query,
  });
  useEffect(() => {
    if (rcpt.isSuccess) void acct.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rcpt.isSuccess]);

  if (!dep) return <NotDeployedNote action="Claiming" />;

  const evm0 = vaultHype.data && agentHype.data ? vaultHype.data.value + agentHype.data.value : undefined;
  const u = usdcBal.data;
  const evm1 = u && u[0]?.status === "success" && u[1]?.status === "success" ? (u[0].result as bigint) + (u[1].result as bigint) : undefined;
  const now0 = c && evm0 != null ? (c.amount0 < evm0 ? c.amount0 : evm0) : undefined;
  const now1 = c && evm1 != null ? (c.amount1 < evm1 ? c.amount1 : evm1) : undefined;
  const partial = !!c && !c.ready && ((now0 ?? 0n) > 0n || (now1 ?? 0n) > 0n);

  return (
    <>
      <p className="text-[12.5px] leading-[1.5] text-steel">
        A claim is your share of the book leg from a redemption. It is paid from HyperEVM balances; a sweep brings the rest from HyperCore.
        Claiming pays what is there now, per token, and the remainder stays claimable.
      </p>
      <ActionGate>
        {!c ? (
          <p className="text-[12.5px] text-steel">Reading your claim…</p>
        ) : !has ? (
          <p className="text-[12.5px] text-steel">No open claim for this wallet.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <dl className="flex flex-col border-y border-slate py-1.5">
              <PreviewRow label={`Claim, ${base.symbol}`}>{fmtUnits(c.amount0, base.evmDecimals, 6)}</PreviewRow>
              <PreviewRow label={`Claim, ${quote.symbol}`}>{fmtUnits(c.amount1, quote.evmDecimals, 2)}</PreviewRow>
              {!c.ready && now0 != null && now1 != null ? (
                <PreviewRow label="Payable now">
                  {`${fmtUnits(now0, base.evmDecimals, 6)} ${base.symbol} + ${fmtUnits(now1, quote.evmDecimals, 2)} ${quote.symbol}`}
                </PreviewRow>
              ) : null}
              <PreviewRow label="Status">
                {c.ready ? "Ready: the whole claim is payable" : partial ? "Partly payable now; the rest after the next sweep" : "Waiting for the next sweep"}
              </PreviewRow>
            </dl>
            <Button
              variant="primary"
              className="w-full"
              disabled={!(c.ready || partial) || claim.isPending || (!!claim.data && rcpt.isLoading)}
              onClick={() => claim.mutate({ address: dep.vault, abi: counterbookVaultAbi, functionName: "claim", args: [w.address!], chainId: net.chainId })}
            >
              {claim.isPending ? "Confirm in your wallet…" : claim.data && rcpt.isLoading ? "Claiming…" : c.ready ? "Claim" : "Claim what is payable now"}
            </Button>
          </div>
        )}
      </ActionGate>
      <TxStatus hash={claim.data} confirmed={rcpt.isSuccess} error={claim.error ?? rcpt.error} doneText="Claimed." context="claim" />
    </>
  );
}

/* ------------------------------------------------------------------ helpers */

function PreviewRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[3px]">
      <dt className="type-dense text-steel">{label}</dt>
      <dd className="type-dense num text-right text-fog">{children}</dd>
    </div>
  );
}

/** A positive float to base units, rounded up (display-precision pairing; the contract quote is exact). */
function floatToUnits(n: number, decimals: number): bigint {
  if (!Number.isFinite(n) || n <= 0) return 0n;
  const d = Math.min(decimals, 12);
  return BigInt(Math.ceil(n * 10 ** d)) * 10n ** BigInt(decimals - d);
}

/** Base units to a plain decimal string for an input (no grouping), truncated. */
function fmtPlain(v: bigint, decimals: number, shown: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = (v % base).toString().padStart(decimals, "0").slice(0, shown).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
