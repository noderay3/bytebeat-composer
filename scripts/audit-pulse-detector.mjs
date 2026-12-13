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

await runAll();
