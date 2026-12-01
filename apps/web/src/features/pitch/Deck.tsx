"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
  type TouchEvent,
} from "react";
import { Mark } from "@/features/site/components/Mark";

export type DeckSlide = {
  id: string;
  /** Short name for the slide picker and the screen-reader announcement. */
  title: string;
  node: ReactNode;
  /** Show the small brand mark in the corner (the title slide carries its own). */
  brand?: boolean;
};

const IDLE_MS = 2400;
const SWIPE_PX = 48;

function parseSlide(hash: string, total: number): number {
  const n = Number.parseInt(hash.replace(/^#/, ""), 10);
  return Number.isInteger(n) && n >= 1 && n <= total ? n : 1;
}

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

/**
 * A 16:9 slide deck. The slide number lives in the URL hash (the single source of truth),
 * so reloads, deep links and the browser's address bar all agree with what is shown.
 * Which slide is visible is decided in CSS from `html[data-pk-slide]`, so it is right before hydration.
 */
export function Deck({ slides }: { slides: DeckSlide[] }) {
  const total = slides.length;
  const current = useSyncExternalStore(
    subscribe,
    () => parseSlide(window.location.hash, total),
    () => 1,
  );
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<number | null>(null);
  const touch = useRef<{ x: number; y: number; swiped: boolean } | null>(null);

  const go = useCallback(
    (n: number) => {
      const next = Math.min(total, Math.max(1, n));
      if (window.location.hash === `#${next}`) return;
      // A fragment-only replace: fires hashchange, keeps one history entry for the deck.
      window.location.replace(`#${next}`);
    },
    [total],
  );

  const step = useCallback((delta: number) => go(parseSlide(window.location.hash, total) + delta), [go, total]);

  // Keyboard: arrows, space, Page Up/Down, Home, End.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      switch (e.key) {
        case "ArrowRight":
        case "ArrowDown":
        case "PageDown":
          step(1);
          break;
        case "ArrowLeft":
        case "ArrowUp":
        case "PageUp":
          step(-1);
          break;
        case " ":
          // Space presses a focused button; leave that alone.
          if (target?.closest("button")) return;
          step(e.shiftKey ? -1 : 1);
          break;
        case "Home":
          go(1);
          break;
        case "End":
          go(total);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, step, total]);

  // Mirror the current slide onto <html> for the CSS that shows it.
  useEffect(() => {
    document.documentElement.setAttribute("data-pk-slide", String(current));
  }, [current]);
  useEffect(() => () => document.documentElement.removeAttribute("data-pk-slide"), []);

  // The controls fade when the pointer rests, so recordings get clean frames.
  const wake = useCallback(() => {
    setIdle(false);
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(() => {
    idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_MS);
    return () => {
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    };
  }, []);

  const onStageClick = (e: MouseEvent<HTMLDivElement>) => {
    if (touch.current?.swiped) {
      touch.current = null;
      return;
    }
    if (e.target instanceof Element && e.target.closest("a, button")) return;
    if (window.getSelection()?.toString()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    step(x < 0.3 ? -1 : 1);
  };

  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    touch.current = t ? { x: t.clientX, y: t.clientY, swiped: false } : null;
  };
  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touch.current;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
      start.swiped = true;
      step(dx < 0 ? 1 : -1);
    }
  };

  return (
    <main className="pk-deck" data-idle={idle ? "" : undefined} onPointerMove={wake} onPointerDown={wake}>
      <div className="pk-stage" onClick={onStageClick} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {slides.map((s, i) => {
          const n = i + 1;
          return (
            <section
              key={s.id}
              className="pk-slide"
              data-n={n}
              data-active={n === current ? "" : undefined}
              aria-roledescription="slide"
              aria-label={`${n} of ${total}: ${s.title}`}
            >
              {s.brand === false ? null : (
                <p className="pk-brand">
                  <Mark className="pk-brand-mark" />
                  <span translate="no">Counterbook</span>
                </p>
              )}
              <p className="pk-count num" aria-hidden="true">
                {n} / {total}
              </p>
              {s.node}
            </section>
          );
        })}
      </div>

      <nav className="pk-controls" aria-label="Slides">
        <button type="button" className="pk-step" onClick={() => step(-1)} disabled={current === 1} aria-label="Previous slide">
          <Chevron dir={-1} />
        </button>
        <ol className="pk-rail">
          {slides.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                className="pk-tick"
                onClick={() => go(i + 1)}
                aria-label={`Slide ${i + 1}: ${s.title}`}
                aria-current={i + 1 === current ? "step" : undefined}
              />
            </li>
          ))}
        </ol>
        <button type="button" className="pk-step" onClick={() => step(1)} disabled={current === total} aria-label="Next slide">
          <Chevron dir={1} />
        </button>
      </nav>

      <p className="cb-sr" aria-live="polite">
        {`Slide ${current} of ${total}: ${slides[current - 1]?.title ?? ""}`}
      </p>
    </main>
  );
}

function Chevron({ dir }: { dir: 1 | -1 }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={dir === 1 ? "M6 3l5 5-5 5" : "M10 3L5 8l5 5"} fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}
