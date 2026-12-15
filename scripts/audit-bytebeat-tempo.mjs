#!/usr/bin/env node
// Audit the BytebeatDetector's octave-scaled reported tempo: the dance
// tempo (estimatedBPM) must land on the grid octave closest to the pulse
// detector's hint when one is fresh, and fall back to the threshold rule
// (grid < 100 BPM → ×2) when it is not. Grid phase-locking itself is
// untouched.
//
// Usage: node scripts/audit-bytebeat-tempo.mjs
// Exit 0 on all-pass, 1 if any assertion fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DETECTOR_PATH = resolve(__dirname, '../src/dance/bytebeat-detector.mjs');

const { BytebeatDetector, pickTempoScale } = await import(DETECTOR_PATH);

let pass = 0; let fail = 0;
const failures = [];

function ok(cond, msg) {
	if(!cond) throw new Error(msg);
}

function test(name, fn) {
	try {
		fn();
		pass++;
		console.log(`✓ ${ name }`);
	} catch(e) {
		fail++;
		failures.push({ name, error: e.message });
		console.log(`✗ ${ name }`);
		console.log(`  ${ e.message }`);
	}
}

// --- pickTempoScale: pure octave selection -------------------------------

test('pickTempoScale: doubles when hint is one octave up', () => {
	ok(pickTempoScale(70, 140, 1) === 2, `got ${ pickTempoScale(70, 140, 1) }`);
});

test('pickTempoScale: keeps scale 1 when hint matches grid', () => {
	ok(pickTempoScale(140, 140, 1) === 1, `got ${ pickTempoScale(140, 140, 1) }`);
});

test('pickTempoScale: halves when hint is one octave down', () => {
	ok(pickTempoScale(120, 60, 1) === 0.5, `got ${ pickTempoScale(120, 60, 1) }`);
});

test('pickTempoScale: no hint, slow grid → double (threshold rule)', () => {
	ok(pickTempoScale(73, null, 1) === 2, `got ${ pickTempoScale(73, null, 1) }`);
});

test('pickTempoScale: no hint, fast grid → keep (threshold rule)', () => {
	ok(pickTempoScale(120, null, 1) === 1, `got ${ pickTempoScale(120, null, 1) }`);
});

test('pickTempoScale: hysteresis holds on a tie', () => {
	// grid 100, hint 150: scale 1 dist 50, scale 2 dist 50 — tie keeps 1
	ok(pickTempoScale(100, 150, 1) === 1, `got ${ pickTempoScale(100, 150, 1) }`);
});

test('pickTempoScale: hysteresis releases at ≥10% closer', () => {
	// grid 100, hint 160: scale 2 dist 40 ≤ 0.9 × 50 → switch
	ok(pickTempoScale(100, 160, 1) === 2, `got ${ pickTempoScale(100, 160, 1) }`);
});

test('pickTempoScale: triplet loop — hint at 3× grid picks ×3', () => {
	// 347 BEATSTEP INC.: grid 53.8, true beat 161.4 = 3 × grid
	ok(pickTempoScale(53.8, 161.4, 1) === 3, `got ${ pickTempoScale(53.8, 161.4, 1) }`);
});

test('pickTempoScale: ×3 wins over ×2 when hint is closer to 3×', () => {
	ok(pickTempoScale(53.8, 161.4, 2) === 3, `got ${ pickTempoScale(53.8, 161.4, 2) }`);
});

test('pickTempoScale: ×3 does not hijack a plain double', () => {
	ok(pickTempoScale(120, 240, 1) === 2, `got ${ pickTempoScale(120, 240, 1) }`);
});

test('pickTempoScale: third-subdivision loop — hint at grid/3 picks ×⅓', () => {
	ok(pickTempoScale(180, 60, 1) === 1 / 3, `got ${ pickTempoScale(180, 60, 1) }`);
});

// --- detector-level: hint freshness + trusted-path scaling ---------------

function fakeAnalyser() {
	return {
		frequencyBinCount: 512,
		getFloatFrequencyData(buf) { buf.fill(-160); },
		getByteFrequencyData(buf) { buf.fill(0); }
	};
}

function makeDetector(gridBpm, confidence = 0.9) {
	const fallback = { estimatedBPM: 99, isBeat: false, update() {} };
	return new BytebeatDetector(48000, {
		getSampleCount: () => 0,
		getGrid: () => ({ periodSamples: 24000, phaseSamples: 0, confidence, bpm: gridBpm }),
		fallback
	});
}

test('detector: fresh hint scales reported tempo to the matching octave', () => {
	const det = makeDetector(120);
	const now = 10;
	det.setTempoHint(240, now);
	det.update(fakeAnalyser(), 1 / 60, now);
	ok(det.estimatedBPM === 240, `got ${ det.estimatedBPM }`);
});

test('detector: stale hint (>2s) expires to the threshold rule', () => {
	const det = makeDetector(120);
	det.setTempoHint(240, 10);
	det.update(fakeAnalyser(), 1 / 60, 13);
	// hint stale; grid 120 ≥ 100 → ×1
	ok(det.estimatedBPM === 120, `got ${ det.estimatedBPM }`);
});

test('detector: no hint, slow grid doubles', () => {
	const det = makeDetector(73);
	det.update(fakeAnalyser(), 1 / 60, 10);
	ok(det.estimatedBPM === 146, `got ${ det.estimatedBPM }`);
});

test('detector: untrusted grid still delegates to the fallback', () => {
	const det = makeDetector(73, 0.1);
	det.update(fakeAnalyser(), 1 / 60, 10);
	ok(det.estimatedBPM === 99, `got ${ det.estimatedBPM }`);
});

console.log('──────────────────────');
console.log(`pass: ${ pass }   fail: ${ fail }   total: ${ pass + fail }`);
if(failures.length) process.exit(1);
