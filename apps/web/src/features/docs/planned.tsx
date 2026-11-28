/** Marks a feature that is designed but not part of the v0 build. */
export function Planned({ children = "Planned (v1)" }: { children?: React.ReactNode }) {
  return <span className="cb-planned">{children}</span>;
}
