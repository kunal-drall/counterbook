"use client";

import { useEffect } from "react";

const QUERY = "(prefers-reduced-motion: no-preference)";

/**
 * Starts the scroll sequence after hydration. The motion layout class is set by an
 * inline head script before first paint; this loads GSAP, ScrollTrigger and Lenis
 * on demand and falls back to the static layout if anything fails.
 */
export function MotionLoader({ sectionId }: { sectionId: string }) {
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia(QUERY);
    let stop: (() => void) | null = null;
    let token = 0;

    const start = () => {
      const section = document.getElementById(sectionId);
      if (!section) return;
      const mine = ++token;
      root.classList.add("cb-motion");
      import("./motion")
        .then((m) => {
          if (mine !== token) return;
          stop = m.startMotion(section);
        })
        .catch(() => {
          root.classList.remove("cb-motion");
        });
    };
    const end = () => {
      token++;
      stop?.();
      stop = null;
      root.classList.remove("cb-motion");
    };

    if (mq.matches) start();
    else end();

    const onChange = () => {
      if (mq.matches) start();
      else end();
    };
    mq.addEventListener("change", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
      token++;
      stop?.();
      stop = null;
    };
  }, [sectionId]);

  return null;
}

/** Runs in <head> before first paint, so the first frame already has the right layout. */
export const MOTION_BOOT = `try{if(matchMedia('${QUERY}').matches)document.documentElement.classList.add('cb-motion')}catch(e){}`;
