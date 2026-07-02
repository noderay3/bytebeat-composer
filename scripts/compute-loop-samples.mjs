// Deterministic bytebeat loop-length detector.
// Replicates audio-processor.mjs eval semantics exactly, renders the
// post-mapping 0–255 sample stream, and finds the fundamental loop
// period by exact autocorrelation (no thresholds — integer output).
//
// Usage: node scripts/compute-loop-samples.mjs [--apply]
//   Without --apply: dry run, prints summary + spot-check predictions.
//   With --apply:    writes loopSamples field to the track JSON.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TRACKS_PATH = join(__dirname, '..', '..', 'coderadio', 'CodeRadio',
  'Resources', 'bytebeat_tracks.json');
const APPLY = process.argv.includes('--apply');

// ── Build f(t) → 0–255 byte value, matching audio-processor.mjs ──
function buildByteFn(code, mode, sampleRate) {
  const params = Object.getOwnPropertyNames(Math);
  const values = params.map(k => Math[k]);
  params.push('int', 'window');
  values.push(Math.floor, globalThis);
  const isFunc = mode === 'Funcbeat';

  let raw;
  if (isFunc) {
    const factory = new Function(...params, code).bind(globalThis, ...values);
    raw = factory();
  } else {
    code = code.trim().replace(
      /^eval\(unescape\(escape(?:`|\('|\("|\(`)(.*?)(?:`|'\)|"\)|`\)).replace\(\/u\(\.\.\)\/g,["'`]\$1%["'`]\)\)\)$/,
      (_, m1) => unescape(escape(m1).replace(/u(..)/g, '$1%')));
    raw = new Function(...params, 't', `return 0,\n${code || 0};`)
      .bind(globalThis, ...values);
  }

  const toByte = (v) => {
    if (Array.isArray(v)) v = v[0];
    v = +v;
    if (Number.isNaN(v)) return -1;
    switch (mode) {
      case 'Signed Bytebeat': return (v + 128) & 255;
      case 'Floatbeat':
      case 'Funcbeat': {
        const o = Math.max(Math.min(v, 1), -1);
        return Math.round((o + 1) * 127.5);
      }
      default: return v & 255;
    }
  };

  if (isFunc) return (t) => toByte(raw(t / sampleRate, sampleRate));
  return (t) => toByte(raw(t));
}

// ── Render in chunks (fast, survives mid-stream throws) ──
function render(fn, N) {
  const out = new Int16Array(N);
  const CH = 8192;
  for (let base = 0; base < N; base += CH) {
    const end = Math.min(base + CH, N);
    try {
      for (let t = base; t < end; t++) out[t] = fn(t);
    } catch {
      for (let t = base; t < end; t++) {
        try { out[t] = fn(t); } catch { out[t] = -1; }
      }
    }
  }
  return out;
}

// ── Period detection: exact autocorrelation on latin1 string ──
function findPeriod(bytes, SR, maxWindow) {
  const N = Math.min(maxWindow, bytes.length);
  if (N < 16) return null;
  const L = Math.min(4096, N >> 3);
  // Try the default offset first (fast path). Only probe additional
  // offsets when O=SR fails — signals like t%f(t) (Arabic beat)
  // need offset 0 to find their period.
  const offsets = [SR, SR * 2, 0].filter(o => o + L * 2 < N);
  const tried = new Set();
  const verify = (p, from) => {
    for (let i = from; i + p < N; i++)
      if (bytes[i] !== bytes[i + p]) return false;
    return true;
  };
  const reduce = (p, anchor) => {
    let best = p;
    for (let d = 1; d * d <= p; d++) {
      if (p % d) continue;
      for (const cand of [d, p / d])
        if (cand < best && verify(cand, anchor)) best = cand;
    }
    return best;
  };
  const buf = Buffer.alloc(N);
  for (let i = 0; i < N; i++) { const v = bytes[i]; buf[i] = v < 0 ? 0 : v; }
  const s = buf.toString('latin1');
  for (const O of offsets) {
    if (tried.has(O)) continue;
    tried.add(O);
    if (N - O - L < 8) continue;
    const needle = s.slice(O, O + L);
    let idx = s.indexOf(needle, O + 1);
    while (idx !== -1) {
      const p = idx - O;
      if (p > 0 && verify(p, O)) return reduce(p, O);
      idx = s.indexOf(needle, idx + 1);
    }
  }
  return null;
}

// ── Heavy-track guard: stateful / feedback tracks ──
/// Fuzzy period detection for signals like t%f(t) (Arabic beat) that are
/// perceptually periodic but have no exact byte-for-byte repeat. Tries O=0
/// with candidate periods from indexOf, accepting ≥98% match.
function findPeriodFuzzy(bytes, SR, maxWindow) {
  const N = Math.min(maxWindow, bytes.length);
  if (N < 16) return null;
  const L = Math.min(4096, N >> 3);
  const O = 0;
  if (N - O - L < 8) return null;
  const buf = Buffer.alloc(N);
  for (let i = 0; i < N; i++) { const v = bytes[i]; buf[i] = v < 0 ? 0 : v; }
  const s = buf.toString('latin1');
  const needle = s.slice(O, O + L);
  let idx = s.indexOf(needle, O + 1);
  let tries = 0;
  while (idx !== -1 && tries < 10) {
    const p = idx - O;
    if (p > 0) {
      const checkN = Math.min(N - p, 100000);
      let mismatches = 0;
      for (let i = O; i < O + checkN; i++)
        if (bytes[i] !== bytes[i + p]) mismatches++;
      const rate = 1 - mismatches / checkN;
      if (rate >= 0.98) {
        let best = p;
        for (let d = 1; d * d <= p; d++) {
          if (p % d) continue;
          for (const cand of [d, p / d]) {
            if (cand >= best) continue;
            let mm = 0;
            const cn = Math.min(N - cand, 50000);
            for (let i = O; i < O + cn; i++)
              if (bytes[i] !== bytes[i + cand]) mm++;
            if ((1 - mm / cn) >= 0.98) best = cand;
          }
        }
        return best;
      }
    }
    idx = s.indexOf(needle, idx + 1);
    tries++;
  }
  return null;
}

const HEAVY = /\bthis\.|\bfor\s*\(|\bwhile\s*\(|\.push\(|\.shift\(|\.unshift\(|\.fill\(|\bArray\b/;

/// Find the point where the signal becomes constant (silence / DC).
/// Scans backward from the end — if the tail is all the same value
/// for at least `minTail` samples, returns the sample index where the
/// constant region begins. Otherwise returns null.
/// This catches conditional-range formulas that fall through to :0
/// after their last range check (e.g. "THE HIT OF THE SEASON").
function findSilenceBoundary(bytes, SR, minTailSec = 0.5) {
  const N = bytes.length;
  const minTail = Math.floor(minTailSec * SR);
  if (N < minTail + 16) return null;
  const lastVal = bytes[N - 1];
  if (lastVal < 0) return null;
  let boundary = N - 1;
  while (boundary > 0 && bytes[boundary - 1] === lastVal) boundary--;
  const tailLen = N - boundary;
  if (tailLen < minTail) return null;
  if (boundary < 16) return null;
  let varied = false;
  for (let i = 0; i < boundary - 1; i++) {
    if (bytes[i] !== bytes[i + 1]) { varied = true; break; }
  }
  if (!varied) return null;
  return boundary;
}

function analyze(tr) {
  const mode = tr.mode || 'Bytebeat';
  const SR = tr.sampleRate || 8000;
  if (!tr.code || HEAVY.test(tr.code))
    return { loopSamples: null, note: 'stateful/feedback — no fixed period' };

  let fn;
  try { fn = buildByteFn(tr.code, mode, SR); fn(0); }
  catch (e) { return { loopSamples: null, note: `compile error: ${e.message.slice(0, 60)}` }; }

  // Phase 1: full-res render for loop detection (0–60s)
  const RENDER_N = Math.min(700000, SR * 60);
  let bytes;
  try { bytes = render(fn, RENDER_N); }
  catch { return { loopSamples: null, note: 'render error' }; }

  let period = findPeriod(bytes, SR, RENDER_N);
  if (period == null) period = findPeriodFuzzy(bytes, SR, RENDER_N);
  let silenceEnd = findSilenceBoundary(bytes, SR, 0.5);
  // Phase 2: if no loop AND no silence in 60s, probe 60–120s at 1/16 sparse
  if (period == null && silenceEnd == null) {
    const SPARSE = 16;
    const extStart = RENDER_N;
    const extEnd = Math.min(RENDER_N + 480000, SR * 120);
    const sparseLen = Math.floor((extEnd - extStart) / SPARSE);
    const sparse = new Int16Array(sparseLen);
    for (let i = 0; i < sparseLen; i++) {
      try { sparse[i] = fn(extStart + i * SPARSE); } catch { sparse[i] = -1; }
    }
    const lastVal = sparse[sparseLen - 1];
    if (lastVal >= 0) {
      let boundary = sparseLen - 1;
      while (boundary > 0 && sparse[boundary - 1] === lastVal) boundary--;
      const tailSparse = sparseLen - boundary;
      if (tailSparse >= Math.floor(0.5 * SR / SPARSE)) {
        silenceEnd = extStart + boundary * SPARSE;
      }
    }
  }
    return { loopSamples: silenceEnd, note: 'loop truncated by silence' };
  }
  if (period != null) return { loopSamples: period, note: null };
  if (silenceEnd != null) return { loopSamples: silenceEnd, note: 'ends in silence' };
  return { loopSamples: null, note: 'no loop detected within 60s window' };
}

// ── Validate on known formulas first ──
const KNOWN = [
  { code: '128', mode: 'Bytebeat', SR: 8000, expect: 1 },
  { code: 't', mode: 'Bytebeat', SR: 8000, expect: 256 },
  { code: 't&255', mode: 'Bytebeat', SR: 8000, expect: 256 },
  { code: 't*2', mode: 'Bytebeat', SR: 8000, expect: 128 },
  { code: 't>>4', mode: 'Bytebeat', SR: 8000, expect: 4096 },
  { code: '(t>>6)&1?255:0', mode: 'Bytebeat', SR: 8000, expect: 128 },
  { code: 't%256', mode: 'Bytebeat', SR: 8000, expect: 256 },
  { code: 't*(42&t>>10)', mode: 'Bytebeat', SR: 8000, expect: 65536 },
];

console.log('=== VALIDATION ===');
let allPass = true;
for (const k of KNOWN) {
  const fn = buildByteFn(k.code, k.mode, k.SR);
  const bytes = render(fn, Math.min(1 << 20, k.SR * 150));
  const period = findPeriod(bytes, k.SR, bytes.length);
  const ok = period === k.expect;
  if (!ok) allPass = false;
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${k.code.padEnd(22)} -> ${period}${ok ? '' : ` (expected ${k.expect})`}`);
}
if (!allPass) { console.error('VALIDATION FAILED — aborting'); process.exit(1); }

// ── Run on all tracks ──
const tracks = JSON.parse(readFileSync(TRACKS_PATH, 'utf8'));
console.log(`\n=== ANALYZING ${tracks.length} tracks ===`);

const t0 = Date.now();
let looped = 0, none = 0;
// Track which globals exist before eval (eval may add new ones)
const preGlobals = new Set(Object.getOwnPropertyNames(globalThis));
for (let i = 0; i < tracks.length; i++) {
  if (i % 50 === 0) process.stderr.write(`  ...${i}/${tracks.length} (${((Date.now()-t0)/1000).toFixed(0)}s)\n`);
  const result = analyze(tracks[i]);
  tracks[i].loopSamples = result.loopSamples;
  tracks[i].loopNote = result.note;
  if (result.loopSamples != null) looped++; else none++;
  // Clean up globals that eval may have added (prevents cross-track pollution)
  for (const k of Object.getOwnPropertyNames(globalThis)) {
    if (!preGlobals.has(k)) {
      try { delete globalThis[k]; } catch {}
    }
  }
}

const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\nDone in ${elapsed}s — ${looped} loop, ${none} no-loop (${tracks.length} total)`);

// ── Categorize ──
const loopTracks = tracks.filter(t => t.loopSamples != null);
const dur = (t) => t.loopSamples / (t.sampleRate || 8000);
const short = loopTracks.filter(t => dur(t) < 1).length;
const med   = loopTracks.filter(t => dur(t) >= 1 && dur(t) < 10).length;
const long  = loopTracks.filter(t => dur(t) >= 10 && dur(t) < 60).length;
const vlong = loopTracks.filter(t => dur(t) >= 60).length;

console.log(`  <1s:   ${short}`);
console.log(`  1-10s: ${med}`);
console.log(`  10-60s:${long}`);
console.log(`  >=60s: ${vlong}`);
console.log(`  none:  ${none}`);

// ── Spot-check predictions ──
const picks = [
  { desc: '42 melody',                     code: 't*(42&t>>10)' },
  { desc: 'simple repeating bass',         code: '((2*t&255)*(((-t)>>6)&0xff))>>8' },
  { desc: 'Lemmings March',                code: '(t>>5)|(t<<4)|((t&1023)^1981)|((t-67)>>4)' },
  { desc: 'Explosive beat',                code: '(t>>4)*(t>>3)|t>>(t&4096?3:2)' },
  { desc: 'Another attempt at melody',     code: '(t*((3+(1^t>>10&5))*(5+(3&t>>14))))>>(t>>8&3)' },
];

console.log('\n=== SPOT-CHECK PREDICTIONS ===');
for (const p of picks) {
  const t = tracks.find(x => (x.code || '').replace(/\s+/g, '') === p.code.replace(/\s+/g, ''));
  if (!t) { console.log(`  NOT FOUND: ${p.desc}`); continue; }
  const ls = t.loopSamples;
  const sr = t.sampleRate || 8000;
  console.log(`  ${p.desc.padEnd(28)} loopSamples=${ls}  dur=${ls != null ? (ls/sr).toFixed(3)+'s' : '—'}  note=${t.loopNote || '—'}`);
}

// A few evolving (no-loop) tracks
const evolving = tracks.filter(t => t.loopSamples == null).slice(0, 3);
console.log('\n=== EVOLVING (no loop) examples ===');
for (const t of evolving) {
  console.log(`  ${(t.description || '(untitled)').slice(0, 30).padEnd(30)} ${(t.code||'').replace(/\s+/g,' ').slice(0,50)}`);
}

// ── Write ──
if (APPLY) {
  writeFileSync(TRACKS_PATH, JSON.stringify(tracks, null, '\t'));
  console.log(`\nWrote ${TRACKS_PATH}`);
} else {
  console.log('\nDry run — use --apply to write loopSamples to the JSON file');
}
