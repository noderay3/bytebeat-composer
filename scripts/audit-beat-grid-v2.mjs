// Audit — beat-grid v2: sample-exact loop + onset-support beats-per-loop.
//
// v1's autocorrelation finds the LOOP period but cannot split a loop into
// beats when the beats differ (kick vs snare: low similarity, so the loop
// itself wins). v2 finds the loop by waveform autocorrelation (FFT), folds
// the onset envelope modulo it, and picks the largest beats-per-loop where
// every beat phase has onset support.
//
// Synthetic PCM cases at 48 kHz — no formula compilation needed.

import { computeBeatGridV2 } from '../src/dance/beat-grid-v2.mjs';

const SR = 48000;
let pass = 0; let fail = 0;
function ok(cond, msg) {
	if(cond) { pass++; } else { fail++; console.error(`✗ ${ msg }`); }
}
function test(name, fn) {
	try { fn(); } catch(err) { fail++; console.error(`✗ ${ name }: ${ err.message }`); }
}

/// Deterministic 32-bit PRNG (mulberry32) — Math.imul keeps it in float64
/// range (a naive LCG overflows and produces correlated garbage).
function prng(seed) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
	};
}

/// Render a hit: sine burst or noise burst with exponential decay. Both
/// get a sharp attack — sines a 50-sample ramp plus a broadband beater
/// click (real kicks carry one; a pure sine fading in over a full period
/// has no onset for the envelope to see, and its slow slew loses to any
/// neighbor inside the detrend window).
function sineBurst(buf, at, freq, len, amp) {
	noiseBurst(buf, at, 200, amp * 0.4, (freq * 7919 + len) | 0);
	for(let i = 0; i < len && at + i < buf.length; i++) {
		buf[at + i] += amp * Math.min(1, i / 50)
			* Math.sin(2 * Math.PI * freq * i / SR) * Math.exp(-i / (len / 4));
	}
}
function noiseBurst(buf, at, len, amp, seed) {
	const rand = prng(seed);
	for(let i = 0; i < len && at + i < buf.length; i++) {
		buf[at + i] += amp * (rand() * 2 - 1) * Math.exp(-i / (len / 4));
	}
}

const SECONDS = 8;
const N = SECONDS * SR;

test('v2: kick/snare loop — differing beats split 2-per-loop', () => {
	const buf = new Float32Array(N);
	// loop 32768 samples (87.9 BPM loop); kick at 0, snare at 16384
	for(let base = 0; base < N; base += 32768) {
		sineBurst(buf, base, 60, 6000, 0.9);
		noiseBurst(buf, base + 16384, 4000, 0.7, 12345);
	}
	const g = computeBeatGridV2(buf, SR);
	ok(g !== null, 'got a grid');
	if(!g) return;
	ok(g.beatsPerLoop === 2, `beatsPerLoop 2, got ${ g.beatsPerLoop }`);
	ok(Math.abs(g.bpm - 175.8) < 2, `bpm ≈ 175.8, got ${ g.bpm.toFixed(1) }`);
	ok(Math.abs(g.periodSamples - 16384) < 200,
		`period ≈ 16384, got ${ g.periodSamples }`);
});

test('v2: identical beats stay one beat per loop', () => {
	const buf = new Float32Array(N);
	for(let base = 0; base < N; base += 16384) sineBurst(buf, base, 60, 6000, 0.9);
	const g = computeBeatGridV2(buf, SR);
	ok(g !== null, 'got a grid');
	if(!g) return;
	ok(g.beatsPerLoop === 1, `beatsPerLoop 1, got ${ g.beatsPerLoop }`);
	ok(Math.abs(g.bpm - 175.8) < 2, `bpm ≈ 175.8, got ${ g.bpm.toFixed(1) }`);
});

test('v2: triplet loop — three differing hits split 3-per-loop', () => {
	const buf = new Float32Array(N);
	// loop 49152 samples (58.6 BPM loop); three different hits
	for(let base = 0; base < N; base += 49152) {
		sineBurst(buf, base, 60, 6000, 0.9);
		noiseBurst(buf, base + 16384, 4000, 0.7, 999);
		sineBurst(buf, base + 32768, 120, 4000, 0.5);
	}
	const g = computeBeatGridV2(buf, SR);
	ok(g !== null, 'got a grid');
	if(!g) return;
	ok(g.beatsPerLoop === 3, `beatsPerLoop 3, got ${ g.beatsPerLoop }`);
	ok(Math.abs(g.bpm - 175.8) < 2, `bpm ≈ 175.8, got ${ g.bpm.toFixed(1) }`);
});

test('v2: single hit per loop does not split', () => {
	const buf = new Float32Array(N);
	for(let base = 0; base < N; base += 32768) sineBurst(buf, base, 60, 6000, 0.9);
	const g = computeBeatGridV2(buf, SR);
	ok(g !== null, 'got a grid');
	if(!g) return;
	ok(g.beatsPerLoop === 1, `beatsPerLoop 1, got ${ g.beatsPerLoop }`);
	ok(Math.abs(g.bpm - 87.9) < 1.5, `bpm ≈ 87.9, got ${ g.bpm.toFixed(1) }`);
});

test('v2: beat phase lands on the first onset', () => {
	const buf = new Float32Array(N);
	for(let base = 0; base < N; base += 32768) {
		sineBurst(buf, base, 60, 6000, 0.9);
		noiseBurst(buf, base + 16384, 4000, 0.7, 555);
	}
	const g = computeBeatGridV2(buf, SR);
	ok(g !== null, 'got a grid');
	if(!g) return;
	const phase = ((g.phaseSamples % g.periodSamples) + g.periodSamples)
		% g.periodSamples;
	ok(phase < 1200, `phase near 0, got ${ phase.toFixed(0) }`);
});

test('v2: evolving track — no exact loop, folds on the envelope period', () => {
	const buf = new Float32Array(N);
	// Hits every 1.25 s (48 BPM); each hit's chirp differs (different start
	// frequency) so the waveform never repeats exactly and the envelope
	// carries the rhythm.
	for(let hit = 0; hit * 1.25 < SECONDS; hit++) {
		const at = Math.round(hit * 1.25 * SR);
		const f0 = 120 + 120 * Math.sin(hit * 1.7);
		for(let i = 0; i < 30000 && at + i < buf.length; i++) {
			const f = f0 + 120 * i / 30000;
			buf[at + i] += 0.8 * Math.min(1, i / 50)
				* Math.sin(2 * Math.PI * f * i / SR) * Math.exp(-i / 7500);
		}
	}
	const g = computeBeatGridV2(buf, SR);
	ok(g !== null, 'got a grid');
	if(!g) return;
	ok(g.basis === 'envelope', `basis envelope, got ${ g.basis }`);
	ok(Math.abs(g.bpm - 48) < 2, `bpm ≈ 48, got ${ g.bpm.toFixed(1) }`);
});

test('v2: noise → null', () => {
	const rand = prng(7);
	const buf = new Float32Array(N);
	for(let i = 0; i < N; i++) buf[i] = rand() * 2 - 1;
	ok(computeBeatGridV2(buf, SR) === null, 'noise gives no grid');
});

test('v2: silence → null', () => {
	ok(computeBeatGridV2(new Float32Array(N), SR) === null, 'silence gives no grid');
});

console.log(`\nbeat-grid-v2: pass ${ pass }  fail ${ fail }  total ${ pass + fail }`);
process.exit(fail > 0 ? 1 : 0);
