# AGENTS.md — bytebeat-radio

Browser-only bytebeat player ("bytebeat-radio"). This directory is the **primary
workspace** for it. The old macOS CodeRadio app is a separate, legacy project and
is not developed here.

## What ships

This is a fork of [SthephanShinkufag/bytebeat-composer](https://github.com/SthephanShinkufag/bytebeat-composer)
that adds radio mode, per-track rating, a bytebeat reference panel, a Butterchurn
background visualizer, and a vibing-cat overlay.

- GitHub: `noderay3/bytebeat-composer` (origin, branch `main`)
- Upstream: `SthephanShinkufag/bytebeat-composer`
- Live site: **https://bytebeat-radio.pages.dev**
- The "Bytebeat Radio" Chrome app loads that URL, so a change reaches users only
  after **push → Actions deploy → app reload**.

## Build & deploy

```sh
npm install
npm start                      # rollup → ./build/
python3 -m http.server 8765    # preview: http://localhost:8765
```

- `build/` is **committed and shipped as-is** (Cloudflare Pages does not build).
  Edit `src/`, run `npm start`, and commit **both** `src/` and the rebuilt `build/`.
  Never hand-edit `build/`.
- Push to `main` → `.github/workflows/deploy.yml` → Cloudflare Pages project
  `bytebeat-radio`. No local deploy step is needed.
- If a change is not in `build/`, it is not live, even if `src/` is pushed.

## Verify before claiming done

```sh
node scripts/audit-radio.mjs     # rating/queue logic (27 assertions)
node scripts/audit-legend.mjs    # every legend "Try" example must be audible
npx eslint .
```

- The audits import modules straight from `src/`; they do not need a build.
- Headless Chromium/WebKit have **no real audio device**, so worklet/PCM and
  live-highlight ticks never fire headless. Drive those paths with
  `page.evaluate`; verify visual/audio behavior by asking the user.
- Bytebeat operator semantics are **JavaScript** (wrapping `&+`, `&*`, `&<<`,
  logical `>>>`, 8-bit truncation after evaluation), **not C**. The corpus was
  tuned against JS reference players.

## Layout

```
src/            app source; bundle entry points are index.mjs, theme.js, audio-processor.mjs
  radio.mjs     rating store + queue logic — pure JS, no DOM (keep it importable by audits)
  track-list.mjs, visualizer.mjs, legend.mjs, editor.mjs, highlighter.mjs, ...
  dance/        ported DanceEngine (see comment in engine-v3.mjs for the Swift origin)
build/          committed rollup output — do not edit by hand
data/           song corpus
vendor/         Butterchurn + preset UMD bundles (third-party, do not modify)
scripts/        dev/regression scripts (audit-*, probe-*, analyze-*)
index.html, style.css, favicon.png
```

## Conventions

- Tabs for indentation; ESLint enforces style (`max-len` 110, no dangling commas,
  `arrow-parens: as-needed`). Run `npx eslint .` before committing.
- Keep DOM-free logic (ratings, queue, serialization) in plain `.mjs` modules so
  the Node audits can import it.
- Commit `src/` and `build/` together, with a descriptive message.
- Do not commit `node_modules/`, `_deploy/`, or `.wrangler/` (all gitignored).

## Do not

- Do not reintroduce absolute paths under `~/claude/`. This project lives at
  `~/opencode/bytebeat-radio` and must stand on its own.
- Do not modify vendored third-party bundles in `vendor/`.
- Do not put native macOS/Swift work here; that belongs to the legacy CodeRadio
  project.
