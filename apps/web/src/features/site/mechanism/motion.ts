/**
 * The scroll sequence. Loaded with a dynamic import after hydration, only when
 * the motion layout is active (html.cb-motion, no reduced-motion preference).
 *
 * Scroll never drives the beam directly. The scrubbed timeline moves a target
 * skew; a damped spring moves the beam toward it, so the balance swings and
 * settles like an instrument in both scroll directions. Transforms and opacity only.
 */
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger);

/** Timeline positions (0-10) where each beat is fully shown; mirrored by the anchors. */
export const BEAT_AT = { hero: 0, priced: 2.4, skew: 5.0, counterweight: 7.9, verify: 9.3 } as const;
const BEAT_START = [
  ["hero", 0],
  ["priced", 1.0],
  ["skew", 3.1],
  ["counterweight", 5.2],
  ["verify", 8.2],
] as const;
const TOTAL = 10;

// Spring: underdamped (zeta about 0.3) so the beam overshoots and swings before settling.
const STIFF = 38;
const DAMP = 3.6;

export function startMotion(section: HTMLElement): () => void {
  const q = <T extends Element = HTMLElement>(sel: string) => section.querySelector<T>(sel);
  const qa = <T extends Element = HTMLElement>(sel: string) => Array.from(section.querySelectorAll<T>(sel));

  const sticky = q(".cb-sticky");
  const box = sticky?.querySelector<HTMLElement>("[data-scene]") ?? null;
  if (!sticky || !box) return () => {};
  const inBox = <T extends Element = HTMLElement>(sel: string) => box.querySelector<T>(sel);
  const allInBox = <T extends Element = HTMLElement>(sel: string) => Array.from(box.querySelectorAll<T>(sel));

  const beam = inBox("[data-beam]");
  const pointer = inBox("[data-pointer]");
  const pool = inBox('[data-pan="pool"]');
  const book = inBox('[data-pan="book"]');
  if (!beam || !pointer || !pool || !book) return () => {};

  const swaps = allInBox<SVGElement>(".cb-swap");
  const read = inBox(".cb-read");
  const readLine = inBox(".cb-read-line");
  const dispatch = inBox(".cb-dispatch");
  const dispatchLine = inBox(".cb-dispatch-line");
  const order = inBox(".cb-order");
  const orderFill = inBox("[data-order-fill]");
  const orderResting = inBox(".cb-order-state--resting");
  const orderFilled = inBox(".cb-order-state--filled");
  const cw = inBox(".cb-cw");
  const cwBrass = inBox<SVGElement>(".cb-cw-brass");
  const pricedNotes = allInBox('[data-note="priced"]');
  const verifyNotes = allInBox('[data-note="verify"]');
  const poolPriceLabel = inBox(".cb-band-price-label");
  const softTicks = allInBox<SVGPathElement>(".cb-arc-soft");
  const caps = Object.fromEntries(qa("[data-cap]").map((el) => [el.dataset.cap ?? "", el]));
  const railLinks = qa<HTMLAnchorElement>("[data-rail]");

  // The static state attributes would fight the timeline; the timeline owns these now.
  box.removeAttribute("data-notes");
  box.removeAttribute("data-order");
  box.removeAttribute("data-swaps");

  /* ---------- geometry ---------- */
  const geo = { L: 0, kdeg: 0.5, u: 1 };
  const measure = () => {
    const cs = getComputedStyle(box);
    const dw = parseFloat(cs.getPropertyValue("--dw")) || 1200;
    geo.u = box.clientWidth / dw;
    geo.L = (parseFloat(cs.getPropertyValue("--L")) || 450) * geo.u;
    geo.kdeg = parseFloat(cs.getPropertyValue("--kdeg")) || 0.5;
    spring.awake = true;
  };

  /* ---------- the spring ---------- */
  const target = { k: 0 };
  const spring = { theta: 0, vel: 0, awake: true, lastTarget: 0 };

  const render = () => {
    const t = spring.theta;
    const rad = (t * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const L = geo.L;
    beam.style.transform = `rotate(${t.toFixed(3)}deg)`;
    pointer.style.transform = `rotate(${t.toFixed(3)}deg)`;
    // Pans hang plumb from the beam ends: translate only.
    pool.style.transform = `translate3d(${(L * (1 - c)).toFixed(2)}px, ${(-L * s).toFixed(2)}px, 0)`;
    book.style.transform = `translate3d(${(L * (c - 1)).toFixed(2)}px, ${(L * s).toFixed(2)}px, 0)`;
  };

  const step = (_time: number, deltaMs: number) => {
    const goal = -target.k * geo.kdeg;
    if (goal !== spring.lastTarget) {
      spring.lastTarget = goal;
      spring.awake = true;
    }
    if (!spring.awake) return;
    const dt = Math.min(deltaMs / 1000, 1 / 30);
    // two half steps keep the integration stable at low frame rates
    for (let i = 0; i < 2; i++) {
      const h = dt / 2;
      const a = -STIFF * (spring.theta - goal) - DAMP * spring.vel;
      spring.vel += a * h;
      spring.theta += spring.vel * h;
    }
    if (Math.abs(spring.theta - goal) < 0.0015 && Math.abs(spring.vel) < 0.0015) {
      spring.theta = goal;
      spring.vel = 0;
      spring.awake = false;
    }
    render();
  };

  /* ---------- smooth scroll ---------- */
  const lenis = new Lenis({ autoRaf: false, lerp: 0.11 });
  lenis.on("scroll", ScrollTrigger.update);
  const raf = (time: number) => lenis.raf(time * 1000);
  gsap.ticker.add(raf);
  gsap.ticker.lagSmoothing(0);
  gsap.ticker.add(step);

  // In-page links scroll smoothly, then move focus to the target (skip link, header links).
  // Steps of the sequence keep focus on the rail, which stays on screen.
  const onAnchorClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = (e.target as Element | null)?.closest?.('a[href^="#"]');
    const id = link?.getAttribute("href")?.slice(1);
    const el = id ? document.getElementById(id) : null;
    if (!link || !el) return;
    e.preventDefault();
    const isStep = el.classList.contains("cb-anchor") || el === section;
    lenis.scrollTo(el, {
      duration: 1.1,
      onComplete: () => {
        if (isStep) return;
        if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
        el.focus({ preventScroll: true });
      },
    });
    history.replaceState(null, "", `#${id}`);
  };
  document.addEventListener("click", onAnchorClick);

  /* ---------- the sequence ---------- */
  measure();
  render();

  // Layout box of an element without its animated transform (read only on refresh).
  const rest = (el: Element) => {
    const h = el as HTMLElement;
    const prev = h.style.transform;
    h.style.transform = "none";
    const r = el.getBoundingClientRect();
    h.style.transform = prev;
    return r;
  };

  // Where a swap starts: off the left edge of the viewport.
  const swapStartX = (el: Element) => () => -(rest(el).right + 24);
  const isWide = () => window.matchMedia("(min-width: 900px)").matches;
  // Swaps come in above the pool band (between the crossbar and the band), then drop onto the plate.
  const lift = (el: SVGElement) => {
    const r = rest(el);
    const body = el.parentElement?.getBoundingClientRect();
    const top = body ? r.top - body.top : 0;
    return top + (isWide() ? 52 : 40) * geo.u;
  };

  // Offset from the counterweight's resting spot back up to the order plate.
  const cwFrom = () => {
    if (!order || !cw) return { x: 0, y: 0 };
    const o = rest(order);
    const w = rest(cw);
    return { x: o.left + o.width * 0.5 - (w.left + w.width / 2), y: o.top + o.height / 2 - (w.top + w.height / 2) };
  };

  const tl = gsap.timeline({ defaults: { ease: "none" }, paused: true });

  const capIn = (id: string, at: number) => {
    const el = caps[id];
    if (!el) return;
    tl.fromTo(el, { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 0.3, ease: "power2.out" }, at);
  };
  const capOut = (id: string, at: number) => {
    const el = caps[id];
    if (!el) return;
    tl.to(el, { autoAlpha: 0, y: -14, duration: 0.25, ease: "power2.in" }, at);
  };

  gsap.set(swaps, { autoAlpha: 0 });
  gsap.set([...pricedNotes, ...verifyNotes], { autoAlpha: 0 });
  if (read) gsap.set(read, { autoAlpha: 0 });
  if (dispatch) gsap.set(dispatch, { autoAlpha: 0 });
  if (readLine) gsap.set(readLine, { scaleX: 0 });
  if (dispatchLine) gsap.set(dispatchLine, { scaleX: 0 });
  if (order) gsap.set(order, { autoAlpha: 0 });
  if (orderFill) gsap.set(orderFill, { autoAlpha: 0 });
  if (orderFilled) gsap.set(orderFilled, { display: "inline", autoAlpha: 0 });
  if (cwBrass) gsap.set(cwBrass, { opacity: 1 });
  if (cw) gsap.set(cw, { autoAlpha: 0 });

  // Beat 1 -> 2: the hero copy steps aside.
  capOut("hero", 0.55);

  // Beat 2: a swap arrives and is priced from the book, read in the same block.
  capIn("priced", 1.0);
  const enter = (el: SVGElement, at: number, k: number) => {
    tl.fromTo(
      el,
      { autoAlpha: 0, x: swapStartX(el), y: () => -lift(el) },
      { autoAlpha: 1, x: 0, y: () => -lift(el), duration: 0.55, ease: "power2.out", immediateRender: false },
      at,
    );
    return (dropAt: number) => {
      tl.to(el, { y: 0, duration: 0.28, ease: "power2.in" }, dropAt);
      tl.to(target, { k, duration: 0.02 }, dropAt + 0.28);
    };
  };
  const drop1 = enter(swaps[0], 1.15, 4);
  if (read && readLine) {
    tl.set(read, { autoAlpha: 1 }, 1.55);
    tl.fromTo(readLine, { scaleX: 0 }, { scaleX: 1, duration: 0.4, ease: "power1.inOut" }, 1.55);
  }
  tl.to(pricedNotes, { autoAlpha: 1, duration: 0.3, stagger: 0.08 }, 1.9);
  if (poolPriceLabel) tl.to(poolPriceLabel, { autoAlpha: 0, duration: 0.2 }, 1.9);
  drop1(2.55);
  tl.to(pricedNotes, { autoAlpha: 0, duration: 0.25 }, 2.85);
  if (poolPriceLabel) tl.to(poolPriceLabel, { autoAlpha: 1, duration: 0.2 }, 2.95);
  if (read) tl.to(read, { autoAlpha: 0, duration: 0.25 }, 2.85);
  capOut("priced", 2.85);

  // Beat 3: more one-sided flow; the pointer passes the soft band.
  capIn("skew", 3.1);
  enter(swaps[1], 3.3, 8)(3.85);
  enter(swaps[2], 4.1, 12)(4.65);
  if (softTicks.length) tl.to(softTicks, { strokeWidth: 3, duration: 0.15 }, 4.4);
  capOut("skew", 5.2);

  // Beat 4: the counterweight. Dispatched through CoreWriter, rests on the book, fills, drops.
  capIn("counterweight", 5.2);
  if (dispatch && dispatchLine) {
    tl.set(dispatch, { autoAlpha: 1 }, 5.45);
    tl.fromTo(dispatchLine, { scaleX: 0 }, { scaleX: 1, duration: 0.45, ease: "power1.inOut" }, 5.45);
  }
  if (order) tl.to(order, { autoAlpha: 1, duration: 0.25 }, 5.95);
  if (dispatch) tl.to(dispatch, { autoAlpha: 0, duration: 0.3 }, 6.5);
  if (orderFill) tl.to(orderFill, { autoAlpha: 1, duration: 0.2 }, 6.85);
  if (orderResting && orderFilled) {
    tl.to(orderResting, { autoAlpha: 0, duration: 0.12 }, 6.85);
    tl.to(orderFilled, { autoAlpha: 1, duration: 0.12 }, 6.92);
  }
  if (cw) {
    tl.fromTo(
      cw,
      { autoAlpha: 0, x: () => cwFrom().x, y: () => cwFrom().y, scale: 0.7 },
      { autoAlpha: 1, duration: 0.12, immediateRender: false },
      7.05,
    );
    tl.to(cw, { scale: 1, x: 0, duration: 0.2, ease: "power1.out" }, 7.1);
    tl.to(cw, { y: 0, duration: 0.32, ease: "power2.in" }, 7.12);
    tl.to(target, { k: 0, duration: 0.02 }, 7.44);
  }
  if (order) tl.to(order, { autoAlpha: 0, duration: 0.25 }, 7.2);
  if (softTicks.length) tl.to(softTicks, { strokeWidth: 1.5, duration: 0.15 }, 7.44);
  capOut("counterweight", 8.15);

  // Beat 5: where every number comes from.
  capIn("verify", 8.2);
  tl.to(verifyNotes, { autoAlpha: 1, duration: 0.35, stagger: 0.1 }, 8.4);
  tl.to({}, { duration: 0.3 }, TOTAL - 0.3); // hold to the end

  /* ---------- rail ---------- */
  let current = "";
  const setRail = (progress: number) => {
    const t = progress * TOTAL;
    let id: string = BEAT_START[0][0];
    for (const [name, start] of BEAT_START) if (t >= start - 0.15) id = name;
    if (id === current) return;
    current = id;
    for (const a of railLinks) {
      if (a.dataset.rail === id) a.setAttribute("aria-current", "step");
      else a.removeAttribute("aria-current");
    }
  };

  const st = ScrollTrigger.create({
    trigger: section,
    start: "top top",
    end: "bottom bottom",
    animation: tl,
    scrub: 0.6,
    invalidateOnRefresh: true,
    onUpdate: (self) => setRail(self.progress),
    onRefresh: (self) => {
      measure();
      setRail(self.progress);
    },
  });
  setRail(0);

  const onResize = () => {
    measure();
    render();
  };
  const ro = new ResizeObserver(onResize);
  ro.observe(box);

  // Fonts change the beam's width; refresh once they are in.
  if (document.fonts?.ready) void document.fonts.ready.then(() => ScrollTrigger.refresh());

  return () => {
    document.removeEventListener("click", onAnchorClick);
    ro.disconnect();
    st.kill();
    tl.kill();
    gsap.ticker.remove(step);
    gsap.ticker.remove(raf);
    lenis.destroy();
    const touched: Element[] = [
      beam,
      pointer,
      pool,
      book,
      ...swaps,
      ...pricedNotes,
      ...verifyNotes,
      ...Object.values(caps),
      ...softTicks,
    ];
    for (const el of [read, readLine, dispatch, dispatchLine, order, orderFill, orderResting, orderFilled, cw, cwBrass, poolPriceLabel]) {
      if (el) touched.push(el);
    }
    gsap.set(touched, { clearProps: "all" });
    for (const el of [beam, pointer, pool, book]) el.style.transform = "";
  };
}
