import { Mark } from "./Mark";

/** Static frame served before the live terminal streams in. Same header height, so nothing jumps. */
export function BootShell() {
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="flex h-11 items-center gap-2.5 border-b border-slate px-3 sm:px-4">
        <Mark className="text-brass" />
        <span className="text-[14px] font-semibold tracking-[-0.005em] [font-stretch:106%] text-paper">Counterbook</span>
      </div>
      <main id="terminal" className="flex flex-1 items-start px-3 py-6 sm:px-4">
        <p className="type-label" role="status">
          Connecting to HyperEVM and HyperCore…
        </p>
      </main>
    </div>
  );
}
