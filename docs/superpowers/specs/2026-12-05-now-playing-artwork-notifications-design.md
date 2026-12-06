# Now-playing artwork + track-change notifications — short design (2026-12-05)

## Intent

Make the desktop media card look like a real song card and let users get an
OS toast when the radio starts a new track — even when the browser tab is
in the background.

## Context

Media Session is already fully implemented (src/index.mjs setupMediaSession):
play/pause/next/prev handlers, One Touch Next, backing silent-audio element,
metadata sync. Two gaps: no `artwork` on `MediaMetadata` (desktop cards show
a blank square), and no track-change notifications. User is on Chrome/macOS.

## Design

### 1. Track card renderer (`src/track-card.mjs`, new)

- `renderTrackCard(track, opts) → Promise<string dataURL>` — rasterizes a
  card that mirrors the library entry look:
  - Title (name, else description, else truncated code — same fallback
    order as `_updateMediaMetadata`)
  - "by author" line
  - Info line: mode · sampleRate Hz (+ favorite/rating state as static
    chips: ⭐ / 👍 / 👎)
  - Truncated single-line code snippet in monospace
- Implementation: build self-contained card markup with **inline styles**
  (theme colors resolved via `getComputedStyle` at render time — no
  external CSS inside the SVG), wrap in `<svg><foreignObject>`, load as
  Image, draw to a 512×512 canvas (card centered on the theme background
  color), return `canvas.toDataURL('image/png')`.
- Rejected: hand-drawn canvas card (reimplements styling, drifts);
  vendored html2canvas (~100 KB for one thumbnail).
- Must escape all track-derived text (title/author/description come from
  the corpus — treat as untrusted).
- Graceful failure: any render error resolves to `null`; callers skip
  artwork silently. The card must never break playback or metadata.

### 2. Artwork wiring (src/index.mjs)

- `_updateMediaMetadata()` sets metadata immediately (unchanged), then
  kicks off `renderTrackCard` async; when it resolves, re-set
  `metadata = new MediaMetadata({ ...same fields, artwork: [{ src: dataURL,
  sizes: '512x512', type: 'image/png' }] })`. Guard: only apply if the
  current track is still the one rendered (avoid a stale async swap).
- Only render when the session can use it (`'mediaSession' in navigator`).

### 3. "Notify on track change" setting (default OFF)

- Settings card (switch style, matching Compact UI): title
  "Notify on track change", desc: "Show a system notification when the
  radio starts a new track — even when the browser is in the background.
  You'll be asked to allow notifications once."
- Persistence: `coderadio.notifyTrackChange` ('1'/'0'), default off.
- First enable: `Notification.requestPermission()` — 'denied' → toggle
  snaps back (same pattern as the track-type last-checkbox guard).
- On each `current` event while `isPlaying` and setting on (skip boot
  restore — fires only under the play gesture path):
  - `new Notification(title, { body: 'by author', icon: cardDataURL,
    tag: 'coderadio-now-playing', silent: true })`
  - `setTimeout(() => n.close(), 5000)` — deterministic 5 s toast; tag
    replacement means each track swaps the previous one out.
- No-op where `Notification` is unsupported.

## Non-goals

- No `setPositionState` / seekbar (bytebeat tracks have no fixed duration
  in radio mode).
- No `requireInteraction` (persistent notifications).
- No notification when the tab is visible vs hidden distinction — always
  notify while playing (simple, predictable; user asked for exactly this).
- No artwork in the legacy macOS CodeRadio app.

## Verification reality

Card rendering is DOM/canvas — no Node harness (standing convention);
`renderTrackCard`'s pure parts (markup building, text truncation, escaping)
CAN be Node-audited if the builder is DOM-free until the rasterize step.
Verification: audits + user visual check (Chrome media card artwork,
notification toast on track change while backgrounded).
