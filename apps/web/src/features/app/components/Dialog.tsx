"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { cx } from "./ui";

/**
 * Native <dialog> with showModal(): focus trap, Escape and inert background come from the platform.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className={cx(
        "m-auto w-[min(420px,calc(100vw-32px))] overscroll-contain rounded-[2px] border border-slate bg-graphite p-0 text-fog",
        "backdrop:bg-ink/75",
        className,
      )}
    >
      {open ? (
        <div className="flex flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-slate px-4 py-3">
            <div className="min-w-0">
              <h2 id={titleId} className="text-[15px] font-semibold [font-stretch:100%] text-paper">
                {title}
              </h2>
              {description ? (
                <p id={descId} className="mt-0.5 text-[12.5px] leading-[1.5] text-steel">
                  {description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-mr-1 grid size-8 shrink-0 place-items-center rounded-[2px] text-steel hover:bg-ink hover:text-fog"
            >
              <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </button>
          </div>
          <div className="px-4 py-4">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}
