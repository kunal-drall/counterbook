/** The mark: one beam on a knife-edge over two facing brackets (two venues, one inventory). */
export function Mark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 26 20" aria-hidden="true" focusable="false">
      <rect x="1" y="3" width="24" height="2.4" rx="1" fill="currentColor" />
      <path d="M13 5.2 15.6 9.6H10.4Z" fill="currentColor" />
      <path d="M8 8.5V17.5H2.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M18 8.5V17.5H23.5" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}
