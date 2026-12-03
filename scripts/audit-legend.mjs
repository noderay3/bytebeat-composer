#!/usr/bin/env node
// Audit every "Try" example in the legend by simulating the worklet's
// audio path. Catches silent examples (DC, always-zero, bit-truncated)
// and parse/eval errors before the user notices.
//
// Usage: node scripts/audit-legend.mjs
//
// For each example we extract `data-try` + `data-mode` from legend.mjs,
// evaluate it for 32k samples at 8 kHz (4 seconds), apply the mode's
// output mapping, and check variance + distinct-value count. An audible
// signal moves the output around — silence reads as low variance.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LEGEND_PATH = resolve(__dirname, '../src/legend.mjs');
const SAMPLES = 32_000;     // 4 sec at 8 kHz — enough to clear any time-gate
const SAMPLE_RATE = 8000;

// Variance threshold (post-output-mapping). Tuned from observed values:
// silence/DC ~ 0; clean half-square (0/128) ~ 4096; full sawtooth ~ 5400.
// Two distinct values can still be very audible (square waves) so we
// don't gate on distinct-count alone.
const MIN_VARIANCE = 50;

// Pull rendered HTML from the legend module itself — single source of
// truth, so the audit can never drift out of sync with what the user
// actually sees.
const { buildLegendHtml } = await import(LEGEND_PATH);
const html = buildLegendHtml();

const re = /data-try="([^"]+)"\s*data-mode="([^"]*)"|data-try="([^"]+)"/g;
const examples = [];
let m;
while((m = re.exec(html))) {
	const codeRaw = m[1] || m[3];
	const mode = (m[2] || 'Bytebeat').trim() || 'Bytebeat';
	examples.push({ code: htmlDecode(codeRaw), mode });
}

function htmlDecode(s) {
	return s
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&#39;/g, "'")
		.replace(/&quot;/g, '"');
}

// Bind every Math property as a local parameter, plus int / window,
// matching the worklet's setFunction setup (audio-processor.mjs:237).
// Last param is `t`. Returns a function that takes only `t`.
function makeExprFn(code) {
	const mathKeys = Object.getOwnPropertyNames(Math);
	const mathVals = mathKeys.map(k => Math[k]);
	const params = [...mathKeys, 'int', 'window', 't'];
	const allVals = [...mathVals, Math.floor, {}];
	const raw = new Function(...params, `return (${ code });`);
	return (t) => raw(...allVals, t);
}

// --- per-mode evaluators ----------------------------------------------

function runBytebeat(code) {
	let fn;
	try {
		fn = makeExprFn(code);
	} catch(e) { return { error: 'parse: ' + e.message }; }
	const out = new Uint8Array(SAMPLES);
	const distinct = new Set();
	for(let t = 0; t < SAMPLES; t++) {
		let v;
		try { v = fn(t); }
		catch(e) { return { error: 'eval@t=' + t + ': ' + e.message }; }
		if(!Number.isFinite(v)) v = 0;
		v = (((v | 0) % 256) + 256) % 256;
		out[t] = v;
		distinct.add(v);
	}
	return summarize(out, distinct);
}

function runSignedBytebeat(code) {
	let fn;
	try {
		fn = makeExprFn(code);
	} catch(e) { return { error: 'parse: ' + e.message }; }
	const out = new Int8Array(SAMPLES);
	const distinct = new Set();
	for(let t = 0; t < SAMPLES; t++) {
		let v;
		try { v = fn(t); }
		catch(e) { return { error: 'eval@t=' + t + ': ' + e.message }; }
		if(!Number.isFinite(v)) v = 0;
		// signed 8-bit wrap (same as ((v+128)&255)-128 over integers)
		v = (((v | 0) + 128 + 1024) % 256) - 128;
		out[t] = v;
		distinct.add(v);
	}
	return summarize(out, distinct);
}

function runFloatbeat(code) {
	let fn;
	try {
		fn = makeExprFn(code);
	} catch(e) { return { error: 'parse: ' + e.message }; }
	const out = new Float32Array(SAMPLES);
	const distinct = new Set();
	for(let t = 0; t < SAMPLES; t++) {
		let v;
		try { v = fn(t); }
		catch(e) { return { error: 'eval@t=' + t + ': ' + e.message }; }
		if(typeof v !== 'number' || !Number.isFinite(v)) v = 0;
		v = Math.max(-1, Math.min(1, v));
		out[t] = v;
		// quantize to ~256 levels for distinct-count
		distinct.add(Math.round(v * 128));
	}
	// floatbeat variance scaled to byte-equivalent for shared threshold
	const stats = summarize(out, distinct);
	stats.variance *= 16384; // scale ±1 to byte-equivalent (variance ~ 65k for sin)
	stats.mean = stats.mean.toFixed?.(3) ?? stats.mean;
	return stats;
}

function runFuncbeat(code) {
	// Mirror the worklet's exact setup (audio-processor.mjs:237–249): every
	// Math property is bound as a parameter (so `sin`, `cos`, `PI` etc. are
	// available as locals to the returned closure), plus `int` (Math.floor)
	// and `window` (globalThis stand-in).
	const params = Object.getOwnPropertyNames(Math);
	const values = params.map(k => Math[k]);
	params.push('int', 'window');
	values.push(Math.floor, {});  // stand-in for globalThis
	params.push('sampleRate');
	values.push(SAMPLE_RATE);
	let setup;
	try {
		setup = new Function(...params, code);
	} catch(e) { return { error: 'parse setup: ' + e.message }; }
	let f;
	try { f = setup(...values); }
	catch(e) { return { error: 'run setup: ' + e.message }; }
	if(typeof f !== 'function') {
		return { error: 'no fn returned (got ' + typeof f + ')' };
	}
	const out = new Float32Array(SAMPLES);
	const distinct = new Set();
	for(let i = 0; i < SAMPLES; i++) {
		const tSec = i / SAMPLE_RATE;
		let v;
		try { v = f(tSec, SAMPLE_RATE); }
		catch(e) { return { error: 'call@t=' + tSec + ': ' + e.message }; }
		if(typeof v !== 'number' || !Number.isFinite(v)) v = 0;
		v = Math.max(-1, Math.min(1, v));
		out[i] = v;
		distinct.add(Math.round(v * 128));
	}
	const stats = summarize(out, distinct);
	stats.variance *= 16384;
	return stats;
}

function summarize(arr, distinct) {
	let sum = 0;
	for(const v of arr) sum += v;
	const mean = sum / arr.length;
	let varSum = 0;
	for(const v of arr) {
		const d = v - mean;
		varSum += d * d;
	}
	const variance = varSum / arr.length;
	return { mean, variance, distinct: distinct.size };
}

// --- run audit --------------------------------------------------------

const runners = {
	'Bytebeat': runBytebeat,
	'Signed Bytebeat': runSignedBytebeat,
	'Floatbeat': runFloatbeat,
	'Funcbeat': runFuncbeat,
};

let pass = 0, fail = 0, err = 0;
const failures = [];
for(const ex of examples) {
	const runner = runners[ex.mode];
	if(!runner) {
		console.log(`?  [${ ex.mode }] ${ ex.code }`);
		err++;
		failures.push({ ...ex, reason: 'unknown mode' });
		continue;
	}
	const result = runner(ex.code);
	if(result.error) {
		console.log(`E  [${ ex.mode }] ${ ex.code }`);
		console.log(`   ${ result.error }`);
		err++;
		failures.push({ ...ex, reason: result.error });
		continue;
	}
	const audible = result.variance >= MIN_VARIANCE;
	if(audible) {
		pass++;
		console.log(`✓  [${ ex.mode }] ${ ex.code }   (var=${ result.variance.toFixed(0) }, distinct=${ result.distinct })`);
	} else {
		fail++;
		console.log(`✗  [${ ex.mode }] ${ ex.code }`);
		console.log(`   var=${ result.variance.toFixed(2) } distinct=${ result.distinct } mean=${ Number(result.mean).toFixed(2) }`);
		failures.push({ ...ex, reason: `silent: var=${ result.variance.toFixed(2) }, distinct=${ result.distinct }` });
	}
}

console.log('\n──────────────────────');
console.log(`pass: ${ pass }   silent: ${ fail }   error: ${ err }   total: ${ examples.length }`);
if(failures.length) {
	console.log('\nFailures:');
	for(const f of failures) {
		console.log(`  [${ f.mode }] ${ f.code }`);
		console.log(`    → ${ f.reason }`);
	}
	process.exit(1);
}
