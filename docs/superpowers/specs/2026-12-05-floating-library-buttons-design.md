# Floating library buttons + reference panel rework — short design (2026-12-05)

## Intent

The reference panel's collapsed state is a 22px strip pinned over the
library's scrollbar. Replace the strip with a floating button stack, and
add two library conveniences while there.

## Design

### Floating button stack (`#library-fabs`, new)

- Three 40px circular buttons, `position: fixed`, bottom-right, stacked
  vertically, offset ~28px from the right edge (clear of the scrollbar),
  10px gaps.
- Semi-transparent background (matches settings-card `rgba` style);
  icons ~70% opacity, full on hover; `title` + `aria-label` each.
- Top to bottom:
  1. **Document icon** — toggles the reference panel (`legend.toggle()`).
  2. **Up arrow** — smooth-scroll `#container-scroll` to top.
  3. **Double chevron up** — collapse all open `.library-content`
     sections. Outer sections only; nested per-author "N more
     bytebeats" toggles stay open (radio.Next relies on them).
- Icons: inline SVGs matching the existing chevron aesthetic.
- Hidden in compact mode (`body.compact-mode`) — the library is hidden
  there, buttons would be dead. (Builder call.)

### Reference panel rework (`#legend-panel`, `src/legend.mjs`, `style.css`)

- Collapsed state = fully hidden: `transform: translateX(100%)` +
  `visibility: hidden` (keeps the width transition smooth; content
  unclickable while hidden). No more 22px strip → scrollbar unobstructed.
- The chevron handle stays inside the open panel on its left edge —
  loses the vertical "reference" label, becomes a pure collapse control.
  Chevron rotation logic unchanged (`is-collapsed` class still drives
  everything; `legend.open()/close()` unchanged).
- Width, resizer, persisted width all unchanged.

### Cleanup

- Remove the redundant toolbar "ref" button (`#control-legend`) and its
  click-dispatch case — user-confirmed ("didn't make sense where it
  was").

## Non-goals

- No keyboard shortcuts for the new buttons.
- No change to legend content or `scripts/audit-legend.mjs`.
- No persistence of stack position.
- No change to nested songs-toggle behavior.

## Verification reality

All DOM/visual — no pure logic to audit (legend content audit
unaffected). Verification = build + audits green + user visual check,
per the standing no-DOM-harness convention.
