#!/usr/bin/env node
// Audit the analysis pipeline's modules. Pure-JS tests over src/analysis/*,
// one section per module, growing per task (config, eval, corpus, detect,
// symbolic, analyze, worker, results).
//
// Usage: node scripts/audit-analysis.mjs
// Exit 0 on all-pass, 1 if any assertion fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// --- tiny test framework -------------------------------------------

let pass = 0;
let fail = 0;
const failures = [];
const queue = [];
function check(name, fn) {
	queue.push({ name, fn });
}
async function runAll() {
	for(const { name, fn } of queue) {
		try {
			await fn();
			pass++;
			console.log(`✓ ${ name }`);
		} catch(e) {
			fail++;
			failures.push({ name, error: e.message });
			console.log(`✗ ${ name }`);
			console.log(`  ${ e.message }`);
		}
	}
}

function ok(v, msg) {
	if(!v) throw new Error(`ok: ${ msg || 'expected truthy' }`);
}
function eq(a, b, msg) {
	const m = msg || 'eq';
	if(a !== b) throw new Error(`${ m }: expected ${ JSON.stringify(b) }, got ${ JSON.stringify(a) }`);
}

// --- Config --------------------------------------------------------

const CONFIG_PATH = resolve(__dirname, '../src/analysis/config.mjs');
const { DEFAULT_CONFIG, resolveConfig } = await import(CONFIG_PATH);

check('resolveConfig fills defaults and derives constantRunLimit', () => {
	const c = resolveConfig({}, 8000);
	ok(c.windowSize === 1024 && c.maxSamples === 4800000, 'defaults not filled');
	// 5 min dead-silence floor: silence gaps up to 5 minutes are survived
	// (flagged, not fatal); only ≥ 5 min of dead silence is a CUTOFF.
	ok(c.constantRunLimit === 2400000, `constantRunLimit ${ c.constantRunLimit } !== 2400000`);
	ok(c.loopMinPeriod === 32 && c.loopMinRepeats === 2, 'loop thresholds not defaulted');
	ok(c.timeoutMs === 60000, 'timeoutMs not defaulted');
});

check('sampleRate sanitized: 0, negative, NaN → 8000', () => {
	eq(resolveConfig({}, 0).sampleRate, 8000, 'zero');
	eq(resolveConfig({}, -100).sampleRate, 8000, 'negative');
	eq(resolveConfig({}, NaN).sampleRate, 8000, 'NaN');
	eq(resolveConfig({}, Infinity).sampleRate, 8000, 'Infinity');
});

check('constantRunLimit clamped to half the window at high sample rates', () => {
	// 300 s × sr exceeds maxSamples above 8 kHz — uncapped, CUTOFF could
	// never fire (no dead-silence or NaN ending detectable). Clamp to
	// half the probe window; 8 kHz and below are unchanged.
	eq(resolveConfig({}, 8000).constantRunLimit, 2400000, '8kHz unchanged');
	eq(resolveConfig({}, 4000).constantRunLimit, 1200000, '4kHz unchanged');
	eq(resolveConfig({}, 44100).constantRunLimit, 2400000, '44.1kHz clamped');
	eq(resolveConfig({}, 48000).constantRunLimit, 2400000, '48kHz clamped');
	eq(resolveConfig({}, 128000).constantRunLimit, 2400000, '128kHz clamped');
});

check('explicit partial values win over defaults', () => {
	eq(resolveConfig({ windowSize: 512 }, 8000).windowSize, 512, 'windowSize');
	eq(resolveConfig({ maxSamples: 100 }, 8000).maxSamples, 100, 'maxSamples');
	eq(resolveConfig({ constantRunLimitSec: 1 }, 8000).constantRunLimit, 8000, 'constantRunLimitSec');
});

check('DEFAULT_CONFIG is the untouched default object', () => {
	ok(DEFAULT_CONFIG.windowSize === 1024, 'DEFAULT_CONFIG windowSize');
	ok(resolveConfig({}, 8000).constantRunLimitSec === DEFAULT_CONFIG.constantRunLimitSec, 'sec field');
});

// --- Eval ----------------------------------------------------------

const EVAL_PATH = resolve(__dirname, '../src/analysis/eval.mjs');
const { compileFormula, cleanupGlobals, snapshotGlobals } = await import(EVAL_PATH);

check('Bytebeat: identity wraps at 256', () => {
	const f = compileFormula('t', 'Bytebeat', 8000);
	eq([0, 1, 2, 255, 256].map(f).join(), '0,1,2,255,0', 'byte truncation');
});

check('Signed Bytebeat: v → (v + 128) & 255', () => {
	const s = compileFormula('-t', 'Signed Bytebeat', 8000);
	ok(s(0) === 128 && s(1) === 127 && s(128) === 0 && s(129) === 255, 'signed conversion wrong');
});

check('Floatbeat: sin(2π·440·t/8000) has byte period 200', () => {
	const g = compileFormula('sin(2 * PI * 440 * t / 8000)', 'Floatbeat', 8000);
	ok(g(0) === 128 && g(200) === g(0) && g(201) === g(1), 'floatbeat conversion/period wrong');
});

check('Funcbeat: factory body returns fn(t, sampleRate)', () => {
	// t arrives in seconds; t*sr reconstructs the sample index. Square
	// wave → exact bytes, no float-rounding fragility.
	const g = compileFormula('return (t, sr) => t * sr % 2 < 1 ? 1 : -1', 'Funcbeat', 8000);
	ok(g(0) === 255 && g(1) === 0 && g(2) === 255 && g(3) === 0, 'funcbeat factory convention wrong');
});

check('NaN result → -1', () => {
	eq(compileFormula('t % 0', 'Bytebeat', 8000)(5), -1, 'NaN marker');
});

check('compile error throws to caller', () => {
	let threw = false;
	try {
		compileFormula('(((', 'Bytebeat', 8000);
	} catch(_) {
		threw = true;
	}
	ok(threw, 'bad formula did not throw');
});

check('cleanupGlobals removes keys added to globalThis', () => {
	const pre = snapshotGlobals();
	globalThis.__leak = 1;
	cleanupGlobals(pre);
	ok(!('__leak' in globalThis), 'leaked key survived');
});

check('cleanupGlobals restores globals a formula overwrote', () => {
	const pre = snapshotGlobals();
	const real = globalThis.Buffer;
	globalThis.Buffer = 'clobbered by track code';
	cleanupGlobals(pre);
	ok(globalThis.Buffer === real, 'overwritten global not restored');
});

// --- Corpus --------------------------------------------------------

const CORPUS_PATH = resolve(__dirname, '../src/analysis/corpus.mjs');
const { loadAllTracks } = await import(CORPUS_PATH);

check('loads the full dedup corpus (all.gz is a superset → 1869 unique)', () => {
	const tracks = loadAllTracks();
	ok(tracks.length > 1800, `only ${ tracks.length } tracks`);
});

check('modes are valid and the old precedence bug is fixed', () => {
	const tracks = loadAllTracks();
	const valid = ['Bytebeat', 'Signed Bytebeat', 'Floatbeat', 'Funcbeat'];
	const modes = new Set(tracks.map(t => t.mode));
	ok([...modes].every(m => valid.includes(m)), `stray modes: ${ [...modes].join(', ') }`);
	// the old loader's precedence bug made every mode-carrying track
	// Floatbeat; post-dedup explicit-mode counts are 406/114/85
	ok(tracks.filter(t => t.mode === 'Signed Bytebeat').length >= 100, 'too few Signed Bytebeat');
	ok(tracks.filter(t => t.mode === 'Funcbeat').length >= 80, 'too few Funcbeat');
	ok(tracks.filter(t => t.mode === 'Floatbeat').length >= 400, 'too few Floatbeat');
});

check('sampleRate sanitized on every track', () => {
	const tracks = loadAllTracks();
	ok(tracks.every(t => Number.isFinite(t.sampleRate) && t.sampleRate > 0), 'bad sampleRate survived');
});

check('dedup: no duplicate hash||code keys', () => {
	const tracks = loadAllTracks();
	const keys = tracks.map(t => t.hash || t.code);
	eq(new Set(keys).size, keys.length, 'duplicate keys');
});

check('entries carry bucket, author, and a code source', () => {
	const tracks = loadAllTracks();
	ok(tracks.every(t => typeof t.bucket === 'string' && t.bucket.length > 0), 'bucket missing');
	ok(tracks.every(t => typeof t.author === 'string'), 'author missing');
	// 438 corpus entries lack inline code; 434 carry it in external
	// data/songs/{original,minified}/<hash>.js files — the loader reads
	// them. Only the 4 with neither may end up code-less.
	const noCode = tracks.filter(t => !t.code);
	ok(noCode.length <= 10, `${ noCode.length } tracks without any code source`);
});

// --- Detect --------------------------------------------------------

const DETECT_PATH = resolve(__dirname, '../src/analysis/detect.mjs');
const { createLoopDetector, createConstantRunDetector } = await import(DETECT_PATH);

const feed = (det, bytes) => {
	for(let i = 0; i < bytes.length; i++) det.feed(bytes[i], i);
};

/// Deterministic pseudo-random bytes (LCG) — aperiodic for our purposes.
function lcgBytes(n, seed = 1) {
	const out = new Int16Array(n);
	let s = seed >>> 0 || 1;
	for(let i = 0; i < n; i++) {
		s = (Math.imul(s, 1103515245) + 12345) >>> 0;
		out[i] = (s >>> 16) & 0xff;
	}
	return out;
}

check('loop detector: 0..99 repeated → LOOP 100, firstSeenAt 0', () => {
	const ld = createLoopDetector(resolveConfig({}, 8000));
	// 4 s of samples: the detector requires the verified region to cover
	// max(loopMinRepeats·p, 4·SR) before firing — 2000 samples cannot
	// produce trustworthy evidence for any claim.
	feed(ld, Uint8Array.from({ length: 40000 }, (_, i) => i % 100));
	const v = ld.verdict();
	ok(v && v.kind === 'LOOP', 'no LOOP verdict');
	eq(v.periodSamples, 100, 'periodSamples');
	eq(v.firstSeenAt, 0, 'firstSeenAt');
});

check('loop detector: period-64 signal reduces to 64', () => {
	const ld = createLoopDetector(resolveConfig({}, 8000));
	feed(ld, Uint8Array.from({ length: 40000 }, (_, i) => i % 64));
	const v = ld.verdict();
	ok(v && v.kind === 'LOOP', 'no LOOP verdict');
	eq(v.periodSamples, 64, 'periodSamples');
});

check('loop detector: LCG aperiodic → null', () => {
	const ld = createLoopDetector(resolveConfig({}, 8000));
	feed(ld, lcgBytes(100000));
	eq(ld.verdict(), null, 'false LOOP on aperiodic input');
});

check('loop detector survives a track clobbering globalThis.Buffer', () => {
	// Regression: a formula assigning `Buffer = ...` (bare, non-strict)
	// overwrote the worker global and killed Buffer.allocUnsafe in the
	// detector (track: HydrideX - Two2Fall Remix).
	const real = globalThis.Buffer;
	globalThis.Buffer = DelayBuffersStub();
	try {
		const ld = createLoopDetector(resolveConfig({}, 8000));
		feed(ld, Uint8Array.from({ length: 40000 }, (_, i) => i % 100));
		const v = ld.verdict();
		ok(v && v.kind === 'LOOP', 'detector died on clobbered Buffer global');
		eq(v.periodSamples, 100, 'periodSamples');
	} finally {
		globalThis.Buffer = real;
	}
});

function DelayBuffersStub() {
	return {};
}

check('loop detector: alternating 0,1 (period 2 < min) → null', () => {
	const ld = createLoopDetector(resolveConfig({}, 8000));
	feed(ld, Uint8Array.from({ length: 2000 }, (_, i) => i % 2));
	eq(ld.verdict(), null, 'sub-minimum period produced LOOP');
});

check('loop detector: -1 error markers hash as 0, no false LOOP', () => {
	const ld = createLoopDetector(resolveConfig({}, 8000));
	const bytes = new Int16Array(20100);
	for(let i = 0; i < 100; i++) bytes[i] = lcgBytes(100, 7)[i];
	for(let i = 100; i < 20100; i++) bytes[i] = -1;
	feed(ld, bytes);
	eq(ld.verdict(), null, 'error run produced LOOP');
});

check('constant-run: 2000 varied + 2400001 identical → CUTOFF 2000', () => {
	const cd = createConstantRunDetector(resolveConfig({}, 8000));
	const bytes = new Int16Array(2402001);
	bytes.set(lcgBytes(2000, 3));
	bytes.fill(7, 2000);
	feed(cd, bytes);
	const v = cd.verdict();
	ok(v && v.kind === 'CUTOFF', 'no CUTOFF verdict');
	eq(v.endSample, 2000, 'endSample');
});

check('constant-run: NaN (-1) tail after audible content → CUTOFF at runStart', () => {
	// NaN renders as silence (old render() semantics) — a deliberate
	// `t % 0`-style ending must count, like CAT-GIRL's.
	const cd = createConstantRunDetector(resolveConfig({}, 8000));
	const bytes = new Int16Array(2402001);
	bytes.set(lcgBytes(2000, 3));
	bytes.fill(-1, 2000);
	feed(cd, bytes);
	const v = cd.verdict();
	ok(v && v.kind === 'CUTOFF', 'no CUTOFF verdict for NaN tail');
	eq(v.endSample, 2000, 'endSample');
});

check('constant-run: NaN from sample 0 → no CUTOFF (dead track, not a song)', () => {
	const cd = createConstantRunDetector(resolveConfig({}, 8000));
	const bytes = new Int16Array(2402001).fill(-1);
	feed(cd, bytes);
	eq(cd.verdict(), null, 'NaN-from-start produced CUTOFF');
});

check('constant-run: LCG aperiodic → null', () => {
	const cd = createConstantRunDetector(resolveConfig({}, 8000));
	feed(cd, lcgBytes(100000));
	eq(cd.verdict(), null, 'false CUTOFF on aperiodic input');
});

// --- Symbolic ------------------------------------------------------

const SYMBOLIC_PATH = resolve(__dirname, '../src/analysis/symbolic.mjs');
const { provePeriod } = await import(SYMBOLIC_PATH);

check('symbolic: t & 255 → 256', () => {
	eq(provePeriod('t & 255').period, 256, 'mask period');
});

check('symbolic: t % 100 → 100 (constant modulus, not bits heuristic)', () => {
	eq(provePeriod('t % 100').period, 100, 'modulus period');
});

check('symbolic: t * (t >> 5 | t >> 8) → 2**32', () => {
	eq(provePeriod('t * (t >> 5 | t >> 8)').period, 2 ** 32, 'full-width period');
});

check('symbolic: 0 → 1 (constant)', () => {
	eq(provePeriod('0').period, 1, 'constant period');
});

check('symbolic: sin(t) → null (Math.*)', () => {
	eq(provePeriod('sin(t)'), null, 'Math.* must not prove');
});

check('symbolic: t < 500 ? t : 0 → non-null (2**32; CUTOFF proving is Phase 3)', () => {
	const r = provePeriod('t < 500 ? t : 0');
	ok(r !== null, 'conditional returned null');
	eq(r.period, 2 ** 32, 'conditional period');
});

check('symbolic: this.x = 1, t → null (stateful)', () => {
	eq(provePeriod('this.x = 1, t'), null, 'stateful must not prove');
});

check('symbolic: ((( → null (parse error)', () => {
	eq(provePeriod('((('), null, 'parse error must not throw');
});

check('symbolic: mixed % and unwrapped t → null (unsound to prove)', () => {
	eq(provePeriod('(t % 100) + (t >> 2)'), null, 'mixed t-dependence must not prove');
});

check('symbolic: (t % 100) + (t % 7) → lcm 700', () => {
	eq(provePeriod('(t % 100) + (t % 7)').period, 700, 'lcm of moduli');
});

// --- Analyze -------------------------------------------------------

const ANALYZE_PATH = resolve(__dirname, '../src/analysis/analyze.mjs');
const { analyzeTrack } = await import(ANALYZE_PATH);

const mkTrack = (code, mode = 'Bytebeat', sampleRate = 8000, hash = null) =>
	({ hash, name: '(untitled)', author: 'unknown', code, mode, sampleRate });

check('analyze: t → LOOP dividing 256, symbolic 2**32, Match-consistent', async () => {
	const r = await analyzeTrack(mkTrack('t'), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'LOOP', `verdict ${ r.verdict.kind }`);
	ok(256 % r.verdict.periodSamples === 0, `period ${ r.verdict.periodSamples } ∤ 256`);
	eq(r.symbolicPeriod, 2 ** 32, 'symbolicPeriod');
	ok(r.verdict.confidence > 0.95, 'symbolic-consistent confidence');
});

check('analyze: t & 255 → LOOP 256, symbolic 256', async () => {
	const r = await analyzeTrack(mkTrack('t & 255'), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'LOOP' && r.verdict.periodSamples === 256, JSON.stringify(r.verdict));
	eq(r.symbolicPeriod, 256, 'symbolicPeriod');
});

check('analyze: t % 100 → LOOP 100, symbolic 100', async () => {
	const r = await analyzeTrack(mkTrack('t % 100'), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'LOOP' && r.verdict.periodSamples === 100, JSON.stringify(r.verdict));
	eq(r.symbolicPeriod, 100, 'symbolicPeriod');
});

check('analyze: t < 500 ? t : 0 → CUTOFF endSample 500', async () => {
	const r = await analyzeTrack(mkTrack('t < 500 ? t : 0'), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'CUTOFF', `verdict ${ r.verdict.kind }`);
	eq(r.verdict.endSample, 500, 'endSample');
});

check('analyze: 0 → CUTOFF endSample 0', async () => {
	const r = await analyzeTrack(mkTrack('0'), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'CUTOFF', `verdict ${ r.verdict.kind }`);
	eq(r.verdict.endSample, 0, 'endSample');
});

check('analyze: t & 65535 → LOOP with period dividing 65536', async () => {
	const r = await analyzeTrack(mkTrack('t & 65535'), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'LOOP', `verdict ${ r.verdict.kind }`);
	ok(65536 % r.verdict.periodSamples === 0, `period ${ r.verdict.periodSamples }`);
});

check('analyze: Floatbeat exact-binary ramp → LOOP 64, symbolic 64', async () => {
	// (t % 64) / 32 - 1 is byte-exact periodic (all values binary-exact).
	// FP-drifting formulas (e.g. sin(2π·440·t/8000), 14 byte mismatches
	// per 200) are NOT byte-exact periodic — honest PRACTICALLY_INFINITE
	// in Phase 1; fuzzy matching is Phase 2.
	const r = await analyzeTrack(mkTrack('(t % 64) / 32 - 1', 'Floatbeat'), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'LOOP', `verdict ${ r.verdict.kind }`);
	eq(r.verdict.periodSamples, 64, 'periodSamples');
	eq(r.symbolicPeriod, 64, 'symbolicPeriod');
});

check('analyze: FP-drifting Floatbeat sine → PRACTICALLY_INFINITE (honest)', async () => {
	const cfg = resolveConfig({ maxSamples: 200000 }, 8000);
	const r = await analyzeTrack(mkTrack('sin(2 * PI * 440 * t / 8000)', 'Floatbeat'), cfg);
	ok(r.verdict.kind === 'PRACTICALLY_INFINITE', `verdict ${ r.verdict.kind }`);
});

check('analyze: Signed Bytebeat classic → LOOP 32768 (measured ground truth)', async () => {
	const code = '(t * 9 & t >> 4 | t * 5 & t >> 7) - 128';
	const r = await analyzeTrack(mkTrack(code, 'Signed Bytebeat'), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'LOOP', `verdict ${ r.verdict.kind }`);
	// plan pinned "4096 % periodSamples === 0" — measured minimal byte
	// period is 32768 (4096 is NOT a period of this signal)
	eq(r.verdict.periodSamples, 32768, 'periodSamples');
});

check('analyze: t(1) throws every sample → PRACTICALLY_INFINITE, no crash', async () => {
	const cfg = resolveConfig({ maxSamples: 100000 }, 8000);
	const r = await analyzeTrack(mkTrack('t(1)'), cfg);
	ok(r.verdict.kind === 'PRACTICALLY_INFINITE', `verdict ${ r.verdict.kind }`);
	eq(r.verdict.samplesObserved, 100000, 'samplesObserved');
	eq(r.sampleCount, 100000, 'sampleCount');
});

check('analyze: compile failure → ERROR compile', async () => {
	const r = await analyzeTrack(mkTrack('((('), resolveConfig({}, 8000));
	ok(r.verdict.kind === 'ERROR' && r.verdict.message === 'compile', JSON.stringify(r.verdict));
});

check('analyze: determinism — identical except wallClockMs', async () => {
	const track = mkTrack('t % 100', 'Bytebeat', 8000, 'det1');
	const a = await analyzeTrack(track, resolveConfig({}, 8000));
	const b = await analyzeTrack(track, resolveConfig({}, 8000));
	delete a.wallClockMs;
	delete b.wallClockMs;
	eq(JSON.stringify(a), JSON.stringify(b), 'results diverged');
});

// --- Worker --------------------------------------------------------

const WORKER_PATH = resolve(__dirname, '../src/analysis/worker.mjs');
const { runInWorker } = await import(WORKER_PATH);

check('worker: hanging formula → ERROR timeout', async () => {
	// 'for(;;);t' would not compile (body is wrapped in `return 0, …;`) —
	// an IIFE infinite loop compiles and hangs the first fn(t) call.
	const cfg = resolveConfig({ timeoutMs: 500 }, 8000);
	const r = await runInWorker(mkTrack('(()=>{for(;;);})(),t'), cfg);
	ok(r.verdict.kind === 'ERROR' && r.verdict.message === 'timeout', JSON.stringify(r.verdict));
});

check('worker: globalThis pollution cannot leak between tracks', async () => {
	const cfg = resolveConfig({ timeoutMs: 5000 }, 8000);
	const a = await runInWorker(mkTrack('globalThis.__polluted = 1, t'), cfg);
	ok(a.verdict.kind === 'LOOP', `track A verdict ${ a.verdict.kind }`);
	const b = await runInWorker(mkTrack('t'), cfg);
	ok(b.verdict.kind === 'LOOP', `track B verdict ${ b.verdict.kind }`);
	ok(!('__polluted' in globalThis), 'pollution leaked into the parent');
});

// --- Results -------------------------------------------------------

const RESULTS_PATH = resolve(__dirname, '../src/analysis/results.mjs');
const { loadResults, saveResults, diffResults } = await import(RESULTS_PATH);
const { mkdtempSync, rmSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join: joinPath } = await import('node:path');

function mkResult(trackId, kind, extra = {}) {
	return {
		trackId,
		track: { hash: trackId, name: 'n', author: 'a', code: 't', mode: 'Bytebeat', sampleRate: 8000 },
		verdict: kind === 'LOOP' ? { kind: 'LOOP', periodSamples: 100, firstSeenAt: 0, confidence: 1 }
		: kind === 'CUTOFF' ? { kind: 'CUTOFF', endSample: 500, confidence: 0.9 }
		: { kind, ...kind === 'PRACTICALLY_INFINITE' ? { samplesObserved: 4800000 } : { message: 'x' } },
		symbolicPeriod: null,
		hashHits: 0,
		autocorrPeaks: [],
		sampleCount: 1000,
		distinctBytesSeen: 5,
		longestConstantRun: 0,
		note: null,
		wallClockMs: 10,
		...extra
	};
}

check('results: round-trip save/load preserves tracks', () => {
	const dir = mkdtempSync(joinPath(tmpdir(), 'audit-results-'));
	const path = joinPath(dir, 'r.json');
	const doc = {
		meta: { generatedAt: 'now', engineVersion: 1, config: {} },
		tracks: { a: mkResult('a', 'LOOP'), b: mkResult('b', 'CUTOFF') }
	};
	saveResults(path, doc);
	const loaded = loadResults(path);
	eq(Object.keys(loaded.tracks).length, 2, 'track count');
	eq(JSON.stringify(loaded.tracks.a), JSON.stringify(doc.tracks.a), 'track a');
	eq(loaded.meta.engineVersion, 1, 'meta');
	rmSync(dir, { recursive: true, force: true });
});

check('results: diff detects changed, added, removed', () => {
	const old = {
		meta: {},
		tracks: {
			keep: mkResult('keep', 'LOOP'),
			change: mkResult('change', 'LOOP'),
			gone: mkResult('gone', 'CUTOFF')
		}
	};
	const now = {
		meta: {},
		tracks: {
			keep: mkResult('keep', 'LOOP'),
			change: mkResult('change', 'CUTOFF'),
			new: mkResult('new', 'PRACTICALLY_INFINITE')
		}
	};
	const d = diffResults(old, now);
	eq(d.changed.length, 1, 'changed count');
	eq(d.changed[0].trackId, 'change', 'changed id');
	eq(d.changed[0].from, 'LOOP 100', 'from label');
	eq(d.changed[0].to, 'CUTOFF', 'to label');
	eq(d.added.length, 1, 'added count');
	eq(d.added[0], 'new', 'added id');
	eq(d.removed.length, 1, 'removed count');
	eq(d.removed[0], 'gone', 'removed id');
	ok(d.summary && typeof d.summary === 'string', 'summary missing');
});

check('results: diff ignores wall-clock-only changes', () => {
	const a = { meta: {}, tracks: { x: mkResult('x', 'LOOP') } };
	const b = { meta: { generatedAt: 'later' }, tracks: { x: mkResult('x', 'LOOP', { wallClockMs: 999 }) } };
	const d = diffResults(a, b);
	eq(d.changed.length, 0, 'wall-clock-only change flagged');
});

check('results: diff flags LOOP period changes', () => {
	const a = { meta: {}, tracks: { x: mkResult('x', 'LOOP') } };
	const v200 = { kind: 'LOOP', periodSamples: 200, firstSeenAt: 0, confidence: 1 };
	const b = { meta: {}, tracks: { x: mkResult('x', 'LOOP', { verdict: v200 }) } };
	const d = diffResults(a, b);
	eq(d.changed.length, 1, 'period change not flagged');
	eq(d.changed[0].from, 'LOOP 100', 'from');
	eq(d.changed[0].to, 'LOOP 200', 'to');
});

check('analyze: self-similar fractal melody stays ~linear (no search blowup)', async () => {
	// Regression: this signal matches the search needle thousands of times
	// per checkpoint — uncapped, analysis went quadratic (9.6 s at 2M
	// samples, 60 s timeout at 4.8M).
	const track = mkTrack('t*(((t>>9)^((t>>9)-1)^1)%13)');
	const cfg = resolveConfig({ maxSamples: 2000000 }, 8000);
	const t0 = Date.now();
	const r = await analyzeTrack(track, cfg);
	const ms = Date.now() - t0;
	ok(ms < 3000, `took ${ ms }ms (blowup)`);
	ok(r.verdict.kind === 'PRACTICALLY_INFINITE', `verdict ${ r.verdict.kind }`);
});

check('analyze: drifting signal not fooled by short-region coincidence', async () => {
	// Regression: first 16384 samples of this track look 8192-periodic,
	// then drift; the true period is 65536. verify needs ≥ 2 comparison
	// periods (loopMinRepeats + 1 occurrences), not 1.
	const track = mkTrack('17*t|(t>>2)+(t&32768?13:14)*t|t>>3|t>>5');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	ok(r.verdict.kind === 'LOOP', `verdict ${ r.verdict.kind }`);
	eq(r.verdict.periodSamples, 65536, `periodSamples ${ r.verdict.periodSamples }`);
});

check('analyze: slow-drift track does not fire a shallow LOOP', async () => {
	// Regression: looks 4096-periodic for ~14k samples, then drifts —
	// a claim verified over less than 4 s must not fire.
	const track = mkTrack('t*((t>>10|t%16*t>>5)&8*t>>10&18)');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	ok(r.verdict.kind !== 'LOOP' || r.verdict.periodSamples > 4096,
		`false shallow LOOP: ${ JSON.stringify(r.verdict) }`);
});

// --- Player helpers ------------------------------------------------

const PLAYER_PATH = resolve(__dirname, '../src/analysis-player.mjs');
const { fmtClock, verdictRef, periodIndex } = await import(PLAYER_PATH);

check('player: fmtClock is human-readable seconds', () => {
	eq(fmtClock(0, 8000), '0.000 s', 'zero');
	eq(fmtClock(98760, 8000), '12.345 s', '98760 @ 8k');
	eq(fmtClock(4800000, 8000), '600.000 s', 'full window');
});

check('player: verdictRef per kind', () => {
	eq(verdictRef({ kind: 'LOOP', periodSamples: 4096 }, 8000), 'repeats every 0.512 s (4096)', 'LOOP');
	eq(verdictRef({ kind: 'CUTOFF', endSample: 98048 }, 8000), 'ends at 12.256 s (98048)', 'CUTOFF');
	ok(/no expected end or repeat/.test(verdictRef({ kind: 'PRACTICALLY_INFINITE', samplesObserved: 4800000 }, 8000)), 'PI');
	eq(verdictRef({ kind: 'ERROR', message: 'timeout' }, 8000), 'error: timeout', 'ERROR');
});

check('player: periodIndex counts period multiples crossed', () => {
	eq(periodIndex(0, 4096), 0, 'at start');
	eq(periodIndex(4095, 4096), 0, 'just before first');
	eq(periodIndex(4096, 4096), 1, 'first boundary');
	eq(periodIndex(12288, 4096), 3, 'third boundary');
});

check('analyze: 3s mid-track silence then resume → NOT CUTOFF, gap flagged', async () => {
	// Regression: tracks that pause a few seconds and come back with a
	// varied repeat were declared dead at the 2s constant-run limit.
	// (t+1 in the tail: t=32000 & 255 === 0 would extend the gap by 1.)
	const track = mkTrack('t < 8000 ? t : t < 32000 ? 0 : t + 1');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	ok(r.verdict.kind !== 'CUTOFF', `false CUTOFF: ${ JSON.stringify(r.verdict) }`);
	ok(r.silenceGap && r.silenceGap.start === 8000, `silenceGap ${ JSON.stringify(r.silenceGap) }`);
	eq(r.silenceGap.samples, 24000, 'gap samples');
});

check('analyze: LOOP whose period contains a silence gap → LOOP + flag', async () => {
	// 6 s period at 8 kHz: 1 s of silence, 5 s of audio, repeating.
	const track = mkTrack('t % 48000 < 8000 ? 0 : t % 48000');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	ok(r.verdict.kind === 'LOOP', `verdict ${ r.verdict.kind }`);
	eq(r.verdict.periodSamples, 48000, 'periodSamples');
	ok(r.silenceGap && r.silenceGap.samples === 8000, `silenceGap ${ JSON.stringify(r.silenceGap) }`);
});

check('analyze: sub-second blips are not silence gaps', async () => {
	// 0.5 s constant run inside an otherwise varied track — below the
	// 1 s gap threshold, no flag.
	const track = mkTrack('t < 8000 ? t : t < 12000 ? 5 : t');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	eq(r.silenceGap, null, `silenceGap ${ JSON.stringify(r.silenceGap) }`);
});

check('analyze: 16s dead silence → CUTOFF at silence start', async () => {
	const track = mkTrack('t < 8000 ? t : 0');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	ok(r.verdict.kind === 'CUTOFF', `verdict ${ r.verdict.kind }`);
	eq(r.verdict.endSample, 8000, 'endSample');
});

check('analyze: NaN ending (t%0 idiom) → CUTOFF at NaN start', async () => {
	// CAT-GIRL pattern: audible content, then a NaN tail. NaN renders
	// as silence, so the track audibly ends — must be CUTOFF.
	const track = mkTrack('t < 16000 ? t & 255 : t % 0');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	ok(r.verdict.kind === 'CUTOFF', `verdict ${ r.verdict.kind }`);
	eq(r.verdict.endSample, 16000, 'endSample');
});

check('analyze: NaN from sample 0 → not CUTOFF (dead track)', async () => {
	const track = mkTrack('t % 0');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	ok(r.verdict.kind !== 'CUTOFF', `verdict ${ r.verdict.kind }`);
});

check('analyze: NaN gap mid-track then resume → silenceGap flagged', async () => {
	// resume at 1 so the first resumed sample isn't itself silence
	const track = mkTrack('t < 8000 ? t & 255 : t < 32000 ? t % 0 : t % 32000 + 1');
	const r = await analyzeTrack(track, resolveConfig({}, 8000));
	ok(r.silenceGap && r.silenceGap.start === 8000, `silenceGap ${ JSON.stringify(r.silenceGap) }`);
	eq(r.silenceGap.samples, 24000, 'gap samples');
});

// --- report --------------------------------------------------------

await runAll();

console.log('\n──────────────────────');
console.log(`pass: ${ pass }   fail: ${ fail }   total: ${ pass + fail }`);
if(fail > 0) {
	console.log('\nFailures:');
	for(const f of failures) console.log(`  ${ f.name }: ${ f.error }`);
	process.exit(1);
}
