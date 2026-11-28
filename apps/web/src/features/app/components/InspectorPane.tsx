"use client";

import { fmtInt, shortHex } from "../lib/format";
import { explorerTxUrl } from "../lib/links";
import { NETWORK_LABEL } from "../state/chain";
import { useNetwork } from "../state/network";
import { setReadPath, useReadPath, type ReadPath } from "../state/readPath";
import type { SnapshotState } from "../data/useSnapshot";
import type { ChainEvent } from "../data/useEvents";
import { ExternalLink, Note, cx } from "./ui";

/** Raw bytes in and out of every precompile read, and decoded CoreWriter actions. Mono lives here. */
export function InspectorPane({ snap, events }: { snap: SnapshotState; events: ChainEvent[] }) {
  const { net, chainId } = useNetwork();
  const path = useReadPath();
  const m = snap.market;
  const sz = net.mandate.base.szDecimals;
  const actions = events.filter((e) => e.source === "coreWriter");

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate px-3 py-1.5">
        <fieldset className="flex items-center gap-2">
          <legend className="type-label float-left mr-2">Read path</legend>
          <div className="flex">
            {(
              [
                ["server", "Server cache, 1 s"],
                ["browser", "Your browser"],
              ] as [ReadPath, string][]
            ).map(([k, l]) => (
              <label
                key={k}
                className={cx(
                  "flex h-6 cursor-pointer items-center border border-slate px-2 text-[12px] [font-stretch:87.5%] first:rounded-l-[2px] last:rounded-r-[2px] [&+&]:border-l-0 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-paper",
                  path === k ? "bg-slate font-semibold text-fog" : "font-medium text-steel hover:text-fog",
                )}
              >
                <input type="radio" name="readpath" value={k} checked={path === k} onChange={() => setReadPath(k)} className="sr-only" />
                {l}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="type-label">
          {m ? (
            <>
              Block <span className="num text-fog/80">{fmtInt(m.blockNumber)}</span>, <span className="num">{m.latencyMs} ms</span>, chain {chainId}
            </>
          ) : (
            "Waiting for the first read…"
          )}
        </p>
      </div>

      <div className="px-3 pt-2.5">
        <h3 className="type-title">Precompile reads</h3>
        <p className="mt-0.5 text-[12px] leading-[1.5] text-steel">
          The same calls the hook makes in <code className="font-mono text-[11px] text-fog">beforeSwap</code>: raw{" "}
          <code className="font-mono text-[11px] text-fog">abi.encode</code> input, no selector, sent by <code className="font-mono text-[11px] text-fog">eth_call</code>.
        </p>
      </div>
      {!m ? (
        <p className="px-3 py-2 text-[12.5px] text-steel">{snap.error ? snap.error.message : "Reading…"}</p>
      ) : (
        <ul className="mt-2 flex flex-col">
          {m.calls.map((c) => (
            <li key={c.address} className="border-t border-slate/60 px-3 py-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="text-[12.5px] font-medium text-fog">{c.label}</span>
                <span className="break-all font-mono text-[11px] text-steel" translate="no">
                  {c.address}
                </span>
              </div>
              <dl className="mt-1.5 grid grid-cols-[64px_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-[11.5px] leading-[1.5]" translate="no">
                <dt className="font-sans text-[11.5px] text-steel [font-stretch:80%]">Calldata</dt>
                <dd className="text-fog/85">
                  <Words hex={c.input} />
                </dd>
                <dt className="font-sans text-[11.5px] text-steel [font-stretch:80%]">Return</dt>
                <dd className="text-fog/85">{c.output ? <Words hex={c.output} /> : <span className="text-oxide-bright">{c.error ?? "no data"}</span>}</dd>
                <dt className="font-sans text-[11.5px] text-steel [font-stretch:80%]">Decoded</dt>
                <dd className="whitespace-pre-line text-paper">{decodedText(c.label, c.decoded, sz)}</dd>
              </dl>
            </li>
          ))}
        </ul>
      )}

      <div className="px-3 pb-1 pt-3">
        <h3 className="type-title">CoreWriter actions from the CoreAgent</h3>
      </div>
      {!net.deployment ? (
        <div className="px-3 pb-3">
          <Note tone="transit">
            After deployment, every <code className="font-mono text-[11px] text-fog">RawAction</code> log the CoreAgent emits through CoreWriter
            (0x3333&hellip;3333) on {NETWORK_LABEL[chainId].long} is decoded here: limit orders, cancels by cloid and spot sends, with the raw
            bytes beside them.
          </Note>
        </div>
      ) : actions.length === 0 ? (
        <p className="px-3 pb-3 text-[12.5px] text-steel">No CoreWriter actions from the CoreAgent in the scanned blocks.</p>
      ) : (
        <ul className="flex flex-col gap-1.5 px-3 pb-3">
          {actions.slice(0, 40).map((e) => {
            const url = explorerTxUrl(net, e.txHash);
            const a = e.action;
            return (
              <li key={e.key} className="rounded-[2px] border border-slate px-2.5 py-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[12.5px] text-fog">{a && a.ok ? a.label : "Undecodable action"}</span>
                  <span className="type-label">
                    Block <span className="num">{fmtInt(e.blockNumber)}</span>{" "}
                    {url ? (
                      <ExternalLink href={url} className="font-mono text-[11px] text-fog">
                        {shortHex(e.txHash, 6, 4)}
                      </ExternalLink>
                    ) : (
                      <span className="font-mono text-[11px] text-fog">{shortHex(e.txHash, 6, 4)}</span>
                    )}
                  </span>
                </div>
                {a && a.ok ? (
                  <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 font-mono text-[11.5px] leading-[1.55]">
                    {a.fields.map((f) => (
                      <div key={f.name} className="contents">
                        <dt className="text-steel">{f.name}</dt>
                        <dd className="break-all text-fog/90">{f.display}</dd>
                      </div>
                    ))}
                  </dl>
                ) : a && !a.ok ? (
                  <p className="mt-1 text-[12px] text-oxide-bright">{a.error}</p>
                ) : null}
                <details className="mt-1">
                  <summary className="type-label cursor-pointer select-none">Raw bytes</summary>
                  <p className="mt-1 break-all font-mono text-[11px] text-steel" translate="no">{String(e.args.data)}</p>
                </details>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Hex split into 32-byte ABI words, one per line. */
function Words({ hex }: { hex: string }) {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (!body) return <span className="text-steel">0x (empty)</span>;
  const words = body.match(/.{1,64}/g) ?? [];
  return (
    <>
      {words.map((w, i) => (
        <span key={i} className="block break-all">
          <span className="select-none text-steel/70">{i === 0 ? "0x" : "  "}</span>
          {w}
        </span>
      ))}
    </>
  );
}

function decodedText(label: string, decoded: string[], sz: number): string {
  if (decoded.length === 0) return "";
  const spotDiv = 10 ** (8 - sz);
  const perpDiv = 10 ** (6 - sz);
  const sp = `÷ 10^${8 - sz}`;
  if (label === "Best bid and offer" && decoded.length === 2) {
    return `bid ${decoded[0]} ${sp} = ${Number(decoded[0]) / spotDiv}\nask ${decoded[1]} ${sp} = ${Number(decoded[1]) / spotDiv}`;
  }
  if (label === "Perp oracle price") return `${decoded[0]} ÷ 10^${6 - sz} = ${Number(decoded[0]) / perpDiv}`;
  return `${decoded[0]} ${sp} = ${Number(decoded[0]) / spotDiv}`;
}
