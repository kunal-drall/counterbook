/**
 * A calibration weight: knob, neck, shouldered body.
 * "flow" is a swap (carbon), "brass" is the vault's counterweight, "pending" is its
 * order while it is in flight or resting on HyperCore (dashed transit outline).
 */
export function Weight({
  kind,
  className,
  gradientId,
}: {
  kind: "flow" | "brass" | "pending";
  className?: string;
  /** Unique per instance when kind is "brass" (several scenes can render at once). */
  gradientId?: string;
}) {
  const body = "M5 19.5Q5 16 8.5 16H31.5Q35 16 35 19.5L37.6 43Q37.9 46 35 46H5Q2.1 46 2.4 43Z";
  const neck = "M15.5 9.5H24.5V16H15.5Z";
  const gid = gradientId ?? "cb-brass";

  if (kind === "pending") {
    return (
      <svg className={className} viewBox="0 0 40 47" aria-hidden="true" focusable="false">
        <g fill="none" stroke="var(--cb-transit)" strokeWidth="1.4" strokeDasharray="3 2.4" vectorEffect="non-scaling-stroke">
          <ellipse cx="20" cy="6" rx="7" ry="4.6" vectorEffect="non-scaling-stroke" />
          <path d={neck} vectorEffect="non-scaling-stroke" />
          <path d={body} vectorEffect="non-scaling-stroke" />
        </g>
      </svg>
    );
  }

  if (kind === "flow") {
    return (
      <svg className={className} viewBox="0 0 40 47" aria-hidden="true" focusable="false">
        <g fill="var(--cb-ink)">
          <ellipse cx="20" cy="6" rx="7" ry="4.6" />
          <path d={neck} />
          <path d={body} />
        </g>
        <path d="M8 22H32" stroke="var(--cb-paper)" strokeOpacity="0.22" strokeWidth="1" />
      </svg>
    );
  }

  return (
    <svg className={className} viewBox="0 0 40 47" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={gid} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#8e6b2e" />
          <stop offset="0.28" stopColor="#dcb66b" />
          <stop offset="0.46" stopColor="#f0d79c" />
          <stop offset="0.62" stopColor="#c29a4e" />
          <stop offset="1" stopColor="#7d5c24" />
        </linearGradient>
      </defs>
      <g fill={`url(#${gid})`} stroke="#6f5220" strokeWidth="0.6">
        <ellipse cx="20" cy="6" rx="7" ry="4.6" />
        <path d={neck} />
        <path d={body} />
      </g>
      <path d="M7 21.5H33" stroke="#fff3d1" strokeOpacity="0.5" strokeWidth="0.8" />
    </svg>
  );
}
