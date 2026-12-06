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
	ok(c.constantRunLimit === 16000, `constantRunLimit ${ c.constantRunLimit } !== 16000`);
	ok(c.loopMinPeriod === 32 && c.loopMinRepeats === 2, 'loop thresholds not defaulted');
	ok(c.timeoutMs === 60000, 'timeoutMs not defaulted');
});

check('sampleRate sanitized: 0, negative, NaN → 8000', () => {
	eq(resolveConfig({}, 0).sampleRate, 8000, 'zero');
	eq(resolveConfig({}, -100).sampleRate, 8000, 'negative');
	eq(resolveConfig({}, NaN).sampleRate, 8000, 'NaN');
	eq(resolveConfig({}, Infinity).sampleRate, 8000, 'Infinity');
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
const { compileFormula, cleanupGlobals } = await import(EVAL_PATH);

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
	const pre = new Set(Object.getOwnPropertyNames(globalThis));
	globalThis.__leak = 1;
	cleanupGlobals(pre);
	ok(!('__leak' in globalThis), 'leaked key survived');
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

check('loop detector: 0..99 ×20 → LOOP 100, firstSeenAt 0', () => {
	const ld = createLoopDetector(resolveConfig({}, 8000));
	feed(ld, Uint8Array.from({ length: 2000 }, (_, i) => i % 100));
	const v = ld.verdict();
	ok(v && v.kind === 'LOOP', 'no LOOP verdict');
	eq(v.periodSamples, 100, 'periodSamples');
	eq(v.firstSeenAt, 0, 'firstSeenAt');
});

check('loop detector: period-64 signal reduces to 64', () => {
	const ld = createLoopDetector(resolveConfig({}, 8000));
	feed(ld, Uint8Array.from({ length: 2560 }, (_, i) => i % 64));
	const v = ld.verdict();
	ok(v && v.kind === 'LOOP', 'no LOOP verdict');
	eq(v.periodSamples, 64, 'periodSamples');
});

check('loop detector: LCG aperiodic → null', () => {
	const ld = createLoopDetector(resolveConfig({}, 8000));
	feed(ld, lcgBytes(100000));
	eq(ld.verdict(), null, 'false LOOP on aperiodic input');
});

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

check('constant-run: 2000 varied + 16001 identical → CUTOFF 2000', () => {
	const cd = createConstantRunDetector(resolveConfig({}, 8000));
	const bytes = new Int16Array(18001);
	bytes.set(lcgBytes(2000, 3));
	bytes.fill(7, 2000);
	feed(cd, bytes);
	const v = cd.verdict();
	ok(v && v.kind === 'CUTOFF', 'no CUTOFF verdict');
	eq(v.endSample, 2000, 'endSample');
});

check('constant-run: -1 markers never count as constant', () => {
	const cd = createConstantRunDetector(resolveConfig({}, 8000));
	const bytes = new Int16Array(20100);
	bytes.set(lcgBytes(100, 5));
	bytes.fill(-1, 100);
	feed(cd, bytes);
	eq(cd.verdict(), null, 'error run produced CUTOFF');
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

// --- report --------------------------------------------------------

await runAll();

console.log('\n──────────────────────');
console.log(`pass: ${ pass }   fail: ${ fail }   total: ${ pass + fail }`);
if(fail > 0) {
	console.log('\nFailures:');
	for(const f of failures) console.log(`  ${ f.name }: ${ f.error }`);
	process.exit(1);
}
