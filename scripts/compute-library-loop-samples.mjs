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
  const O = Math.min(SR, N - 2 * L);
  if (N - O - L < 8) return null;
  const buf = Buffer.alloc(N);
  for (let i = 0; i < N; i++) { const v = bytes[i]; buf[i] = v < 0 ? 0 : v; }
  const s = buf.toString('latin1');
  const needle = s.slice(O, O + L);
  const verify = (p, from) => {
    for (let i = from; i + p < N; i++)
      if (bytes[i] !== bytes[i + p]) return false;
    return true;
  };
  const reduce = (p) => {
    let best = p;
    for (let d = 1; d * d <= p; d++) {
      if (p % d) continue;
      for (const cand of [d, p / d])
        if (cand < best && verify(cand, O)) best = cand;
    }
    return best;
  };
  let idx = s.indexOf(needle, O + 1);
  while (idx !== -1) {
    const p = idx - O;
    if (verify(p, O)) return reduce(p);
    idx = s.indexOf(needle, idx + 1);
  }
  return null;
}

const HEAVY = /\bthis\.|\bfor\s*\(|\bwhile\s*\(|\.push\(|\.shift\(|\.unshift\(|\.fill\(|\bArray\b/;

function analyze(tr) {
  const mode = tr.mode || 'Bytebeat';
  const SR = tr.sampleRate || 8000;
  if (!tr.code || HEAVY.test(tr.code)) return { loopSamples: null, note: 'stateful' };
  let fn;
  try { fn = buildByteFn(tr.code, mode, SR); fn(0); }
  catch (e) { return { loopSamples: null, note: 'compile' }; }
  const RENDER_N = Math.min(700000, SR * 60);
  let bytes;
  try { bytes = render(fn, RENDER_N); }
  catch { return { loopSamples: null, note: 'render' }; }
  const period = findPeriod(bytes, SR, RENDER_N);
  return { loopSamples: period, note: period == null ? 'no loop' : null };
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
