# bytebeat-composer — radio fork

A fork of [SthephanShinkufag/bytebeat-composer](https://github.com/SthephanShinkufag/bytebeat-composer) that adds a manual-radio mode, a per-track rating system, a scrollable bytebeat reference panel, a full-viewport Milkdrop background visualizer, now-playing artwork + notifications, and a byte-exact track analysis pipeline.

Browser-only. Pure static site. Open the URL, click a track, hit Next.

## What's added

- **Radio controls in the toolbar** — ⏮ ⏭ to walk through the full library (any composer library section becomes part of the queue as you expand it).
- **Per-track ratings** — every entry gets 👍 👎 ⭐ chips:
  - 👍 thumbs up — weighted **3× more likely** in shuffle.
  - 👎 thumbs down — excluded from the active pool.
  - ⭐ favorite — pinned to a top-of-scroll Favorites section; shows up across reloads.
- **Shuffle** (🔀) — weighted random next from the active pool.
- **Lock-to-favorites** (⭐🔒) — restrict next/shuffle to only starred tracks. Thumbs ratings are ignored while locked; favorites play in their saved order.
- **Currently-playing highlight + auto-scroll** — the playing row is highlighted in both Favorites and the library; the scroll buffer follows it on Next/Prev. Collapsed ancestor `<details>` (including the upstream's "X more bytebeats" overflow toggles) auto-open so the highlight is always visible.
- **Player-area rating chips** — 👍 👎 ⭐ next to the radio controls operate on the currently-playing track; state mirrors the per-row chips.
- **Bytebeat reference panel** — sliding side panel (the `ref` button or the chevron at the right edge) with operator tables, idiom recipes, mode docs, sample-rate cheat-table, gotchas, famous one-liners. Every "Try" button is verified audible by `scripts/audit-legend.mjs`.
- **Background Milkdrop visualizer** — 👁 toggles a full-viewport [Butterchurn](https://github.com/jberg/butterchurn) animation behind the editor. UI containers go translucent so the visualization bleeds through. **Space** cycles to a random preset (gated on no editable element being focused, so typing space in the editor still inserts a space). 🔁 auto-cycles presets on detected bass kicks (~6s min, ~18s max). On first 👁 enable the four bigger butterchurn-presets packs lazy-load from `vendor/` (~2.5MB extra → ~2700 presets total).
- **Vibing-cat overlay** — 🐱 toggles a 264-frame sprite of the catJAM meme inside the editor canvas, layered above the visualizer and below the code text. Driven by a real-time beat-detection + dance pipeline (spectral-flux or hybrid SuperFlux/Viterbi detectors × Classic / Groove / Expressive dance engines). **Long-press** the 🐱 button to cycle the 6 detector × engine combos. See the catJAM section below for attribution.
- **In-app help** — ❓ pops a modal with the button reference, additions, and credits — useful on mobile where tooltips don't fire.
- **OS media-key wiring** — macOS Now Playing, iOS lock screen, and Android notification controls all route to play/pause/next/previous via `navigator.mediaSession`. A silent looping `<audio>` element keeps the session alive; its pause behavior is platform-specific (desktop pauses it with bytebeat so F7–F9 toggle correctly, mobile keeps it looping through pause so the lock-screen widget and Bluetooth earbuds' play/pause survive a pause). **Caveat:** on desktop, if another audio app (Apple Music, Spotify, VLC…) is actively playing or has the media-key focus, macOS routes hardware keys to it instead. If the play/pause / next / prev keys don't reach this page, close or pause the other app first.
- **Now-playing artwork + track-change notifications** — every track renders on the fly into a 512×512 card (title, author, info line, rating chips, code snippet — `src/track-card.mjs`) used as `mediaSession` artwork (desktop media card, lock screen) and as the icon of a track-change notification. **One Touch Next** option: a single headset/notification press advances instead of the usual double. Card rendering is failure-isolated — any error resolves null and playback is never affected.
- **Track-type library sections + counts** — the library is organized by track type (Bytebeat / Signed / Floatbeat / Funcbeat) with live per-section track counts (`src/library.mjs`).
- **Curate mode** (🧑‍🍳) — disables the 👍 3× shuffle weighting so every track in the active pool is equally likely; for fair reviewing sessions.
- **Floating library buttons** — quick-access FABs for the reference panel, scroll-to-top, and collapse-all sections.
- **Highlighter master toggle** — the live code highlighter (Strudel-style active-code highlighting) can be switched off globally from the UI, not just per-mode.
- **Track analysis pipeline** (dev tool) — byte-exact loop detection with a 4-second evidence floor and confirm/retract re-verification, 5-minute silence scanning with `silenceGap` flagging, symbolic period pre-pass, and a worker-pool CLI (`scripts/analyze-tracks.mjs`) that batch-analyzes the whole library into LOOP / CUTOFF / PRACTICALLY_INFINITE verdicts with confidence scores. Results land on [/analysis.html](analysis.html) — a review page with verdict icons, filters, a symbolic/empirical match badge, and a per-track bytebeat player (sample-accurate time counter that flashes on claimed period multiples) for auditioning verdicts by ear.

## Run locally

```
npm install
npm start                       # rollup → ./build/
python3 -m http.server 8765     # any static server works
```

Open <http://localhost:8765>.

## File layout (additions only)

```
src/radio.mjs           Rating store + queue logic (pure JS, no DOM)
src/track-list.mjs      Favorites panel + chip injection on library entries
src/library.mjs         Library model + per-type track counts
src/track-card.mjs      Track→PNG card rasterizer (mediaSession artwork, notifications)
src/visualizer.mjs      Butterchurn integration + AnalyserNode wiring
src/legend.mjs          Scrollable reference panel
src/analysis/*.mjs      Track analysis pipeline (config, eval, corpus, symbolic,
                        detect, analyze, worker, results — pure JS, Node-auditable)
src/analysis-ui.mjs     Analysis review page logic
src/analysis-player.mjs Player wrapper (composer worklet) for the analysis page
analysis.html           Analysis results review page (dev tool)
vendor/                 Butterchurn UMD bundles (loaded via <script>)
scripts/analyze-tracks.mjs  Batch analysis CLI (worker pool, --diff, --skip)
scripts/audit-radio.mjs     Node unit tests for the radio module
scripts/audit-legend.mjs    Verifies every legend "Try" example produces audio
scripts/audit-analysis.mjs  Node tests for the analysis pipeline (62 assertions)
scripts/audit-track-card.mjs Card markup/rasterizer audits
```

The upstream's `src/`, `data/library/`, `data/songs/`, `style.css`, `index.html`, `rollup.config.mjs` are intact (extended, not replaced).

## Attribution

- **[bytebeat-composer](https://github.com/SthephanShinkufag/bytebeat-composer)** by SthephanShi — the foundation this is built on. MIT.
- **[Butterchurn](https://github.com/jberg/butterchurn)** + **[butterchurn-presets](https://github.com/jberg/butterchurn-presets)** by Jordan Berg — the visualizer. MIT.
- **[viznut](http://countercomplex.blogspot.com/2011/10/algorithmic-symphonies-from-one-line-of.html)** — invented bytebeat in 2011.
- **The Tuesday Night Machines** — beginner's guide that powered much of the legend's prose and example sequencing.
- **Ravary** — RPN guide that informed the operator reference.

Upstream's original README is preserved at [UPSTREAM-README.md](UPSTREAM-README.md).

## Vibing Cat / catJAM sprite

The 264-frame cat sprite (`vendor/cat-sprite.webp`) is derived from the "Vibing Cat" / catJAM internet meme. I am not the original creator of the source footage; the frames were extracted, arranged into a 12×22 sprite atlas, and wired to a real-time beat-detection + dance-engine pipeline so the cat dances to whatever audio the user plays. The atlas is included here in good faith as a transformative, non-commercial, artistic and educational use — to demonstrate audio-DSP techniques (spectral flux, SuperFlux onset detection, Viterbi tempo tracking, phase-locked dance dynamics) rather than to redistribute the source footage as-is.

If you are the original creator or rights-holder of the source footage and would prefer the asset be removed, please open an [issue](https://github.com/noderay3/bytebeat-composer/issues) or email **xaos11@gmail.com** — the sprite will be removed and the site re-deployed promptly.

The rest of the project (source code, dance engines, beat detectors) is MIT-licensed; the cat sprite itself is *not* relicensed by this project, and is included subject to the notice above.

This is a personal judgment call, not legal advice.

## License

MIT, matching upstream — applies to source code only. See the catJAM section above for the sprite atlas.
