"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

type Mode = "light" | "dark";

/**
 * Brand palette for diagrams, mirroring src/styles/tokens.css. Mermaid derives shades from these,
 * so it needs literal colors rather than CSS variables.
 */
const PALETTE: Record<Mode, Record<string, string | boolean>> = {
  light: {
    darkMode: false,
    background: "#ecede8", // paper
    mainBkg: "#e3e4de",
    primaryColor: "#e3e4de",
    primaryTextColor: "#1b1f22", // carbon
    primaryBorderColor: "#8e6b2e", // brass-deep
    secondaryColor: "#e8e9e3",
    secondaryTextColor: "#1b1f22",
    secondaryBorderColor: "#cfd2cb",
    tertiaryColor: "#f1f2ee",
    tertiaryTextColor: "#1b1f22",
    tertiaryBorderColor: "#cfd2cb", // paper-rule
    lineColor: "#565c62",
    textColor: "#1b1f22",
    nodeBorder: "#8e6b2e",
    clusterBkg: "#e8e9e3",
    clusterBorder: "#cfd2cb",
    titleColor: "#1b1f22",
    edgeLabelBackground: "#ecede8",
    noteBkgColor: "#f1f2ee",
    noteBorderColor: "#cfd2cb",
    noteTextColor: "#1b1f22",
    actorBkg: "#e3e4de",
    actorBorder: "#8e6b2e",
    actorTextColor: "#1b1f22",
    actorLineColor: "#9aa1a6",
    signalColor: "#1b1f22",
    signalTextColor: "#1b1f22",
    labelBoxBkgColor: "#e3e4de",
    labelBoxBorderColor: "#8e6b2e",
    labelTextColor: "#1b1f22",
    loopTextColor: "#1b1f22",
    activationBkgColor: "#e8e9e3",
    activationBorderColor: "#8e6b2e",
    sequenceNumberColor: "#ecede8",
  },
  dark: {
    darkMode: true,
    background: "#101316", // ink
    mainBkg: "#171c20", // graphite
    primaryColor: "#171c20",
    primaryTextColor: "#c9cfd3", // fog
    primaryBorderColor: "#c29a4e", // brass
    secondaryColor: "#1b2125",
    secondaryTextColor: "#c9cfd3",
    secondaryBorderColor: "#222a30",
    tertiaryColor: "#141a1e",
    tertiaryTextColor: "#c9cfd3",
    tertiaryBorderColor: "#222a30", // slate
    lineColor: "#8b959e", // steel
    textColor: "#c9cfd3",
    nodeBorder: "#c29a4e",
    clusterBkg: "#141a1e",
    clusterBorder: "#222a30",
    titleColor: "#c9cfd3",
    edgeLabelBackground: "#101316",
    noteBkgColor: "#1b2125",
    noteBorderColor: "#2c353c",
    noteTextColor: "#c9cfd3",
    actorBkg: "#171c20",
    actorBorder: "#c29a4e",
    actorTextColor: "#c9cfd3",
    actorLineColor: "#4a545c",
    signalColor: "#c9cfd3",
    signalTextColor: "#c9cfd3",
    labelBoxBkgColor: "#171c20",
    labelBoxBorderColor: "#c29a4e",
    labelTextColor: "#c9cfd3",
    loopTextColor: "#c9cfd3",
    activationBkgColor: "#1b2125",
    activationBorderColor: "#c29a4e",
    sequenceNumberColor: "#101316",
  },
};

function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

const getMode = (): Mode => (document.documentElement.classList.contains("dark") ? "dark" : "light");

let mermaidPromise: Promise<typeof import("mermaid").default> | undefined;
function loadMermaid() {
  mermaidPromise ??= import("mermaid").then((m) => m.default);
  return mermaidPromise;
}

type State =
  | { status: "idle" | "loading" }
  | { status: "ready"; svg: string; width: number | null }
  | { status: "error"; message: string };

/** Mermaid writes the diagram's natural width into the SVG's inline max-width. */
function naturalWidth(svg: string): number | null {
  const match = /max-width:\s*([\d.]+)px/.exec(svg);
  return match ? Math.ceil(Number(match[1])) : null;
}

/**
 * Renders a Mermaid diagram on the client. Mermaid is loaded only when the diagram comes near the
 * viewport, and re-rendered when the light/dark theme changes. The chart source stays available
 * in a disclosure for copying and for assistive technology.
 */
export function Mermaid({ chart }: { chart: string }) {
  const reactId = useId();
  const baseId = `mmd-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const containerRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<State>({ status: "idle" });
  const mode = useSyncExternalStore<Mode | null>(subscribeTheme, getMode, () => null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || visible) return;
    if (typeof IntersectionObserver === "undefined") {
      // No observer support: render on the next frame instead of synchronously inside the effect.
      const frame = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || mode === null) return;
    let cancelled = false;
    // "idle" and "loading" render the same (aria-busy); the state moves straight to ready or error.

    (async () => {
      try {
        const mermaid = await loadMermaid();
        const fontFamily = getComputedStyle(document.body).fontFamily;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "base",
          fontFamily,
          themeVariables: { ...PALETTE[mode], fontFamily, fontSize: "14px" },
          flowchart: { curve: "basis", padding: 12 },
          // Tighter than Mermaid's defaults so six participants fit the docs column.
          sequence: { mirrorActors: false, actorMargin: 24, width: 116, boxMargin: 8, noteMargin: 8, messageMargin: 30 },
        });
        const { svg } = await mermaid.render(`${baseId}-${mode}`, chart.replaceAll("\\n", "\n"));
        if (!cancelled) setState({ status: "ready", svg, width: naturalWidth(svg) });
      } catch (error) {
        if (!cancelled) {
          setState({ status: "error", message: error instanceof Error ? error.message : "Diagram failed to render" });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, mode, chart, baseId]);

  return (
    <figure className="cb-mermaid not-prose">
      <div
        ref={containerRef}
        className="cb-mermaid-canvas"
        data-status={state.status}
        // Wide diagrams scroll inside the figure on narrow screens; the region is keyboard reachable.
        tabIndex={state.status === "ready" ? 0 : -1}
        role="region"
        aria-label="Diagram"
        aria-busy={state.status === "loading" || state.status === "idle"}
      >
        {state.status === "ready" ? (
          <div
            className="cb-mermaid-svg"
            style={state.width ? ({ "--mmd-w": `${state.width}px` } as React.CSSProperties) : undefined}
            dangerouslySetInnerHTML={{ __html: state.svg }}
          />
        ) : state.status === "error" ? (
          <p className="cb-mermaid-note">The diagram could not be drawn: {state.message}. The source is below.</p>
        ) : (
          <p className="cb-mermaid-note">Drawing diagram…</p>
        )}
      </div>
      <details className="cb-mermaid-source" open={state.status === "error"}>
        <summary>Diagram source</summary>
        <pre>
          <code>{chart}</code>
        </pre>
      </details>
    </figure>
  );
}
