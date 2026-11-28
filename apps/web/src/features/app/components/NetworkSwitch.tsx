"use client";

import { useRef, type KeyboardEvent } from "react";
import { NETWORK_LABEL, type AppChainId } from "../state/chain";
import { useNetwork } from "../state/network";
import { cx } from "./ui";

const OPTIONS: AppChainId[] = [998, 999];

/** Data network for the whole terminal. Testnet is hatched so it can't be mistaken for mainnet. */
export function NetworkSwitch({ compact = false }: { compact?: boolean }) {
  const { chainId, setChainId } = useNetwork();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const next = (i + 1) % OPTIONS.length;
    const id = OPTIONS[next];
    if (id) setChainId(id);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label="Network"
      className="flex h-7 shrink-0 items-stretch overflow-hidden rounded-[2px] border border-slate"
    >
      {OPTIONS.map((id, i) => {
        const on = id === chainId;
        return (
          <button
            key={id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => setChainId(id)}
            onKeyDown={(e) => onKey(e, i)}
            title={`${NETWORK_LABEL[id].long} (chain ${id})`}
            className={cx(
              "flex items-center gap-1.5 px-2 text-[12px] [font-stretch:87.5%] transition-colors duration-150 focus-visible:-outline-offset-2",
              on ? "font-semibold text-paper" : "font-medium text-steel hover:text-fog",
              on && id === 998 && "hatch bg-ink",
              on && id === 999 && "bg-slate",
              i > 0 && "border-l border-slate",
            )}
          >
            {NETWORK_LABEL[id].short}
            {!compact ? <span className={cx("num", on ? "text-fog" : "text-steel/80")}>{id}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
