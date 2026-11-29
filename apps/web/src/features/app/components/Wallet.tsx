"use client";

import { useEffect, useState } from "react";
import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain, type Connector } from "wagmi";
import { getPublicClient } from "../data/clients";
import { describeError } from "../lib/errors";
import { shortHex } from "../lib/format";
import { useMounted } from "../lib/hooks";
import { explorerAddressUrl } from "../lib/links";
import { NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import { Dialog } from "./Dialog";
import { Button, ExternalLink, Note, cx } from "./ui";

/** Wallet connection state relative to the network the terminal is showing. */
export function useWallet() {
  const conn = useConnection();
  const { chainId } = useNetwork();
  const mounted = useMounted();
  const connected = mounted && conn.status === "connected";
  return {
    address: connected ? conn.address : undefined,
    connected,
    connecting: mounted && (conn.status === "connecting" || conn.status === "reconnecting"),
    walletChainId: connected ? conn.chainId : undefined,
    onRightChain: connected && conn.chainId === chainId,
    connectorName: connected ? conn.connector?.name : undefined,
  };
}

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };

/**
 * Dev-only safety check for the local devnet, which reuses chain id 999. A wallet only knows a chain by
 * its id, so one set up for HyperEVM mainnet would send "devnet" transactions to mainnet, to addresses
 * that only exist locally. Before any write, ask the wallet's own RPC for the genesis block and the vault
 * code and compare with the devnet's. Always "ok" off the devnet.
 */
export function useDevnetWalletCheck(): "ok" | "checking" | "mismatch" {
  const conn = useConnection();
  const { net, chainId } = useNetwork();
  const connector = conn.status === "connected" ? conn.connector : undefined;
  const vault = net.deployment?.vault;
  const [state, setState] = useState<{ key: string; result: "ok" | "mismatch" } | null>(null);
  const key = `${connector?.uid ?? ""}:${conn.chainId ?? ""}:${vault ?? ""}`;

  useEffect(() => {
    if (!net.localDevnet || !connector || !vault) return;
    let cancelled = false;
    void (async () => {
      let result: "ok" | "mismatch" = "mismatch";
      try {
        const provider = (await connector.getProvider()) as Eip1193;
        const [walletGenesis, walletCode, local] = await Promise.all([
          provider.request({ method: "eth_getBlockByNumber", params: ["0x0", false] }) as Promise<{ hash?: string } | null>,
          provider.request({ method: "eth_getCode", params: [vault, "latest"] }) as Promise<string>,
          getPublicClient(chainId).getBlock({ blockNumber: 0n }),
        ]);
        result = walletGenesis?.hash === local.hash && typeof walletCode === "string" && walletCode !== "0x" ? "ok" : "mismatch";
      } catch {
        result = "mismatch";
      }
      if (!cancelled) setState({ key, result });
    })();
    return () => {
      cancelled = true;
    };
  }, [net.localDevnet, connector, vault, chainId, key]);

  if (!net.localDevnet) return "ok";
  return state && state.key === key ? state.result : "checking";
}

export function SwitchChainButton({ className }: { className?: string }) {
  const { chainId } = useNetwork();
  const sw = useSwitchChain();
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <Button variant="secondary" onClick={() => sw.mutate({ chainId })} disabled={sw.isPending} className="w-full">
        {sw.isPending ? "Confirm in your wallet…" : `Switch wallet to ${NETWORK_LABEL[chainId].long}`}
      </Button>
      {sw.error ? (
        <p role="alert" className="text-[12px] text-oxide-bright">
          {describeError(sw.error)}
        </p>
      ) : null}
    </div>
  );
}

function visibleConnectors(all: readonly Connector[]): Connector[] {
  const discovered = all.filter((c) => c.id !== "injected");
  if (discovered.length > 0) return discovered;
  const hasWindowProvider = typeof window !== "undefined" && "ethereum" in window && !!(window as { ethereum?: unknown }).ethereum;
  return hasWindowProvider ? all.filter((c) => c.id === "injected") : [];
}

export function ConnectButton() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const { chainId } = useNetwork();

  if (w.connected && w.address) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={cx(
            "flex h-8 items-center gap-2 rounded-[2px] border px-2.5 text-[12.5px] transition-colors duration-150",
            w.onRightChain ? "border-slate text-fog hover:border-steel/60" : "border-brass-deep text-brass-bright hover:border-brass",
          )}
          aria-label={`Wallet ${w.address}${w.onRightChain ? "" : `, on the wrong network for ${NETWORK_LABEL[chainId].long}`}`}
        >
          <span
            aria-hidden="true"
            className={cx("size-1.5 rounded-full", w.onRightChain ? "bg-patina-bright" : "bg-brass-bright")}
          />
          <span className="font-mono text-[12px]">{shortHex(w.address, 6, 4)}</span>
          {!w.onRightChain ? <span className="hidden font-semibold [font-stretch:87.5%] sm:inline">Wrong network</span> : null}
        </button>
        <AccountDialog open={open} onClose={() => setOpen(false)} />
      </>
    );
  }

  return (
    <>
      <Button variant="secondary" className="h-8 whitespace-nowrap px-3" onClick={() => setOpen(true)} disabled={w.connecting}>
        {w.connecting ? (
          "Connecting…"
        ) : (
          <span>
            Connect<span className="max-sm:hidden"> wallet</span>
          </span>
        )}
      </Button>
      <ConnectDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function ConnectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const connectors = useConnectors();
  const connect = useConnect();
  const { chainId } = useNetwork();
  const [pendingUid, setPendingUid] = useState<string | null>(null);
  const list = visibleConnectors(connectors);

  return (
    <Dialog
      open={open}
      onClose={() => {
        connect.reset();
        setPendingUid(null);
        onClose();
      }}
      title="Connect a wallet"
      description={`Browser wallets found on this page. Counterbook asks to switch to ${NETWORK_LABEL[chainId].long} after you connect.`}
    >
      {list.length === 0 ? (
        <Note title="No browser wallet found">
          Install{" "}
          <ExternalLink href="https://rabby.io" className="text-fog">
            Rabby
          </ExternalLink>{" "}
          or{" "}
          <ExternalLink href="https://metamask.io" className="text-fog">
            MetaMask
          </ExternalLink>
          , then reload this page. Market data works without a wallet.
        </Note>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {list.map((c) => {
            const pending = connect.isPending && pendingUid === c.uid;
            return (
              <li key={c.uid}>
                <button
                  type="button"
                  disabled={connect.isPending}
                  onClick={() => {
                    setPendingUid(c.uid);
                    connect.mutate(
                      { connector: c, chainId },
                      {
                        onSuccess: () => {
                          setPendingUid(null);
                          onClose();
                        },
                        onError: () => setPendingUid(null),
                      },
                    );
                  }}
                  className="flex h-12 w-full items-center gap-3 rounded-[2px] border border-slate bg-ink px-3 text-left transition-colors duration-150 hover:border-steel/60 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {c.icon ? (
                    // Wallet-provided data URI icon (EIP-6963); not a remote asset.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.icon} alt="" width={24} height={24} className="size-6 rounded-[2px]" />
                  ) : (
                    <span aria-hidden="true" className="grid size-6 place-items-center rounded-[2px] bg-slate text-[11px] font-semibold text-fog">
                      {c.name.slice(0, 1)}
                    </span>
                  )}
                  <span className="flex-1 text-[13.5px] font-medium text-fog">{c.id === "injected" ? "Browser wallet" : c.name}</span>
                  <span className="type-label">{pending ? "Confirm in wallet…" : ""}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {connect.error ? (
        <p role="alert" className="mt-3 text-[12.5px] text-oxide-bright">
          {describeError(connect.error)}
        </p>
      ) : null}
      <p className="mt-4 text-[12px] leading-[1.5] text-steel">
        Connecting shares your address with this page. Nothing is signed until you confirm a transaction in your wallet.
      </p>
    </Dialog>
  );
}

function AccountDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const w = useWallet();
  const disconnect = useDisconnect();
  const { chainId, net } = useNetwork();
  const [copied, setCopied] = useState(false);
  const url = w.address ? explorerAddressUrl(net, w.address) : null;

  return (
    <Dialog open={open} onClose={onClose} title="Wallet" description={w.connectorName ? `Connected with ${w.connectorName}.` : undefined}>
      <div className="flex flex-col gap-3">
        <p className="break-all font-mono text-[12.5px] text-fog" translate="no">
          {w.address}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={async () => {
              if (!w.address) return;
              try {
                await navigator.clipboard.writeText(w.address);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              } catch {
                /* clipboard blocked; address is selectable above */
              }
            }}
          >
            {copied ? "Copied" : "Copy address"}
          </Button>
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex h-9 items-center rounded-[2px] border border-slate bg-ink px-3.5 text-[13px] font-semibold text-fog [font-stretch:93%] hover:border-steel/60"
            >
              View on explorer<span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
          <Button
            variant="ghost"
            onClick={() => {
              disconnect.mutate();
              onClose();
            }}
          >
            Disconnect
          </Button>
        </div>
        {!w.onRightChain ? (
          <div className="flex flex-col gap-2 border-t border-slate pt-3">
            <p className="text-[12.5px] text-steel">
              The terminal is showing {NETWORK_LABEL[chainId].long} (chain {chainId}); your wallet is on chain {w.walletChainId}.
            </p>
            <SwitchChainButton />
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
