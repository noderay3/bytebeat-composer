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

// --- report --------------------------------------------------------

await runAll();

console.log('\n──────────────────────');
console.log(`pass: ${ pass }   fail: ${ fail }   total: ${ pass + fail }`);
if(fail > 0) {
	console.log('\nFailures:');
	for(const f of failures) console.log(`  ${ f.name }: ${ f.error }`);
	process.exit(1);
}
