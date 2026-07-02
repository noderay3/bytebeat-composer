// Compute loopSamples for ALL library tracks (data/library/*.gz).
// Outputs src/loop-samples.mjs as an ES module exporting a Map<hash, number|null>.
// Uses the same detector core as compute-loop-samples.mjs.
//
// Usage: node scripts/compute-library-loop-samples.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import { Explorer } from '../src/explorer.mjs';
import { computeMaxBit, hasMathOrState } from '../src/period-analysis.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LIB_DIR = join(__dirname, '..', 'data', 'library');
const OUT_PATH = join(__dirname, '..', 'src', 'loop-samples.mjs');

// ── Detector core (same as compute-loop-samples.mjs) ──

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
  // Check first ~10 candidate periods
  let idx = s.indexOf(needle, O + 1);
  let tries = 0;
  while (idx !== -1 && tries < 10) {
    const p = idx - O;
    if (p > 0) {
      // Count mismatches over a subset of the signal
      const checkN = Math.min(N - p, 100000);
      let mismatches = 0;
      for (let i = O; i < O + checkN; i++) {
        if (bytes[i] !== bytes[i + p]) mismatches++;
      }
      const rate = 1 - mismatches / checkN;
      if (rate >= 0.98) {  // 98% match = fuzzy loop
        // Find smallest divisor with similar match rate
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
  // If the very last value is -1 (NaN), not a real silence
  if (lastVal < 0) return null;
  // Scan backward to find where the constant region starts
  let boundary = N - 1;
  while (boundary > 0 && bytes[boundary - 1] === lastVal) boundary--;
  const tailLen = N - boundary;
  if (tailLen < minTail) return null;
  // Make sure the non-silent part has actual variation (not constant throughout)
  if (boundary < 16) return null;
  let varied = false;
  for (let i = 0; i < boundary - 1; i++) {
    if (bytes[i] !== bytes[i + 1]) { varied = true; break; }
  }
  if (!varied) return null; // entire signal is constant
  return boundary;
}

function analyze(tr) {
  const mode = tr.mode || 'Bytebeat';
  const SR = tr.sampleRate || 8000;
  if (!tr.code || HEAVY.test(tr.code)) return { loopSamples: null, note: 'stateful' };
  let fn;
  try { fn = buildByteFn(tr.code, mode, SR); fn(0); }
  catch (e) { return { loopSamples: null, note: 'compile' }; }
  // Phase 1: full-res render for loop detection (0–60s)
  const RENDER_N = Math.min(700000, SR * 60);
  let bytes;
  try { bytes = render(fn, RENDER_N); }
  catch { return { loopSamples: null, note: 'render' }; }
  // 1) Try exact loop detection (multi-offset)
  let period = findPeriod(bytes, SR, RENDER_N);
  // 2) Fuzzy fallback — for t%f(t) tracks (Arabic beat)
  if (period == null) period = findPeriodFuzzy(bytes, SR, RENDER_N);
  // 3) Silence-tail detection in the 60s window
  let silenceEnd = findSilenceBoundary(bytes, SR, 0.5);
  // 4) If no loop AND no silence in 60s, probe 60–120s at 1/16 sparse
  //    resolution (6% overhead) to catch late silence tails (Hit of the Season)
  if (period == null && silenceEnd == null) {
    const SPARSE = 16;
    const extStart = RENDER_N;
    const extEnd = Math.min(RENDER_N + 480000, SR * 120); // up to +60s more
    const sparseLen = Math.floor((extEnd - extStart) / SPARSE);
    const sparse = new Int16Array(sparseLen);
    for (let i = 0; i < sparseLen; i++) {
      try { sparse[i] = fn(extStart + i * SPARSE); } catch { sparse[i] = -1; }
    }
    // Find where the sparse signal becomes constant at the tail
    const lastVal = sparse[sparseLen - 1];
    if (lastVal >= 0) {
      let boundary = sparseLen - 1;
      while (boundary > 0 && sparse[boundary - 1] === lastVal) boundary--;
      const tailSparse = sparseLen - boundary;
      if (tailSparse >= Math.floor(0.5 * SR / SPARSE)) {
        // Found a silence boundary in sparse space — map back to sample index
        silenceEnd = extStart + boundary * SPARSE;
      }
    }
  }
  // If both found, use whichever is shorter (silence cuts the loop short)
  if (period != null && silenceEnd != null && silenceEnd < period) {
    return { loopSamples: silenceEnd, note: 'loop truncated by silence' };
  }
  if (period != null) return { loopSamples: period, note: null };
  if (silenceEnd != null) return { loopSamples: silenceEnd, note: 'ends in silence' };
  // 5) Structural fallback: compute max t-bit from the AST for pure bitwise
  //    bytebeats (period = 2^(maxBit+1)). Catches tracks like Arabic beat
  //    where t%f(t) prevents exact byte-level periodicity.
  try {
    const ex = new Explorer();
    const tree = ex.parse(tr.code);
    if (tree && !hasMathOrState(tree)) {
      const maxBit = computeMaxBit(tree);
      if (maxBit >= 0 && maxBit < 31) {
        const structPeriod = Math.pow(2, maxBit + 1);
        if (structPeriod / SR < 3600) {
          return { loopSamples: Math.floor(structPeriod), note: `structural max-bit ${maxBit}` };
        }
      }
    }
  } catch (_) { /* Explorer parse failed — leave as null */ }
  return { loopSamples: null, note: 'no loop detected within 60s window' };
}

// ── Load all library tracks ──
function loadAll() {
  const tracks = [];
  const files = readdirSync(LIB_DIR).filter(f => f.endsWith('.gz'));
  for (const file of files) {
    const bucket = file.replace('.gz', '');
    const raw = gunzipSync(readFileSync(join(LIB_DIR, file))).toString('utf8');
    const arr = JSON.parse(raw);
    for (const entry of arr) {
      const author = entry.author || 'unknown';
      for (const song of (entry.songs || [])) {
        tracks.push({
          hash: song.hash || null,
          name: song.name || '(untitled)',
          author,
          code: song.code,
          sampleRate: song.sampleRate || 8000,
          mode: song.mode || bucket.includes('float') ? 'Floatbeat'
               : bucket.includes('func') ? 'Funcbeat' : 'Bytebeat',
        });
      }
    }
  }
  return tracks;
}

// ── Main ──
const tracks = loadAll();
console.log(`Loaded ${tracks.length} tracks from ${readdirSync(LIB_DIR).filter(f=>f.endsWith('.gz')).length} buckets`);

// Dedup by hash (first occurrence wins, keeps the most canonical version)
const seen = new Set();
const unique = [];
for (const t of tracks) {
  const key = t.hash || t.code;
  if (!key || seen.has(key)) continue;
  seen.add(key);
  unique.push(t);
}
console.log(`After dedup: ${unique.length} unique tracks`);

const preGlobals = new Set(Object.getOwnPropertyNames(globalThis));
const t0 = Date.now();
let looped = 0, none = 0;
const map = {};

for (let i = 0; i < unique.length; i++) {
  if (i % 100 === 0) process.stderr.write(`  ...${i}/${unique.length} (${((Date.now()-t0)/1000).toFixed(0)}s)\n`);
  const tr = unique[i];
  const result = analyze(tr);
  map[tr.hash || tr.code] = result.loopSamples;
  if (result.loopSamples != null) looped++; else none++;
  // Clean eval pollution
  for (const k of Object.getOwnPropertyNames(globalThis)) {
    if (!preGlobals.has(k)) { try { delete globalThis[k]; } catch {} }
  }
}

const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`Done in ${elapsed}s — ${looped} loop, ${none} no-loop (${unique.length} total)`);

// ── Also fold in the curated bytebeat_tracks.json data for completeness ──
const CURATED = join(__dirname, '..', '..', 'coderadio', 'CodeRadio', 'Resources', 'bytebeat_tracks.json');
try {
  const curated = JSON.parse(readFileSync(CURATED, 'utf8'));
  let folded = 0;
  for (const t of curated) {
    if (t.loopSamples != null && t.code) {
      // Use the curated track's code to find a matching library hash
      // The curated tracks don't have the same hashes — skip if no match
    }
    // Just ensure all curated keys are covered
    const key = (t.code || '').replace(/\s+/g, '');
    if (key && t.loopSamples != null && map[key] == null) {
      map[key] = t.loopSamples;
      folded++;
    }
  }
  console.log(`Folded in ${folded} curated-track loopSamples by code key`);
} catch (e) { /* curated file not accessible — that's fine */ }

// ── Output ──
const entries = Object.entries(map);
const withLoop = entries.filter(([, v]) => v != null).length;
const withoutLoop = entries.filter(([, v]) => v == null).length;

// Write as compact JS — one line per entry for git-diff friendliness
const lines = ['// Generated by scripts/compute-library-loop-samples.mjs',
  '// Maps track hash (or code for hashless tracks) → loopSamples (samples) or null.',
  '// null = no detectable loop within the 60s analysis window.',
  `// ${entries.length} entries: ${withLoop} loop, ${withoutLoop} no-loop`,
  'export const LOOP_SAMPLES = {'];
for (const [hash, val] of entries.sort()) {
  lines.push(`  ${JSON.stringify(hash)}: ${val == null ? 'null' : val},`);
}
lines.push('};');
lines.push('');

writeFileSync(OUT_PATH, lines.join('\n'));
console.log(`Wrote ${entries.length} entries to ${OUT_PATH}`);

// Stats
const withVal = entries.filter(([, v]) => v != null);
const durs = withVal.map(([, v]) => {
  // sampleRate unknown here — assume 8000 for rough stats
  return v / 8000;
}).sort((a, b) => a - b);

if (durs.length) {
  console.log(`\nDuration distribution (assuming 8000 Hz):`);
  console.log(`  <1s:   ${durs.filter(d => d < 1).length}`);
  console.log(`  1-10s: ${durs.filter(d => d >= 1 && d < 10).length}`);
  console.log(`  10-60s:${durs.filter(d => d >= 10 && d < 60).length}`);
  console.log(`  >=60s: ${durs.filter(d => d >= 60).length}`);
  console.log(`  none:  ${withoutLoop}`);
}
