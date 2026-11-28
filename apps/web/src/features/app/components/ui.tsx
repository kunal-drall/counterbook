"use client";

import { clsx } from "clsx";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export { clsx as cx };

/* ------------------------------------------------------------------ Pane */

export function Pane({
  title,
  source,
  actions,
  children,
  className,
  bodyClassName,
  id,
}: {
  title: ReactNode;
  /** Where the numbers in this pane come from, in plain words. */
  source?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
}) {
  const autoId = useId();
  const headingId = `${id ?? autoId}-title`;
  return (
    <section
      aria-labelledby={headingId}
      className={clsx("flex min-h-0 min-w-0 flex-col rounded-[2px] bg-graphite", className)}
      id={id}
    >
      <header className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-slate px-3 py-1.5">
        <h2 id={headingId} className="type-title shrink-0 text-balance">
          {title}
        </h2>
        {source ? <p className="type-label min-w-0 flex-1 truncate text-right">{source}</p> : <span className="flex-1" />}
        {actions}
      </header>
      <div className={clsx("min-h-0 flex-1", bodyClassName)}>{children}</div>
    </section>
  );
}

/* ------------------------------------------------------------------ Tick: a number that tints when it changes */

export function Tick({
  value,
  children,
  className,
}: {
  value: number | null | undefined;
  children: ReactNode;
  className?: string;
}) {
  const prev = useRef<number | null | undefined>(value);
  const [state, setState] = useState<{ dir: "up" | "down" | null; n: number }>({ dir: null, n: 0 });
  useEffect(() => {
    const p = prev.current;
    prev.current = value;
    if (p == null || value == null || p === value) return;
    setState((s) => ({ dir: value > p ? "up" : "down", n: s.n + 1 }));
  }, [value]);
  return (
    <span
      key={state.n}
      className={clsx("num", state.dir === "up" && "tick-up", state.dir === "down" && "tick-down", className)}
    >
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ Stat: label over value */

export function Stat({
  label,
  children,
  className,
  title,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <div className={clsx("flex min-w-0 flex-col", className)} title={title}>
      <span className="type-label truncate">{label}</span>
      <span className="type-value num truncate text-fog">{children}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ Row: label left, value right */

export function Row({
  label,
  children,
  hint,
  className,
}: {
  label: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={clsx("flex items-baseline justify-between gap-3 py-[3px]", className)}>
      <span className="type-dense min-w-0 truncate text-steel">
        {label}
        {hint ? <span className="ml-1.5 text-steel/70">{hint}</span> : null}
      </span>
      <span className="type-dense num shrink-0 text-right text-fog">{children}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ Status note (explicit missing-data states) */

export function Note({
  tone = "neutral",
  title,
  children,
  className,
}: {
  tone?: "neutral" | "transit" | "error" | "warn";
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        "rounded-[2px] px-3 py-2.5",
        tone === "transit" && "transit-outline",
        tone === "neutral" && "border border-slate",
        tone === "error" && "border border-oxide/60 bg-oxide/[0.06]",
        tone === "warn" && "border border-brass-deep/70 bg-brass/[0.05]",
        className,
      )}
    >
      {title ? (
        <p
          className={clsx(
            "type-value",
            tone === "error" ? "text-oxide-bright" : tone === "warn" ? "text-brass-bright" : "text-fog",
          )}
        >
          {title}
        </p>
      ) : null}
      {children ? <div className={clsx("text-[12.5px] leading-[1.5] text-steel", title && "mt-1")}>{children}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ Tabs (roving focus, arrow keys) */

export type TabItem<K extends string> = { key: K; label: ReactNode; badge?: ReactNode };

export function Tabs<K extends string>({
  items,
  value,
  onChange,
  label,
  className,
  size = "md",
  idPrefix,
}: {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (k: K) => void;
  label: string;
  className?: string;
  size?: "sm" | "md";
  idPrefix: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next >= 0) {
      e.preventDefault();
      const item = items[next];
      if (item) onChange(item.key);
      refs.current[next]?.focus();
    }
  };
  return (
    <div role="tablist" aria-label={label} className={clsx("flex min-w-0 items-stretch", className)}>
      {items.map((it, i) => {
        const selected = it.key === value;
        return (
          <button
            key={it.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            type="button"
            id={`${idPrefix}-tab-${it.key}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${it.key}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(it.key)}
            onKeyDown={(e) => onKey(e, i)}
            className={clsx(
              "relative flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 [font-stretch:87.5%] transition-colors duration-150",
              size === "sm" ? "h-8 text-[12px]" : "h-9 text-[13px]",
              selected ? "font-semibold text-fog" : "font-medium text-steel hover:text-fog",
              "focus-visible:-outline-offset-2",
            )}
          >
            {it.label}
            {it.badge}
            <span
              aria-hidden="true"
              className={clsx(
                "absolute inset-x-3 bottom-0 h-px transition-opacity duration-150",
                selected ? "bg-fog opacity-100" : "opacity-0",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({
  idPrefix,
  tab,
  active,
  children,
  className,
}: {
  idPrefix: string;
  tab: string;
  active: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="tabpanel"
      id={`${idPrefix}-panel-${tab}`}
      aria-labelledby={`${idPrefix}-tab-${tab}`}
      hidden={!active}
      className={className}
    >
      {active ? children : null}
    </div>
  );
}

/* ------------------------------------------------------------------ Buttons */

export function Button({
  children,
  variant = "secondary",
  className,
  type = "button",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" }) {
  return (
    <button
      type={type}
      className={clsx(
        "inline-flex h-9 items-center justify-center gap-2 rounded-[2px] px-3.5 text-[13px] font-semibold [font-stretch:93%] transition-[background-color,color,border-color] duration-150",
        "disabled:cursor-not-allowed",
        variant === "primary" &&
          "bg-brass text-ink hover:bg-brass-bright disabled:bg-slate disabled:text-steel",
        variant === "secondary" &&
          "border border-slate bg-ink text-fog hover:border-steel/60 hover:text-paper disabled:text-steel disabled:hover:border-slate",
        variant === "ghost" && "text-steel hover:text-fog disabled:opacity-50",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function ExternalLink({
  href,
  children,
  className,
  title,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      title={title}
      className={clsx(
        "underline decoration-slate decoration-1 underline-offset-[3px] transition-colors duration-150 hover:text-paper hover:decoration-steel",
        className,
      )}
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/* ------------------------------------------------------------------ Live dot */

export function LiveDot({ beatKey, state }: { beatKey: string | number; state: "live" | "stale" | "down" }) {
  return (
    <span
      key={beatKey}
      aria-hidden="true"
      className={clsx(
        "inline-block size-1.5 shrink-0 rounded-full",
        state === "live" && "beat bg-patina-bright",
        state === "stale" && "bg-brass",
        state === "down" && "bg-oxide-bright",
      )}
    />
  );
}

/* ------------------------------------------------------------------ Regime badge */

export type RegimeName = "Calm" | "Rebalancing" | "Dislocated" | "Fallback";

export function RegimeBadge({ regime, preview }: { regime: RegimeName; preview?: boolean }) {
  return (
    <span
      className={clsx(
        "inline-flex h-5 items-center gap-1.5 rounded-[2px] px-1.5 text-[11.5px] font-semibold [font-stretch:87.5%]",
        preview ? "transit-outline" : "border border-slate",
        regime === "Calm" && "text-patina-bright",
        regime === "Rebalancing" && "text-transit",
        regime === "Dislocated" && "text-oxide-bright",
        regime === "Fallback" && "text-brass-bright",
      )}
    >
      <span
        aria-hidden="true"
        className={clsx(
          "size-1.5 rounded-full",
          regime === "Calm" && "bg-patina-bright",
          regime === "Rebalancing" && "bg-transit",
          regime === "Dislocated" && "bg-oxide-bright",
          regime === "Fallback" && "bg-brass-bright",
        )}
      />
      {regime}
    </span>
  );
}

/* ------------------------------------------------------------------ Field label + input with unit */

export function AmountField({
  id,
  label,
  unit,
  value,
  onChange,
  disabled,
  hint,
  onMax,
  maxLabel,
  invalid,
  describedBy,
}: {
  id: string;
  label: string;
  unit: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  hint?: ReactNode;
  onMax?: () => void;
  maxLabel?: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="type-label">
          {label}
        </label>
        {hint ? <span className="type-label num truncate">{hint}</span> : null}
      </div>
      <div
        className={clsx(
          "flex h-10 items-center rounded-[2px] border bg-ink pr-1 transition-colors duration-150 focus-within:border-fog has-[input:focus-visible]:outline has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-paper",
          invalid ? "border-oxide/70" : "border-slate",
          disabled && "opacity-60",
        )}
      >
        <input
          id={id}
          name={id}
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          placeholder={disabled ? "" : "0.0"}
          value={value}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
          className="num h-full min-w-0 flex-1 bg-transparent px-3 text-[15px] font-medium text-paper outline-none [font-stretch:106%] focus-visible:outline-none disabled:cursor-not-allowed"
        />
        {onMax ? (
          <button
            type="button"
            onClick={onMax}
            disabled={disabled}
            className="mr-1 h-7 rounded-[2px] px-2 text-[11.5px] font-semibold text-steel [font-stretch:87.5%] hover:bg-graphite hover:text-fog disabled:cursor-not-allowed"
          >
            {maxLabel ?? "Max"}
          </button>
        ) : null}
        <span className="w-12 shrink-0 pr-2 text-right text-[12px] font-semibold text-steel [font-stretch:87.5%]">
          {unit}
        </span>
      </div>
    </div>
  );
}
