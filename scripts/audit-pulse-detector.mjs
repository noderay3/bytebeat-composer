#!/usr/bin/env node
// Audit the PulseDetector: the merged general beat detector. Synthetic
// analysers with known rhythmic structure must produce finite outputs,
// correct band routing, and (in later tasks) beat firings aligned to the
// known grid.
//
// Usage: node scripts/audit-pulse-detector.mjs
// Exit 0 on all-pass, 1 if any assertion fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PULSE_PATH = resolve(__dirname, '../src/dance/pulse-detector.mjs');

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
const OUTPUT_FIELDS = [
	'isBeat', 'estimatedBPM', 'bassEnergy', 'midEnergy', 'trebEnergy',
	'isDownbeat', 'beatInBar', 'kickDensity', 'snareProminence',
	'beatPredictionConfidence', 'vibeIntensity', 'lastBeatTime',
	'beatPhase', 'timeToNextBeat'
];

function assertFinite(det, msg) {
	for(const f of OUTPUT_FIELDS) {
		const v = det[f];
		if(typeof v === 'number') {
			ok(Number.isFinite(v), `${ msg }: ${ f } is not finite (${ v })`);
		}
	}
}

// Constant -160 dB spectrum: silence as the analyser reports it.
function makeSilentAnalyser(binCount = 512) {
	return {
		frequencyBinCount: binCount,
		minDecibels: -100,
		getFloatFrequencyData(buf) {
			buf.fill(-160);
		}
	};
}

test('pulse: outputs are finite on silent input', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const analyser = makeSilentAnalyser();
	const dt = 1 / 60;
	for(let f = 0; f < 600; f++) {
		det.update(analyser, dt, f * dt);
		assertFinite(det, `frame ${ f }`);
		ok(!det.isBeat, `frame ${ f }: silent input must not fire`);
	}
});

test('pulse: survives a non-finite frame', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const good = makeSilentAnalyser();
	const bad = {
		frequencyBinCount: 512,
		minDecibels: -100,
		getFloatFrequencyData(buf) {
			buf.fill(Infinity);
		}
	};
	const dt = 1 / 60;
	for(let f = 0; f < 100; f++) det.update(good, dt, f * dt);
	det.update(bad, dt, 100 * dt);
	assertFinite(det, 'after Infinity frame');
	for(let f = 101; f < 200; f++) {
		det.update(good, dt, f * dt);
		assertFinite(det, `frame ${ f }`);
	}
});

test('pulse: band edges scale with sampleRate', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	// Full-scale 300 Hz sine: mid band (250-2000 Hz) at both rates.
	const makeSineAnalyser = sr => {
		const binCount = 512;
		const binHz = sr / 1024;
		const peakBin = Math.round(300 / binHz);
		return {
			frequencyBinCount: binCount,
			minDecibels: -100,
			getFloatFrequencyData(buf) {
				buf.fill(-160);
				buf[peakBin] = -14;
				buf[peakBin - 1] = -22;
				buf[peakBin + 1] = -22;
			}
		};
	};
	for(const sr of [48000, 44100]) {
		const det = new PulseDetector(sr);
		det.update(makeSineAnalyser(sr), 1 / 60, 0);
		det.update(makeSineAnalyser(sr), 1 / 60, 1 / 60);
		ok(det.midEnergy > det.bassEnergy,
			`sr ${ sr }: midEnergy ${ det.midEnergy } must exceed bassEnergy ${ det.bassEnergy }`);
	}
});

test('pulse: handles analyser smaller than fftSize/2', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const analyser = makeSilentAnalyser(256);
	const dt = 1 / 60;
	for(let f = 0; f < 300; f++) {
		det.update(analyser, dt, f * dt);
		assertFinite(det, `frame ${ f }`);
	}
});

// Synthetic analyser: kick (bass bins 0-8 attack/decay) + offbeat hats
// (mid bins). levelDb shifts the whole spectrum; muteHighBins zeroes all
// bins above HIGH_CUT (8 kHz-rendered tracks have no content up there).
const KICK_BPM = 117;
function makeKickAnalyser(levelDb = 0, bpm = KICK_BPM, muteHighBins = false) {
	const beatPeriod = 60 / bpm;
	const binCount = 512;
	// bins ≥ 85 ≈ 4 kHz at 48 kHz / fftSize 1024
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
				else if(!muteHighBins) db = -80;
				buf[i] = db + levelDb;
			}
		}
	};
}

// Run a detector against an analyser for `seconds`, return firing times.
function runDetector(det, analyser, seconds, fps = 60) {
	const firings = [];
	const dt = 1 / fps;
	for(let f = 0; f < seconds * fps; f++) {
		const t = f * dt;
		analyser.tSec = t;
		det.update(analyser, dt, t);
		if(det.isBeat) firings.push(t);
	}
	return firings;
}

// Firings within ±50 ms of a kick train at `period` spacing (phase 0).
function countHits(firings, period, tol = 0.05) {
	let hits = 0;
	for(const t of firings) {
		const pos = t % period;
		if(Math.min(pos, period - pos) <= tol) hits++;
	}
	return hits;
}

test('pulse: fires on 117 BPM kick train', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const analyser = makeKickAnalyser();
	const firings = runDetector(det, analyser, 30);
	const period = 60 / KICK_BPM;
	const expected = Math.floor(30 / period);
	const hits = countHits(firings, period);
	ok(hits >= expected * 0.7,
		`expected ≥${ Math.floor(expected * 0.7) } hits of ${ expected }, ` +
		`got ${ hits } (${ firings.length } firings)`);
});

test('pulse: no double-fire at slow tempo', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const analyser = makeKickAnalyser(0, 60);
	const firings = runDetector(det, analyser, 30);
	const period = 1.0;
	const hits = countHits(firings, period);
	ok(firings.length > 0, 'no firings at all');
	const precision = hits / firings.length;
	ok(precision >= 0.9,
		`precision ${ precision.toFixed(2) } (${ hits } hits / ${ firings.length } firings)`);
});

test('pulse: fires on 8 kHz-style spectrum', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const analyser = makeKickAnalyser(0, KICK_BPM, true);
	const firings = runDetector(det, analyser, 30);
	const period = 60 / KICK_BPM;
	const expected = Math.floor(30 / period);
	const hits = countHits(firings, period);
	ok(hits >= expected * 0.7,
		`expected ≥${ Math.floor(expected * 0.7) } hits of ${ expected }, ` +
		`got ${ hits } (${ firings.length } firings)`);
});

test('pulse: silent input produces zero firings', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const analyser = makeSilentAnalyser();
	const firings = runDetector(det, analyser, 10);
	ok(firings.length === 0, `silent input fired ${ firings.length } times`);
});

test('pulse: BPM converges to 117 ±3%', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const analyser = makeKickAnalyser();
	runDetector(det, analyser, 30);
	const err = Math.abs(det.estimatedBPM - KICK_BPM) / KICK_BPM;
	ok(err < 0.03, `estimatedBPM ${ det.estimatedBPM.toFixed(1) }, err ${ (err * 100).toFixed(1) }%`);
});

test('pulse: clamped octave counts as correct multiple', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	// 256 BPM is above maxBPM (220) — the detector must land on 128,
	// a valid integer multiple, with real confidence in it.
	const analyser = makeKickAnalyser(0, 256);
	runDetector(det, analyser, 30);
	const err = Math.abs(det.estimatedBPM - 128) / 128;
	ok(err < 0.03,
		`estimatedBPM ${ det.estimatedBPM.toFixed(1) }, expected ~128 (err ${ (err * 100).toFixed(1) }%)`);
	ok(det.beatPredictionConfidence > 0.3,
		`confidence ${ det.beatPredictionConfidence.toFixed(2) } must exceed 0.3`);
});

test('pulse: tempo survives a detection gap', async() => {
	const { PulseDetector } = await import(PULSE_PATH);
	const det = new PulseDetector(48000);
	const kick = makeKickAnalyser();
	const silent = makeSilentAnalyser();
	const dt = 1 / 60;
	const firings = [];
	for(let f = 0; f < 30 * 60; f++) {
		const t = f * dt;
		const analyser = t < 10 || t >= 20 ? kick : silent;
		analyser.tSec = t;
		det.update(analyser, dt, t);
		if(det.isBeat) firings.push(t);
	}
	const resume = firings.find(t => t >= 20);
	ok(resume !== undefined && resume < 22,
		`firings must resume within 2 s of audio resuming (first: ${ resume })`);
	const err = Math.abs(det.estimatedBPM - KICK_BPM) / KICK_BPM;
	ok(err < 0.05,
		`estimatedBPM ${ det.estimatedBPM.toFixed(1) } after gap, err ${ (err * 100).toFixed(1) }%`);
});

await runAll();
