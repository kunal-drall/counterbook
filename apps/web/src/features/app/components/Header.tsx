"use client";

import Link from "next/link";
import { fmtInt, shortHex } from "../lib/format";
import { DOCS_URL, explorerAddressUrl } from "../lib/links";
import { NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import type { SnapshotState } from "../data/useSnapshot";
import { Mark } from "./Mark";
import { NetworkSwitch } from "./NetworkSwitch";
import { LiveDot, cx } from "./ui";
import { ConnectButton } from "./Wallet";

export function Header({ snap }: { snap: SnapshotState }) {
  const { net, chainId, isTestnet } = useNetwork();
  const m = snap.market;
  const dep = net.deployment;
  const liveState = snap.error && !snap.data ? "down" : snap.isStale ? "stale" : "live";
  const vaultUrl = dep ? explorerAddressUrl(net, dep.vault) : null;

  return (
    <header className="relative border-b border-slate">
      {isTestnet ? <div aria-hidden="true" className="hatch absolute inset-x-0 top-0 h-[3px]" /> : null}
      <div className="flex h-11 items-center gap-3 px-3 sm:px-4">
        <Link href="/" className="flex shrink-0 items-center gap-2.5 rounded-[2px]" aria-label="Counterbook terminal home">
          <Mark className="text-brass" />
          <span className="text-[14px] font-semibold tracking-[-0.005em] text-paper [font-stretch:106%]">
            Counterbook
          </span>
        </Link>

        <div className="hidden h-5 w-px bg-slate md:block" aria-hidden="true" />

        <div className="hidden min-w-0 items-baseline gap-2 md:flex">
          <span className="type-label">Mandate</span>
          <span className="text-[13px] font-semibold text-fog [font-stretch:93%]" translate="no">
            {net.mandate.base.symbol}/{net.mandate.quote.symbol}
          </span>
        </div>

        <NetworkSwitch compact />

        <div className="hidden min-w-0 lg:block">
          {dep ? (
            <span className="type-dense flex items-center gap-1.5 text-steel">
              <span className="text-brass-bright">Vault</span>
              {vaultUrl ? (
                <a
                  href={vaultUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="font-mono text-[11.5px] text-fog hover:text-paper"
                  translate="no"
                >
                  {shortHex(dep.vault)}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : (
                <span className="font-mono text-[11.5px] text-fog" translate="no">
                  {shortHex(dep.vault)}
                </span>
              )}
            </span>
          ) : (
            <span
              className="transit-outline inline-flex h-6 items-center rounded-[2px] px-2 text-[12px] font-medium text-transit [font-stretch:87.5%]"
              title="The vault, hook and CoreAgent have not been deployed on this network. Market data below is live."
            >
              Vault not deployed on {NETWORK_LABEL[chainId].short.toLowerCase()}
            </span>
          )}
        </div>

        <div className="flex-1" />

        <div className="hidden items-center gap-3 sm:flex">
          <span className="flex items-center gap-1.5">
            <LiveDot beatKey={m?.blockNumber ?? 0} state={liveState} />
            <span className="type-label">Block</span>
            <span className="num w-[76px] text-[12px] font-medium text-fog [font-stretch:93%]">
              {m && m.blockNumber > 0 ? fmtInt(m.blockNumber) : ""}
            </span>
          </span>
        </div>

        <a
          href={DOCS_URL}
          className={cx("hidden h-8 items-center rounded-[2px] px-2 text-[12.5px] font-medium text-steel hover:text-fog md:flex")}
        >
          Docs
        </a>
        <ConnectButton />
      </div>
    </header>
  );
}
