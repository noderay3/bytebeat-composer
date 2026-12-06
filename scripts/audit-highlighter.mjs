#!/usr/bin/env node
// Audit the highlighter's master-toggle logic — the enabled gate, the
// parse skip when master is off, and no stale ranges on re-enable.
//
// Usage: node scripts/audit-highlighter.mjs
// Exit 0 on all-pass, 1 if any assertion fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HIGHLIGHTER_PATH = resolve(__dirname, '../src/highlighter.mjs');

const { Highlighter } = await import(HIGHLIGHTER_PATH);

// --- tiny test framework -------------------------------------------

let pass = 0, fail = 0;
const failures = [];
const queue = [];
function test(name, fn) { queue.push({ name, fn }); }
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

function eq(got, want) {
	if(got !== want) throw new Error(`eq: expected ${ want }, got ${ got }`);
}

// Parses to a ternary branch — the canonical sample for updateCode.
const SAMPLE = 't?t*2:t*3';

// --- tests ---------------------------------------------------------

test('default state: master on, enabled true', () => {
	const h = new Highlighter();
	eq(h.master, true);
	eq(h.enabled, true);
});

test('master off disables even with per-modes on', () => {
	const h = new Highlighter();
	h.master = false;
	eq(h.enabled, false);
});

test('master on, all per-modes off -> disabled', () => {
	const h = new Highlighter();
	h.ternary = false;
	h.shortCircuit = false;
	h.bitShift = false;
	h.operatorGlow = false;
	eq(h.enabled, false);
});

test('master on, one per-mode on -> enabled (independence)', () => {
	const h = new Highlighter();
	h.ternary = false;
	h.shortCircuit = false;
	h.bitShift = false;
	h.operatorGlow = true;
	eq(h.enabled, true);
});

test('master off: updateCode skips the parse', () => {
	const h = new Highlighter();
	h.master = false;
	eq(h.updateCode(SAMPLE), false);
});

test('master on: updateCode parses ternary code', () => {
	const h = new Highlighter();
	eq(h.updateCode(SAMPLE), true);
});

test('master off after parse: tick returns null (no stale ranges)', () => {
	const h = new Highlighter();
	eq(h.updateCode(SAMPLE), true);
	h.master = false;
	eq(h.tick(0), null);
});

test('re-enable after master off: parse state is clean, parsing works again', () => {
	const h = new Highlighter();
	h.updateCode(SAMPLE);
	h.master = false;
	h.updateCode(SAMPLE);
	h.master = true;
	// _evalFn was reset by the master-off updateCode; tick must not
	// emit until updateCode runs again with master on...
	eq(h.tick(0), null);
	// ...and that re-parse succeeds (the reset didn't break parsing).
	eq(h.updateCode(SAMPLE), true);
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
