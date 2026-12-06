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

// --- report --------------------------------------------------------

await runAll();

console.log('\n──────────────────────');
console.log(`pass: ${ pass }   fail: ${ fail }   total: ${ pass + fail }`);
if(fail > 0) {
	console.log('\nFailures:');
	for(const f of failures) console.log(`  ${ f.name }: ${ f.error }`);
	process.exit(1);
}
