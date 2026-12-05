#!/usr/bin/env node
// Probe the shuffle queue's actual behavior — answers three questions with
// evidence rather than code-reading:
//
//   1. Does every track have an EQUAL chance of playing? (uniformity,
//      with and without 👍 ratings in the pool)
//   2. Is it a true shuffle (every track plays once per cycle)?
//   3. After the queue is exhausted, is a NEW shuffle generated — or does
//      the same sequence repeat?
//
// Usage: node scripts/probe-shuffle.mjs
// Exit 0 on all-pass, 1 if any probe fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const RADIO_PATH = resolve(__dirname, '../src/radio.mjs');

// --- stub the browser globals radio.mjs touches ---------------------

const storage = new Map();
globalThis.localStorage = {
	getItem(k) {
		return storage.has(k) ? storage.get(k) : null;
	},
	setItem(k, v) {
		storage.set(k, String(v));
	},
	removeItem(k) {
		storage.delete(k);
	},
	clear() {
		storage.clear();
	}
};

const { Radio } = await import(RADIO_PATH);

// --- helpers --------------------------------------------------------

let pass = 0; let fail = 0;
const failures = [];
function check(cond, msg) {
	if(cond) {
		pass++; console.log(`  ✓ ${ msg }`);
	} else {
		fail++; failures.push(msg); console.log(`  ✗ ${ msg }`);
	}
}

function makeTracks(n) {
	return Array.from({ length: n }, (_, i) => ({
		hash: String.fromCharCode(65 + i),
		code: `c${ i }`,
		author: 'probe',
		description: `track-${ i }`,
		mode: 'Bytebeat',
		sampleRate: 8000
	}));
}

function newRadio(tracks) {
	const r = new Radio();
	r.setUniverseProvider(() => tracks);
	return r;
}

// Walk n steps of shuffle-next and return the hashes in order.
function walk(r, n) {
	return Array.from({ length: n }, () => r.next().hash);
}

// Force a fresh queue by toggling shuffle off → on.
function rebuild(r) {
	r.setMode('shuffle', false);
	r.setMode('shuffle', true);
}

// --- 1. uniformity with NO ratings ----------------------------------

console.log('\n[1] No ratings — is each track equally likely?');
{
	storage.clear(); // fresh persisted state — sections share the stub
	const N = 10; const TRIALS = 4000;
	const tracks = makeTracks(N);
	const r = newRadio(tracks);
	r.setMode('shuffle', true);

	// (a) every cycle is a permutation: each track exactly once
	let allPermutations = true;
	for(let i = 0; i < 200; i++) {
		rebuild(r);
		const seq = walk(r, N);
		if(new Set(seq).size !== N) allPermutations = false;
	}
	check(allPermutations, `each cycle plays all ${ N } tracks exactly once (200 cycles)`);

	// (b) across many fresh queues, first-position frequency is uniform
	const counts = new Map(tracks.map(t => [t.hash, 0]));
	for(let i = 0; i < TRIALS; i++) {
		rebuild(r);
		counts.set(r.shuffledQueue[0].hash, counts.get(r.shuffledQueue[0].hash) + 1);
	}
	const expected = TRIALS / N;
	const min = Math.min(...counts.values());
	const max = Math.max(...counts.values());
	console.log(`  first-position counts: min=${ min } max=${ max } expected≈${ expected }`);
	check(Math.abs(min - expected) < expected * 0.25 && Math.abs(max - expected) < expected * 0.25,
		`first-position frequency uniform across ${ TRIALS } fresh queues (±25%)`);
}

// --- 2. weighting with a 👍 track ------------------------------------

console.log('\n[2] One 👍 track — equal chance, or weighted?');
{
	storage.clear();
	const N = 10; const CYCLES = 500;
	const tracks = makeTracks(N);
	const r = newRadio(tracks);
	r.setRating(tracks[0], 'up'); // A gets 3× weight
	r.setMode('shuffle', true);

	const counts = new Map(tracks.map(t => [t.hash, 0]));
	for(let i = 0; i < CYCLES; i++) {
		rebuild(r);
		for(const h of walk(r, r.shuffledQueue.length)) counts.set(h, counts.get(h) + 1);
	}
	const upCount = counts.get('A');
	const flatCount = counts.get('B');
	const ratio = upCount / flatCount;
	const perUp = (upCount / CYCLES).toFixed(2);
	const perFlat = (flatCount / CYCLES).toFixed(2);
	console.log(`  per-cycle plays over ${ CYCLES } cycles:`
		+ ` 👍A=${ perUp }  B=${ perFlat }  ratio=${ ratio.toFixed(2) }:1`);
	check(upCount === CYCLES * 3, `👍 track plays 3× per cycle (${ CYCLES * 3 } plays in ${ CYCLES } cycles)`);
	check(flatCount === CYCLES,
		`unrated plays 1× per cycle (${ flatCount } plays in ${ CYCLES } cycles)`);
	check(Math.abs(ratio - 3) < 0.01, `👍:unrated ratio is 3:1, NOT equal — got ${ ratio.toFixed(3) }:1`);
}

// --- 3. exhaustion behavior ------------------------------------------

console.log('\n[3] After the queue is exhausted — new shuffle, or same sequence?');
{
	storage.clear();
	const N = 8;
	const tracks = makeTracks(N);
	const r = newRadio(tracks);
	r.setMode('shuffle', true);
	r.setCurrent(tracks[0]);

	const len = r.shuffledQueue.length;
	const cycle1 = walk(r, len);
	const cycle2 = walk(r, len); // queue exhausted — what comes next?
	const same = cycle1.every((h, i) => h === cycle2[i]);
	console.log(`  cycle1: ${ cycle1.join(' ') }`);
	console.log(`  cycle2: ${ cycle2.join(' ') }`);
	if(same) {
		console.log('  → cycle 2 is the IDENTICAL sequence: the queue wraps, no reshuffle');
		check(true, 'queue wraps and replays the SAME order (no new shuffle at exhaustion)');
	} else {
		console.log('  → cycle 2 differs: a new shuffle was generated at exhaustion');
		check(false, 'expected the same sequence to repeat (per current code), got a reshuffle');
	}

	// but a manual toggle DOES reshuffle
	rebuild(r);
	const cycle3 = walk(r, len);
	const differs = cycle3.some((h, i) => h !== cycle1[i]);
	check(differs, 'toggling shuffle off/on DOES generate a fresh order');
}

// --- 4. stale-queue edge cases ---------------------------------------

console.log('\n[4] When else does the queue (not) rebuild?');
{
	// (a) 👍 added mid-session does not reweight the running queue
	{
		storage.clear();
		const N = 10;
		const tracks = makeTracks(N);
		const r = newRadio(tracks);
		r.setMode('shuffle', true);
		const before = r.shuffledQueue.length;
		r.setRating(tracks[0], 'up');
		const after = r.shuffledQueue.length;
		check(after === before,
			`rating 👍 mid-session does NOT rebuild the queue (len ${ before } → ${ after })`);
	}

	// (b) universe growth (lazy library load) does not add new tracks
	{
		storage.clear();
		let universe = makeTracks(5);
		const r = new Radio();
		r.setUniverseProvider(() => universe);
		r.setMode('shuffle', true);
		const lenBefore = r.shuffledQueue.length;
		universe = makeTracks(20); // composer lazy-loads more tracks
		let sawNew = false;
		for(let i = 0; i < lenBefore * 2; i++) {
			const t = r.next();
			if(t && t.hash.charCodeAt(0) >= 70) sawNew = true; // hashes F..T are new
		}
		check(!sawNew && r.shuffledQueue.length === lenBefore,
			`universe growth does NOT refresh the queue (stuck at ${ lenBefore } tracks of 20)`);
	}
}

// --- summary ---------------------------------------------------------

console.log(`\n${ pass } passed, ${ fail } failed`);
if(fail > 0) {
	console.log('failed checks:');
	for(const f of failures) console.log(`  - ${ f }`);
	process.exit(1);
}
