#!/usr/bin/env node
// Audit the library module's pure logic — currently just the
// track-count helper used to annotate library section headers.
//
// Usage: node scripts/audit-library.mjs
// Exit 0 on all-pass, 1 if any assertion fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LIBRARY_PATH = resolve(__dirname, '../src/library.mjs');

const { countLibraryTracks } = await import(LIBRARY_PATH);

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

// Minimal track shape — count must not care about fields.
const s = { hash: 'x', code: 't' };

// --- tests ---------------------------------------------------------

test('flat author blocks', () => {
	eq(countLibraryTracks([{ songs: [s, s, s] }, { songs: [s] }]), 4);
});

test('nested songs count leaves, not blocks', () => {
	eq(countLibraryTracks([{ songs: [{ songs: [s, s] }, s] }]), 3);
});

test('multi-author sums across blocks', () => {
	eq(countLibraryTracks([{ songs: [s, s] }, { songs: [s, s, s] }]), 5);
});

test('empty array counts 0', () => {
	eq(countLibraryTracks([]), 0);
});

test('element without songs counts as one track (spec rule)', () => {
	eq(countLibraryTracks([{}]), 1);
});

test('empty songs array counts 0', () => {
	eq(countLibraryTracks([{ songs: [] }]), 0);
});

test('null elements are skipped, not fatal', () => {
	eq(countLibraryTracks([null, { songs: [s] }, undefined]), 1);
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
