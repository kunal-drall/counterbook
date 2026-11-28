import type { Approach } from "../content";

/**
 * A small balance in the instrument's line style, showing the state each approach
 * leaves after one-sided flow. Decorative: the table text carries the meaning.
 */
export function Glyph({ kind, id }: { kind: Approach["glyph"]; id: string }) {
  const tilt = kind === "tilted" ? -9 : 0;
  const rad = (tilt * Math.PI) / 180;
  const L = 21;
  const lx = 28 - L * Math.cos(rad);
  const ly = 11 - L * Math.sin(rad);
  const rx = 28 + L * Math.cos(rad);
  const ry = 11 + L * Math.sin(rad);
  const pan = (x: number, y: number) => (
    <g>
      <path d={`M${x} ${y}V${y + 14}`} stroke="currentColor" strokeWidth="1.2" />
      <path d={`M${x - 8} ${y + 14}H${x + 8}`} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </g>
  );
  const block = (x: number, y: number, fill: string) => <rect x={x - 3.5} y={y + 7} width="7" height="6.2" rx="1" fill={fill} />;

  return (
    <svg viewBox="0 0 56 44" aria-hidden="true" focusable="false" fill="none">
      {kind === "counterweight" ? (
        <defs>
          <linearGradient id={`${id}-g`} x1="0" x2="1">
            <stop offset="0" stopColor="#8e6b2e" />
            <stop offset="0.45" stopColor="#e6c784" />
            <stop offset="1" stopColor="#8e6b2e" />
          </linearGradient>
        </defs>
      ) : null}
      {/* post and base */}
      <path d="M28 12V39" stroke="currentColor" strokeWidth="1.6" />
      <path d="M21 40.5H35" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      {/* beam */}
      <path d={`M${lx.toFixed(2)} ${ly.toFixed(2)}L${rx.toFixed(2)} ${ry.toFixed(2)}`} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M28 11.5 30.4 15.2H25.6Z" fill="currentColor" />
      {pan(lx, ly)}
      {pan(rx, ry)}
      {block(lx, ly, "currentColor")}

      {kind === "elsewhere" ? (
        // levelled by sending tokens to another pool
        <g stroke="currentColor" strokeWidth="1.2">
          <path d="M3 34.5c0 5 4 7.5 9 7.5" strokeDasharray="2 2" />
          <circle cx="15.5" cy="41.2" r="2.3" />
          {block(rx, ry, "currentColor")}
        </g>
      ) : null}

      {kind === "margin" ? (
        // held level by a position that needs margin
        <g stroke="currentColor" strokeWidth="1.2">
          <path d={`M${rx} ${ry + 14}V41`} strokeDasharray="2 2" />
          <path d={`M${rx - 5} 42.5H${rx + 5}`} strokeWidth="1.6" />
        </g>
      ) : null}

      {kind === "counterweight" ? (
        <rect x={rx - 3.5} y={ry + 7} width="7" height="6.2" rx="1" fill={`url(#${id}-g)`} stroke="#6f5220" strokeWidth="0.5" />
      ) : null}
    </svg>
  );
}
