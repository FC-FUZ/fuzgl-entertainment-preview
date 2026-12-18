// Paced anchor scroll: when an in-page link is clicked from inside the splash
// and its target lies past the splash, play the rest of the scrubbed sequence
// at a watchable pace first, then glide into the target section. Native smooth
// scrolling would cross the whole splash in a fraction of a second.
//
// Falls back to normal anchor behaviour when motion is reduced, when the
// splash is not running the canvas sequence, or when the click starts below
// the splash. Any user scroll input (wheel, touch, keys, pointer) cancels the
// glide and hands control back immediately.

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
  let active = null; // { cancel }

  const splashEnd = () => splash.offsetTop + splash.offsetHeight - innerHeight;

  const targetTop = (el) => {
    const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
    return Math.max(0, el.getBoundingClientRect().top + scrollY - margin);
  };

  function tween(from, to, ms, ease, state) {
    return new Promise((resolve) => {
      const start = performance.now();
      const step = (now) => {
        if (state.cancelled) return resolve(false);
        const t = Math.min(1, (now - start) / ms);
        scrollTo(0, from + (to - from) * ease(t));
        if (t < 1) requestAnimationFrame(step);
        else resolve(true);
      };
      requestAnimationFrame(step);
    });
  }

  async function glide(target, hash) {
    const state = { cancelled: false };
    const prevBehavior = root.style.scrollBehavior;
    const stopEvents = ["wheel", "touchstart", "keydown", "pointerdown"];
    const cancel = () => { state.cancelled = true; };
    stopEvents.forEach((e) => addEventListener(e, cancel, { passive: true }));
    active = { cancel };
    // Per-step scrollTo must be instant; CSS smooth scrolling would fight it.
    root.style.scrollBehavior = "auto";

    try {
      const start = scrollY;
      const end = splashEnd();
      const range = Math.max(1, splash.offsetHeight - innerHeight);
      const remaining = Math.max(0, end - start);
      const splashMs = Math.max(minSplashMs, splashPaceMs * (remaining / range));
      const done = await tween(start, end, splashMs, splashEase, state);
      // Target measured after the splash pass, in case layout shifted.
      if (done) await tween(scrollY, targetTop(target), settleMs, easeOutCubic, state);
      if (!state.cancelled) {
        history.pushState(null, "", hash);
        if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
        target.focus({ preventScroll: true });
      }
    } finally {
      root.style.scrollBehavior = prevBehavior;
      stopEvents.forEach((e) => removeEventListener(e, cancel));
      active = null;
    }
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
    if (active) active.cancel();
    glide(target, hash);
  };

  links.forEach((a) => a.addEventListener("click", onClick));
  return () => {
    if (active) active.cancel();
    links.forEach((a) => a.removeEventListener("click", onClick));
  };
}
