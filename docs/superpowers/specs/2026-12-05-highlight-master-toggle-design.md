# Code highlighting master toggle — short design (2026-12-05)

## Intent

Give users a single settings switch to turn all live code highlighting off
(default on). While there, rewrite the four per-mode descriptions so they
explain exactly what the user will see, and render the per-mode toggles as
checkboxes instead of switch sliders (user request).

## Approaches considered

1. **Master flag on the Highlighter** (picked) — `highlighter.master = true`;
   the existing `enabled` getter becomes `master && (ternary || …)`, which
   already gates `tick()`. Minimal surface, reuses the proven persistence
   pattern of the four existing keys.
2. Turn off all four toggles programmatically — destroys the user's
   per-mode choices; rejected.
3. No master toggle (uncheck all four) — tedious and hides intent; the
   user explicitly asked for an option.

## Design

- `src/highlighter.mjs`:
  - `this.master = true` in the constructor.
  - `get enabled()` → `this.master && (this.ternary || this.shortCircuit ||
    this.bitShift || this.operatorGlow)`.
  - `updateCode()`: early-return `false` when `!this.master` (skip the
    Lezer parse — pure perf, no behavior change since `tick()` was already
    gated).
- `index.html`:
  - New settings card **above** the four highlight cards: switch
    `setting-hl-master`, default `checked`, title "Code highlighting", desc
    "Master switch for all live code highlighting. Individual modes below
    keep their settings."
  - The four per-mode cards swap their switch-slider markup for a checkbox
    (accent `#2e8b57`, matching `.coderadio-type-checks` styling).
  - Rewritten per-mode descriptions (exact rendering, verified against
    `tick()`):
    - Ternary: "While playing, each <code>condition ? a : b</code> shows a
      diagonal-stripe highlight behind the branch currently sounding —
      green when the condition is true, blue when false. Follows the music
      live."
    - Short-circuit: "Highlights the right-hand side of <code>&amp;&amp;</code> /
      <code>||</code> only at the moments it's actually evaluated — green
      after <code>&amp;&amp;</code> (left side was true), blue after
      <code>||</code> (left side was false)."
    - Bit-shift: "In expressions like <code>t &gt;&gt; 3</code>, the shift
      amount pulses gold in time with the bit it selects — the blink rate
      reflects how that shift drives the rhythm."
    - Operator glow: "Operators and numbers get a soft background glow
      colored by the byte value they produce at the current sample — cool
      blue near 0, green near 128, warm red near 255."
- `src/index.mjs`:
  - Boot: restore `coderadio.hlMaster` (`'1'/'0'`, default on) into
    `highlighter.master` — same try/catch pattern as the four existing keys.
  - Wiring: master change listener sets `highlighter.master`, persists, and
    calls a small `_setHlSubEnabled(on)` helper that toggles `.disabled` on
    the four sub-checkboxes. Sub-checkbox listeners unchanged.
  - Modal-open sync: `hlMaster.checked = highlighter.master` alongside the
    existing four syncs.
- `style.css`: a rule for disabled sub-checkbox cards (dim the card text).
- Cache-buster bump (build/ changes): `2026120502` → `2026120503`.

## Non-goals

- No change to highlighting rendering itself.
- No new audit tests for the UI wiring (no DOM harness — standing
  convention); the `master` gate gets audit coverage if a pure-logic
  surface exists worth pinning.
- Keyboard shortcuts, per-mode master independence: none.
