// Paced anchor scroll: when an in-page link is clicked from inside the splash
// and its target lies past the splash, play the rest of the scrubbed sequence
// at a watchable pace first, then glide into the target section. Native smooth
// scrolling would cross the whole splash in a fraction of a second.
//
// Falls back to normal anchor behaviour when motion is reduced, when the
// splash is not running the canvas sequence, or when the click starts below
// the splash. Any user scroll input (wheel, touch, keys, pointer) cancels the
// glide and hands control back immediately; so does Back/Forward.

const DEFAULTS = {
  splashPaceMs: 4000, // time to cross the full splash scroll range
  minSplashMs: 700,   // floor when only a sliver of the splash remains
  settleMs: 650,      // glide from splash end into the target section
};

const easeInSine = (t) => 1 - Math.cos((t * Math.PI) / 2);
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
// Ease in so the start doesn't jolt, then hold a steady pace through the
// sequence so every frame gets screen time.
const splashEase = (t) => (t < 0.15 ? 0.15 * easeInSine(t / 0.15) : t);

export function installPacedAnchorScroll({
  splash,
  links,
  splashPaceMs = DEFAULTS.splashPaceMs,
  minSplashMs = DEFAULTS.minSplashMs,
  settleMs = DEFAULTS.settleMs,
} = {}) {
  if (!splash || !links) return () => {};
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const root = document.documentElement;
  let active = null; // the running glide's state, or null

  const splashEnd = () => splash.offsetTop + splash.offsetHeight - innerHeight;
  const splashRunning = () =>
    !reduced.matches && splash.dataset.mode === "canvas-sequence";

  const targetTop = (el) => {
    const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
    return Math.max(0, el.getBoundingClientRect().top + scrollY - margin);
  };

  // `to` is re-evaluated every frame so a resize or layout change mid-glide
  // still lands on the live position. `guard` returning false aborts.
  function tween(from, to, ms, ease, state, guard) {
    return new Promise((resolve) => {
      const start = performance.now();
      const step = (now) => {
        if (state.done) return resolve(false);
        if (guard && !guard()) return resolve(false);
        const t = Math.min(1, (now - start) / ms);
        scrollTo(0, from + (to() - from) * ease(t));
        if (t < 1) requestAnimationFrame(step);
        else resolve(true);
      };
      requestAnimationFrame(step);
    });
  }

  const STOP_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown", "popstate"];

  function startGlide() {
    const state = { done: false };
    const prevBehavior = root.style.scrollBehavior;
    // Ends the glide synchronously: listeners off, scroll-behavior restored,
    // ownership released, so a following glide starts from a clean slate.
    state.end = () => {
      if (state.done) return;
      state.done = true;
      root.style.scrollBehavior = prevBehavior;
      STOP_EVENTS.forEach((e) => removeEventListener(e, state.end));
      if (active === state) active = null;
    };
    STOP_EVENTS.forEach((e) => addEventListener(e, state.end, { passive: true }));
    // Per-step scrollTo must be instant; CSS smooth scrolling would fight it.
    root.style.scrollBehavior = "auto";
    active = state;
    return state;
  }

  async function glide(target) {
    const state = startGlide();
    const start = scrollY;
    const range = Math.max(1, splash.offsetHeight - innerHeight);
    const remaining = Math.max(0, splashEnd() - start);
    const splashMs = Math.max(minSplashMs, splashPaceMs * (remaining / range));
    const crossed = await tween(start, splashEnd, splashMs, splashEase, state, splashRunning);
    if (state.done) return; // cancelled by the user or a newer glide
    if (!crossed) {
      // The splash dropped to static mid-glide (reduced motion switched on,
      // or frames failed) and its height changed: hand over to native scroll.
      state.end();
      target.scrollIntoView({ behavior: reduced.matches ? "instant" : "smooth" });
      focusTarget(target);
      return;
    }
    const motionOk = () => !reduced.matches;
    const settled = await tween(scrollY, () => targetTop(target), settleMs, easeOutCubic, state, motionOk);
    if (state.done) return;
    if (!settled) scrollTo({ top: targetTop(target), behavior: "instant" }); // reduced motion turned on
    focusTarget(target);
    state.end();
  }

  function focusTarget(target) {
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  }

  const onClick = (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.currentTarget;
    const hash = link.getAttribute("href");
    if (!hash || hash.length < 2 || hash[0] !== "#") return;
    const target = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!target) return;
    if (reduced.matches) return;
    if (splash.dataset.mode !== "canvas-sequence") return;
    const end = splashEnd();
    if (scrollY >= end - 2) return; // already past the splash
    if (targetTop(target) <= end) return; // target is inside/above the splash
    event.preventDefault();
    if (active) active.end();
    // Push before moving so Back returns to where the visitor clicked from;
    // a later Back (popstate) cancels the glide.
    if (location.hash !== hash) history.pushState(null, "", hash);
    glide(target);
  };

  links.forEach((a) => a.addEventListener("click", onClick));
  return () => {
    if (active) active.end();
    links.forEach((a) => a.removeEventListener("click", onClick));
  };
}
