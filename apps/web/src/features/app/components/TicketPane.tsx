"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { erc20Abi, type Hex } from "viem";
import { useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { counterbookVaultAbi } from "@counterbook/sdk";
import { describeError } from "../lib/errors";
import { fmtNum, fmtUnits, parseAmount, shortHex, unitsToNumber } from "../lib/format";
import { explorerTxUrl } from "../lib/links";
import { NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import { useAccountState } from "../data/useAccountState";
import type { VaultView } from "../data/vaultView";
import { AmountField, Button, Note, Pane, Tabs, TabPanel, cx, type TabItem } from "./ui";
import { ConnectButton, SwitchChainButton, useWallet } from "./Wallet";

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
      source={deployed ? `${NETWORK_LABEL[chainId].long}` : "Not deployed"}
      className={className}
      bodyClassName="flex flex-col"
    >
      <Tabs items={MODES} value={mode} onChange={setMode} label="Vault action" idPrefix={`${id}-ticket`} className="border-b border-slate px-1" size="sm" />
      {MODES.map((m) => (
        <TabPanel key={m.key} idPrefix={`${id}-ticket`} tab={m.key} active={mode === m.key} className="flex flex-col gap-3 p-3">
          {m.key === "deposit" ? <Deposit vault={vault} /> : m.key === "redeem" ? <Redeem vault={vault} /> : <Claim />}
        </TabPanel>
      ))}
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
  if (kind !== "claim" && vault.inTransit)
    return "Funds are moving between HyperEVM and HyperCore. Deposits and redemptions resume when the transfer lands, usually within a few blocks.";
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

function TxStatus({ hash, confirmed, error, doneText }: { hash?: Hex; confirmed: boolean; error: unknown; doneText: string }) {
  const { net } = useNetwork();
  const url = hash ? explorerTxUrl(net, hash) : null;
  if (!hash && !error) return null;
  return (
    <div role="status" aria-live="polite" className="text-[12.5px] leading-[1.5]">
      {error ? <p className="text-oxide-bright">{describeError(error)}</p> : null}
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
  if (!w.connected) {
    return (
      <div className="flex flex-col gap-1.5">
        <ConnectButton />
        <p className="text-[12px] text-steel">Connect a wallet to see your balances and send transactions.</p>
      </div>
    );
  }
  if (!w.onRightChain) return <SwitchChainButton />;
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
  const [slip, setSlip] = useState<number>(50);
  const ids = useId();

  const amt0 = parseAmount(a0, base.evmDecimals);
  const amt1 = parseAmount(a1, quote.evmDecimals);
  const bad0 = a0 !== "" && amt0 == null;
  const bad1 = a1 !== "" && amt1 == null;
  const over0 = amt0 != null && acct.hype != null && amt0 > acct.hype;
  const over1 = amt1 != null && acct.usdc != null && amt1 > acct.usdc;
  const any = (amt0 ?? 0n) > 0n || (amt1 ?? 0n) > 0n;

  const guard = guardFor(vault, "deposit");

  const preview = useReadContract({
    address: dep?.vault,
    abi: counterbookVaultAbi,
    functionName: "previewDeposit",
    args: [amt0 ?? 0n, amt1 ?? 0n],
    chainId: net.chainId,
    query: { enabled: !!dep && any && !bad0 && !bad1, refetchInterval: 4_000 },
  });
  const shares = preview.data as bigint | undefined;
  const minShares = shares != null ? (shares * BigInt(10_000 - slip)) / 10_000n : undefined;

  const needsApproval = !!dep && (amt1 ?? 0n) > 0n && (acct.allowance ?? 0n) < (amt1 ?? 0n);

  const approve = useWriteContract();
  const approveRcpt = useWaitForTransactionReceipt({ hash: approve.data, chainId: net.chainId });
  const deposit = useWriteContract();
  const depositRcpt = useWaitForTransactionReceipt({ hash: deposit.data, chainId: net.chainId });

  useEffect(() => {
    if (approveRcpt.isSuccess || depositRcpt.isSuccess) void acct.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approveRcpt.isSuccess, depositRcpt.isSuccess]);

  const valueQuote =
    vault?.price != null ? unitsToNumber(amt0 ?? 0n, base.evmDecimals) * vault.price + unitsToNumber(amt1 ?? 0n, quote.evmDecimals) : null;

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

  return (
    <>
      <AmountField
        id={`${ids}-d0`}
        label={`${base.symbol} (native)`}
        unit={base.symbol}
        value={a0}
        onChange={setA0}
        invalid={bad0 || over0}
        hint={acct.hype != null ? `Wallet ${fmtUnits(acct.hype, 18, 4)}` : undefined}
        onMax={acct.hype != null ? () => setA0(fmtPlain(acct.hype! > GAS_RESERVE_WEI ? acct.hype! - GAS_RESERVE_WEI : 0n, 18, 6)) : undefined}
        maxLabel="Max"
        describedBy={inputError ? `${ids}-err` : undefined}
      />
      <AmountField
        id={`${ids}-d1`}
        label={quote.symbol}
        unit={quote.symbol}
        value={a1}
        onChange={setA1}
        invalid={bad1 || over1}
        hint={acct.usdc != null ? `Wallet ${fmtUnits(acct.usdc, quote.evmDecimals, 2)}` : undefined}
        onMax={acct.usdc != null ? () => setA1(fmtPlain(acct.usdc!, quote.evmDecimals, quote.evmDecimals)) : undefined}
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
        <PreviewRow label="Shares, previewDeposit">
          {preview.isFetching && shares == null ? "Reading…" : shares != null ? fmtUnits(shares, SHARE_DECIMALS, 4) : ""}
        </PreviewRow>
        <PreviewRow label={`Minimum shares at ${(slip / 100).toFixed(1)}%`}>{minShares != null ? fmtUnits(minShares, SHARE_DECIMALS, 4) : ""}</PreviewRow>
      </dl>
      {preview.error ? <p className="text-[12px] text-oxide-bright">{describeError(preview.error)}</p> : null}

      <ActionGate>
        {guard ? (
          <Note tone="warn">{guard}</Note>
        ) : needsApproval ? (
          <Button
            variant="primary"
            className="w-full"
            disabled={!!busy || !!inputError}
            onClick={() => approve.mutate({ address: quote.address, abi: erc20Abi, functionName: "approve", args: [dep.vault, amt1 ?? 0n], chainId: net.chainId })}
          >
            {approve.isPending ? "Confirm in your wallet…" : approve.data && approveRcpt.isLoading ? "Approving…" : `Approve ${fmtUnits(amt1 ?? 0n, quote.evmDecimals, 2)} ${quote.symbol}`}
          </Button>
        ) : (
          <Button
            variant="primary"
            className="w-full"
            disabled={!any || !!busy || !!inputError || minShares == null}
            onClick={() =>
              deposit.mutate({
                address: dep.vault,
                abi: counterbookVaultAbi,
                functionName: "deposit",
                args: [amt0 ?? 0n, amt1 ?? 0n, minShares ?? 0n, w.address!],
                value: amt0 ?? 0n,
                chainId: net.chainId,
              })
            }
          >
            {deposit.isPending ? "Confirm in your wallet…" : deposit.data && depositRcpt.isLoading ? "Depositing…" : "Deposit"}
          </Button>
        )}
      </ActionGate>
      <TxStatus hash={approve.data} confirmed={approveRcpt.isSuccess} error={approve.error ?? approveRcpt.error} doneText={`Approved ${quote.symbol}.`} />
      <TxStatus hash={deposit.data} confirmed={depositRcpt.isSuccess} error={deposit.error ?? depositRcpt.error} doneText="Deposited." />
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

  // Estimate only: the contract computes exact amounts from the position at execution.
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

  const min0 = est ? toUnits(est.now0 * (1 - slip / 10_000), base.evmDecimals) : undefined;
  const min1 = est ? toUnits(est.now1 * (1 - slip / 10_000), quote.evmDecimals) : undefined;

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
        <PreviewRow label="Paid now, estimate">
          {est ? `${fmtNum(est.now0, 4)} ${base.symbol} + ${fmtNum(est.now1, 2)} ${quote.symbol}` : ""}
        </PreviewRow>
        <PreviewRow label="Claim on the book leg">
          {est ? `${fmtNum(est.claim0, 4)} ${base.symbol} + ${fmtNum(est.claim1, 2)} ${quote.symbol}` : ""}
        </PreviewRow>
      </dl>
      <p className="text-[12px] leading-[1.5] text-steel">Estimated from vault.nav(); the contract computes exact amounts and enforces your minimums.</p>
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
  useEffect(() => {
    if (rcpt.isSuccess) void acct.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rcpt.isSuccess]);

  if (!dep) return <NotDeployedNote action="Claiming" />;

  const c = acct.claim;
  const has = !!c && (c.amount0 > 0n || c.amount1 > 0n);

  return (
    <>
      <p className="text-[12.5px] leading-[1.5] text-steel">
        A claim is your share of the book leg from a redemption. It becomes claimable after a sweep brings those funds from HyperCore to
        HyperEVM.
      </p>
      <ActionGate>
        {!c ? (
          <p className="text-[12.5px] text-steel">Reading your claim…</p>
        ) : !has ? (
          <p className="text-[12.5px] text-steel">No open claim for this wallet.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <dl className="flex flex-col border-y border-slate py-1.5">
              <PreviewRow label={base.symbol}>{fmtUnits(c.amount0, base.evmDecimals, 6)}</PreviewRow>
              <PreviewRow label={quote.symbol}>{fmtUnits(c.amount1, quote.evmDecimals, 2)}</PreviewRow>
              <PreviewRow label="Status">{c.ready ? "Ready" : "Waiting for the next sweep"}</PreviewRow>
            </dl>
            <Button
              variant="primary"
              className="w-full"
              disabled={!c.ready || claim.isPending || (!!claim.data && rcpt.isLoading)}
              onClick={() => claim.mutate({ address: dep.vault, abi: counterbookVaultAbi, functionName: "claim", args: [w.address!], chainId: net.chainId })}
            >
              {claim.isPending ? "Confirm in your wallet…" : claim.data && rcpt.isLoading ? "Claiming…" : "Claim"}
            </Button>
          </div>
        )}
      </ActionGate>
      <TxStatus hash={claim.data} confirmed={rcpt.isSuccess} error={claim.error ?? rcpt.error} doneText="Claimed." />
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

/** Base units to a plain decimal string for an input (no grouping), truncated. */
function fmtPlain(v: bigint, decimals: number, shown: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = (v % base).toString().padStart(decimals, "0").slice(0, shown).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

function toUnits(n: number, decimals: number): bigint {
  if (!Number.isFinite(n) || n <= 0) return 0n;
  // Round down so the minimum never exceeds what the estimate supports.
  const d = Math.min(decimals, 12);
  const floored = Math.floor(n * 10 ** d) / 10 ** d;
  return parseAmount(floored.toFixed(d), decimals) ?? 0n;
}
