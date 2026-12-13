#!/usr/bin/env node
// Audit the beat-grid module: synthetic bytebeats with known rhythmic
// structure must yield exact period/phase recovery; silence, NaN code and
// aperiodic noise must yield null (no rhythm found). Also audits the
// BytebeatDetector's sample-clock phase-locking and fallback delegation.
//
// Usage: node scripts/audit-beat-grid.mjs
// Exit 0 on all-pass, 1 if any assertion fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const GRID_PATH = resolve(__dirname, '../src/dance/beat-grid.mjs');
const DETECTOR_PATH = resolve(__dirname, '../src/dance/bytebeat-detector.mjs');
const SPECTRAL_PATH = resolve(__dirname, '../src/dance/beat-detector.mjs');

const queue = [];
let pass = 0; let fail = 0;
const failures = [];

function test(name, fn) {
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
	console.log('──────────────────────');
	console.log(`pass: ${ pass }   fail: ${ fail }   total: ${ queue.length }`);
	if(failures.length) process.exit(1);
}

function ok(v, msg) {
	if(!v) throw new Error(msg || 'expected truthy');
}
function near(a, b, tol, msg) {
	if(Math.abs(a - b) > tol) {
		throw new Error(`${ msg || 'near' }: expected ~${ b } (±${ tol }), got ${ a }`);
	}
}

// Aperiodic noise: a 16384-entry LCG table (period 16384 samples = 512 env
// bins at 8 kHz — above the 375-bin max lag, so nothing in the tempo range
// aligns). A 256-entry table would be audio-rate periodic and alias.
function noiseFormula() {
	let seed = 987654321;
	const vals = [];
	for(let i = 0; i < 16384; i++) {
		seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
		vals.push((seed >> 16) & 255);
	}
	return `[${ vals.join(',') }][t & 16383]`;
}

const { computeBeatGrid, computeBeatGridFromSamples, computeOnsetEnvelope } =
	await import(GRID_PATH);

// --- beat-grid core --------------------------------------------------

test('impulse train: exact period/phase recovery', async () => {
	const grid = computeBeatGrid('t % 4096 < 64 ? 200 : 0', { sampleRate: 8000 });
	ok(grid, 'grid is null');
	near(grid.periodSamples, 4096, 8, 'periodSamples');
	near(grid.phaseSamples, 0, 64, 'phaseSamples');
	near(grid.bpm, 117.2, 1, 'bpm');
	ok(grid.confidence > 0.15, `confidence ${ grid.confidence } below floor`);
});

test('half-time: 8192 period not the 4096 alias', async () => {
	const grid = computeBeatGrid('t % 8192 < 64 ? 200 : 0', { sampleRate: 8000 });
	ok(grid, 'grid is null');
	near(grid.periodSamples, 8192, 8, 'periodSamples');
});

test('kick+hat: kick period dominates the hat', async () => {
	const grid = computeBeatGrid('t % 4096 < 64 ? 200 : t % 2048 < 32 ? 80 : 0',
		{ sampleRate: 8000 });
	ok(grid, 'grid is null');
	near(grid.periodSamples, 4096, 8, 'periodSamples');
});

test('rate invariance: same tempo at 44100', async () => {
	// 4096 samples @ 8 kHz = 0.512 s → 22628 samples @ 44.1 kHz.
	const grid = computeBeatGrid('t % 22628 < 708 ? 200 : 0', { sampleRate: 44100 });
	ok(grid, 'grid is null');
	near(grid.periodSamples, 22628, 100, 'periodSamples');
	near(grid.bpm, 117.2, 1, 'bpm');
});

test('silence: constant zero yields null', async () => {
	const grid = computeBeatGrid('0', { sampleRate: 8000 });
	ok(grid === null, `expected null, got ${ JSON.stringify(grid) }`);
});

test('NaN code (t % 0) yields null', async () => {
	const grid = computeBeatGrid('t % 0', { sampleRate: 8000 });
	ok(grid === null, `expected null, got ${ JSON.stringify(grid) }`);
});

test('aperiodic noise yields null', async () => {
	const grid = computeBeatGrid(noiseFormula(), { sampleRate: 8000 });
	ok(grid === null, `expected null, got ${ JSON.stringify(grid) }`);
});

test('computeOnsetEnvelope: bin count and rate', async () => {
	const sr = 8000; const n = sr * 4;
	const samples = new Float32Array(n);
	for(let t = 0; t < n; t++) samples[t] = t % 4096 < 64 ? 0.78 : 0;
	const { envelope, envRate } = computeOnsetEnvelope(samples, sr);
	near(envRate, 250, 0.01, 'envRate');
	ok(envelope.length === Math.floor(n / (sr / envRate)),
		`envelope length ${ envelope.length }`);
});

test('computeBeatGridFromSamples matches computeBeatGrid', async () => {
	const sr = 8000; const n = sr * 10;
	const samples = new Float32Array(n);
	for(let t = 0; t < n; t++) samples[t] = t % 4096 < 64 ? 200 / 127.5 - 1 : 0;
	const g1 = computeBeatGridFromSamples(samples, sr);
	const g2 = computeBeatGrid('t % 4096 < 64 ? 200 : 0', { sampleRate: 8000, seconds: 10 });
	ok(g1 && g2, 'grids null');
	near(g1.periodSamples, g2.periodSamples, 1, 'period mismatch');
});

// --- BytebeatDetector ------------------------------------------------

const { BytebeatDetector } = await import(DETECTOR_PATH);

function stubAnalyser() {
	return {
		getByteFrequencyData(arr) {
			arr.fill(0);
		},
		getByteTimeDomainData(arr) {
			arr.fill(128);
		}
	};
}

// Fake sample clock + trusted grid.
function makeDetector(grid, clock) {
	const fallback = {
		isBeat: false,
		estimatedBPM: 99,
		bassEnergy: 0.5,
		midEnergy: 0.4,
		trebEnergy: 0.3,
		isDownbeat: false,
		beatInBar: 2,
		kickDensity: 0.6,
		snareProminence: 0.2,
		beatPredictionConfidence: 0.7,
		vibeIntensity: 0.5,
		update() {
			this.updated = (this.updated || 0) + 1;
		}
	};
	const det = new BytebeatDetector(8000, {
		getSampleCount: () => clock.sample,
		getGrid: () => grid,
		fallback
	});
	return { det, fallback };
}

test('detector: fires isBeat exactly at grid crossings', async () => {
	const clock = { sample: 0 };
	const grid = { bpm: 117.2, periodSamples: 4096, phaseSamples: 0, confidence: 0.9 };
	const { det } = makeDetector(grid, clock);
	const analyser = stubAnalyser();
	// Advance 4096 samples per update (one beat per update at ~62 fps × 8 kHz
	// would be ~129 samples; here use big steps for determinism).
	let fired = 0;
	for(let i = 0; i < 10; i++) {
		clock.sample += 4096;
		det.update(analyser, 1 / 60, i / 60);
		if(det.isBeat) fired++;
	}
	ok(fired === 10, `expected 10 firings, got ${ fired }`);
	ok(det.estimatedBPM === 117.2, `bpm ${ det.estimatedBPM }`);
	ok(det.gridActive === true, 'gridActive should be true');
});

test('detector: no catch-up burst after a stall', async () => {
	const clock = { sample: 0 };
	const grid = { bpm: 117.2, periodSamples: 4096, phaseSamples: 0, confidence: 0.9 };
	const { det } = makeDetector(grid, clock);
	const analyser = stubAnalyser();
	det.update(analyser, 1 / 60, 0);
	// Stall: jump 3 beat periods in one update.
	clock.sample += 3 * 4096;
	det.update(analyser, 1, 1);
	ok(det.isBeat === true, 'should fire once on resume');
	// And the next update with no crossing must not fire.
	det.update(analyser, 1 / 60, 2 / 60);
	ok(det.isBeat === false, 'must not fire again without a crossing');
});

test('detector: low-confidence grid delegates to fallback', async () => {
	const clock = { sample: 0 };
	const grid = { bpm: 117.2, periodSamples: 4096, phaseSamples: 0, confidence: 0.1 };
	const { det, fallback } = makeDetector(grid, clock);
	const analyser = stubAnalyser();
	det.update(analyser, 1 / 60, 0);
	clock.sample += 4096;
	det.update(analyser, 1 / 60, 1 / 60);
	ok(det.isBeat === fallback.isBeat, 'isBeat must mirror fallback');
	ok(det.estimatedBPM === fallback.estimatedBPM, 'bpm must mirror fallback');
	ok(det.beatInBar === fallback.beatInBar, 'beatInBar must mirror fallback');
	ok(det.gridActive === false, 'gridActive should be false');
	ok(fallback.updated === 2, 'fallback must be updated when delegating');
});

test('detector: absent grid delegates to fallback', async () => {
	const clock = { sample: 0 };
	const { det, fallback } = makeDetector(null, clock);
	const analyser = stubAnalyser();
	det.update(analyser, 1 / 60, 0);
	ok(det.isBeat === fallback.isBeat, 'isBeat must mirror fallback');
	ok(det.gridActive === false, 'gridActive should be false');
});

test('detector: grid provider computes once across instances', async () => {
	let computes = 0;
	const cache = new Map();
	const provider = hash => {
		if(!cache.has(hash)) {
			computes++;
			cache.set(hash, { bpm: 117.2, periodSamples: 4096, phaseSamples: 0, confidence: 0.9 });
		}
		return cache.get(hash);
	};
	const clock = { sample: 0 };
	const mk = () => new BytebeatDetector(8000, {
		getSampleCount: () => clock.sample,
		getGrid: () => provider('hash1'),
		fallback: {
			update() {},
			isBeat: false,
			estimatedBPM: 0,
			bassEnergy: 0,
			midEnergy: 0,
			trebEnergy: 0,
			isDownbeat: false,
			beatInBar: 0,
			kickDensity: 0,
			snareProminence: 0,
			beatPredictionConfidence: 0,
			vibeIntensity: 0
		}
	});
	const a = mk(); const b = mk();
	const analyser = stubAnalyser();
	a.update(analyser, 1 / 60, 0);
	b.update(analyser, 1 / 60, 0);
	ok(computes === 1, `provider computed ${ computes } times, expected 1`);
});

// ─── Spectral detector: no-stall regression ─────────────────────────────
// Regression for the "spectral stall" bug: _loadMagnitudes divided
// magnitudes by fftSize, shrinking flux ~1000× below minAbsoluteFlux —
// beats fired only on from-silence transients, then the gate shut and the
// cat slowed to a stop. The detector must fire steadily for the full run
// and be level-invariant (thresholds are on the raw dB→linear scale, same
// as HybridDetector's proven constants).

test('spectral: steady kick train fires for the full 30 s (no stall)', async() => {
	const { BeatDetector } = await import(SPECTRAL_PATH);
	const det = new BeatDetector(48000);
	const analyser = makeKickAnalyser(0);
	const dt = 1 / 60;
	let beats = 0;
	const perBucket = [];
	let bucket = 0;
	for(let f = 0; f < 30 * 60; f++) {
		const t = f * dt;
		analyser.tSec = t;
		det.update(analyser, dt, t);
		if(det.isBeat) {
			beats++; bucket++;
		}
		if((f + 1) % (5 * 60) === 0) {
			perBucket.push(bucket); bucket = 0;
		}
	}
	ok(beats >= 30 * 117 / 60 * 0.7, `expected ≥~102 beats in 30 s, got ${ beats }`);
	ok(perBucket.every(b => b >= 5), `stall detected — 5 s buckets: ${ perBucket }`);
});

test('spectral: level invariance — quiet mix (-20 dB) still fires', async() => {
	const { BeatDetector } = await import(SPECTRAL_PATH);
	const det = new BeatDetector(48000);
	const analyser = makeKickAnalyser(-20);
	const dt = 1 / 60;
	let beats = 0;
	for(let f = 0; f < 30 * 60; f++) {
		const t = f * dt;
		analyser.tSec = t;
		det.update(analyser, dt, t);
		if(det.isBeat) beats++;
	}
	ok(beats >= 30 * 117 / 60 * 0.7, `expected ≥~102 beats in 30 s at -20 dB, got ${ beats }`);
});

// Synthetic analyser: 117 BPM kick (bass bins 0-8 attack/decay) + offbeat
// hats (mid bins). levelDb shifts the whole spectrum to test invariance.
function makeKickAnalyser(levelDb) {
	const BPM = 117;
	const beatPeriod = 60 / BPM;
	const binCount = 512;
	return {
		frequencyBinCount: binCount,
		tSec: 0,
		getFloatFrequencyData(buf) {
			const t = this.tSec;
			const phase = t % beatPeriod;
			const kick = Math.exp(-phase * 18);
			const off = ((t + beatPeriod / 2) % beatPeriod) / beatPeriod;
			const hat = Math.exp(-off * beatPeriod * 40);
			for(let i = 0; i < binCount; i++) {
				let db = -160;
				if(i < 8) db = -12 - i * 2 + 30 * (kick - 1);
				else if(i < 64) db = -55 + 20 * hat + 5 * kick;
				else db = -80;
				buf[i] = db + levelDb;
			}
		}
	};
}

await runAll();
