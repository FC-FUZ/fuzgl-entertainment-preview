# Splash frame-pacing measurements

Method: `references/frame-pacing-and-capture.md` from `parallax-web-design`, driven
through the `chrome-devtools` MCP server. Scroll driven from script over the splash
section's own scroll range (not the document), fixed duration, so runs are comparable.

Measured 2026-09-04 against `site/` served statically on localhost, `hf-build` sequence
(240 frames, desktop 33 MiB / mobile 19 MiB).

Host display is 144Hz, so `avgFps` ceilings at ~144 rather than 60.

## The metric that matters

`avgFps` is not the headline number here. The rAF loop stays smooth even when the
animation is visibly frozen, because when a frame image has not downloaded yet the
controller paints the *nearest decoded* frame instead and records the requested frame
as rendered. `getDebugState().renderedFrame` therefore never reports staleness —
it is set from the requested index regardless of which image was actually painted
([`site/lib/scheduler.js:52`](../../site/lib/scheduler.js#L52), draw fallback at
[`site/parallax-splash.js:159`](../../site/parallax-splash.js#L159)).

So these runs measure **distinct images actually painted to the canvas**, by hashing a
scanline of canvas pixels every rAF tick. `distinct / frameCount` is the real
smoothness number; `longestHold` is how long a single image stayed on screen.

## Results

| Scenario | avgFps | p95 | stalls | distinct painted | longest hold |
|---|---|---|---|---|---|
| Desktop 1440x900 DPR1, warm, no throttle | 143.4 | 7.1ms | 0 | **236 / 240** | 56ms |
| Desktop DPR2 (retina), warm, no throttle | 143.6 | 7.1ms | 0 | 236 / 240 | — |
| Desktop, warm, 4x CPU | 128.2 | 13.9ms | 0 | — | — |
| **Desktop cold, Fast 4G, 4x CPU** | 28.8 | 48.6ms | 4 | **13 / 240** | **5311ms** |
| **Mobile 390x844 cold, Fast 4G, 4x CPU** | 28.7 | 48.7ms | 2 | **11 / 240** | **5364ms** |
| Mobile cold, Fast 4G, 4x CPU, 12s scroll | 79.5 | 27.9ms | 1 | 31 / 240 | 10107ms |

**Warm desktop is excellent** — 236 of 240 frames painted, no stalls, no hold longer
than one 60Hz frame. The renderer, scheduler and DPR handling are not the problem.

**Cold on a throttled connection the splash is not an animation.** Eleven images out
of 240, with a single image held for 5.4 seconds of a 6-second scroll. The page reports
healthy frame rates the entire time. A slower, more realistic 12-second scroll does not
fix it — it makes the hold longer (10.1s), because the loader falls further behind.

## Cause

Not decode, not draw, not memory pressure at rest. The loader keeps a window of
`preloadAhead: 12` / `preloadBehind: 4` frames at `maxConcurrency: 4`
([`site/lib/frame-loader.js:9-12`](../../site/lib/frame-loader.js#L9-L12)). A 6-second
pass over 240 frames needs 40 frames/sec; a 12-second pass needs 20. On Fast 4G at
~85 KiB/frame (mobile) the loader sustains well under that, so the anchor outruns the
window immediately and never recovers.

Secondary: the desktop decoded working set is 14.7 MiB/frame (2560x1440 RGBA), so the
384 MiB budget holds 27 of 240 frames. Every pass re-decodes most of the sequence.

## Fixes tested

Both measured on a cold origin, mobile, Fast 4G, 4x CPU, 12s scroll:

| Variant | distinct painted | longest hold | stalls |
|---|---|---|---|
| Stock (240 frames, ahead 12 / conc 4) | 31 / 240 | 10107ms | 1 |
| 240 frames, `preloadAhead: 64`, `maxConcurrency: 10` | 130 / 240 | 429ms | 22 |
| **120 frames, stock preload window** | **120 / 120** | **130ms** | **1** |

**Halving the mobile frame count wins outright.** Every frame in the sequence painted,
no hold over 130ms, no added CPU cost. It beats the widened preload window on every
axis — the window fix buys continuity but pays 22 stalls for it, because ten concurrent
WebP decodes compete with the compositor.

It wins twice over: half the bytes, and each frame covers twice the scroll distance, so
the same 12-frame window buys twice the runway.

At a faster 6-second scroll the 120-frame build still holds: 76 / 120 painted, longest
hold 261ms.

## Recommended

1. **Re-encode the mobile profile at 120 frames.** Largest effect, no code change.
2. **Consider 120–160 for desktop too.** Desktop cold is just as bad (13 / 240); it only
   looks fine because measurement usually happens on a warm cache.
3. **Drop desktop frames to 1920x1080.** The canvas is 1425x900; 2560x1440 is ~3.2x the
   pixels ever displayed at DPR1, and it is what limits the cache to 27 frames.
4. **Raise `preloadAhead` modestly** (12 → 24) *after* the frame count drops. Do not
   pair a wide window with a high `maxConcurrency` — that is what produced the 22 stalls.
5. **Ship one sequence, not two.** `public/frames` (Remotion, 21 MiB) and `hf-build`
   (Higgsfield, 52 MiB) are both committed; only `hf-build` is referenced. That is 143 MiB
   in the repo to serve 52 MiB.

## After the rebuild (2026-09-05)

Re-extracted from the Higgsfield 4K master (`hf-backstage-4k.mp4`, 3840x2160, 24fps,
241 frames) with `extract_frames.py` + `build_manifest.py`:

| | before | after |
|---|---|---|
| desktop | 240 frames, 2560x1440, q92, 33 MiB | **120 frames, 1920x1080, q85, 12.0 MiB** |
| mobile | 240 frames, 1080x1920, q84, 19 MiB | **120 frames, 1080x1920, q85, 8.9 MiB** |
| sequence total | 52 MiB | **21 MiB** |

Cold, Fast 4G, 4x CPU, 12s scroll — the scenario that was failing:

| Scenario | avgFps | p95 | stalls | distinct painted | longest hold |
|---|---|---|---|---|---|
| Desktop cold — before | 28.8 | 48.6ms | 4 | 13 / 240 | 5311ms |
| **Desktop cold — after** | 105.9 | 27.8ms | 4 | **119 / 120** | **151ms** |
| Mobile cold — before | 79.5 | 27.9ms | 1 | 31 / 240 | 10107ms |
| **Mobile cold — after** | 97.6 | 34.7ms | 15 | **119 / 120** | **174ms** |

Regression checks:

| Scenario | avgFps | p95 | stalls | distinct painted | longest hold |
|---|---|---|---|---|---|
| Desktop warm, unthrottled, 6s | 144.0 | 7.1ms | 0 | 119 / 120 | 83ms |
| Desktop cold, fast 6s scroll | 70.9 | 34.8ms | 2 | 80 / 120 | 282ms |

The longest hold drops from 5.3–10.1 seconds to under 200ms. Warm desktop is unchanged
(zero stalls, worst frame 7.6ms).

Mobile's stall count rose from 1 to 15. That is the cost of actually painting every
frame instead of holding one image — decode work that previously never happened. p95
stays at 34.7ms and no hold exceeds 174ms, so it is the right trade.

### What was tried and rejected

- **160 desktop frames** (16.2 MiB): only 54 / 160 painted cold, 1686ms worst hold.
  Better than 240 but not good enough.
- **160 frames + `preloadAhead: 24` / `maxConcurrency: 6`**: 81 / 160 painted and stalls
  down to 3, but a 5118ms outlier hold remained. Widening the window does not fix a
  payload the connection cannot deliver.

Frame count is the lever that works. No loader config change was needed — `preloadAhead`
stays at its default 12.

### Tradeoff accepted

120 frames scrubs a 24fps source at half its temporal resolution. Motion density is
visibly lower than the 240-frame build when the sequence is warm and scrolled slowly.
That is a deliberate exchange: the 240-frame version only ever looked better to viewers
whose cache was already warm, which excludes every first-time visitor.

Verified in-browser at 1440x900 and 390x844: renders correctly mid-scroll (frame 71/120
desktop, 65/120 mobile), zero console messages.

### Verified on the live deployment

Measured against https://fc-fuz.github.io/fuzgl-entertainment-preview/site/ after
deploy — real TLS, real CDN, Fast 4G + 4x CPU, 12s scroll, cold:

| Scenario | avgFps | p95 | stalls | distinct painted | longest hold |
|---|---|---|---|---|---|
| Live cold desktop | 98.8 | 34.7ms | 4 | 97 / 120 | 455ms |
| Live cold mobile | 99.7 | 34.7ms | 2 | 120 / 120 | 130ms |

Desktop is modestly worse live than on localhost (97/120 vs 119/120, 455ms vs 151ms) —
TLS handshakes and CDN round-trips land on top of the emulated 4G budget. Still far
inside the thresholds, and a world away from 13/240 at 5311ms.

Note: GitHub Pages serves frames with `Cache-Control: max-age=600`. Ten minutes is short
for immutable content — a return visitor past that window revalidates all 120 frames.
Not fixable from this repo; it would need a CDN in front with a longer TTL.

## Reproducing

```bash
python -m http.server 8931 --bind 127.0.0.1     # from repo root, then open /site/
```

Drive with Recipe A/C from `references/frame-pacing-and-capture.md`. Use a fresh port
per cold run — Chrome caches frame URLs, and a reload is not a cold test.
