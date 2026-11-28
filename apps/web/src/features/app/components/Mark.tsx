/** Two facing brackets joined by one beam: two books holding one inventory. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 16" width="20" height="16" aria-hidden="true" className={className} fill="none">
      <path
        d="M3 2.75h14M4.5 2.75H8v10.5H4.5M15.5 2.75H12v10.5h3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
    </svg>
  );
}
