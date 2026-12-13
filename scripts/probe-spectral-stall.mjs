// Probe: reproduce the spectral detector stall. Feeds a BeatDetector a
// synthetic analyser signal (117 BPM kick + offbeat hats, realistic dB
// spectra) for 60 s at 60 fps and logs beat firings per 5 s bucket.
//
// Usage: node scripts/probe-spectral-stall.mjs

import { BeatDetector } from '../src/dance/beat-detector.mjs';

const FPS = 60;
const DURATION_S = 60;
const BPM = 117;
const beatPeriod = 60 / BPM;
// Scenario from argv: level shift in dB and signal type.
const levelDb = parseFloat(process.argv[2] || '0');
const noiseMode = process.argv[3] === 'noise';

// Synthetic analyser: frequencyBinCount 512, getFloatFrequencyData fills
// dB values. Kick = bass bins (0..8) attack then decay; hats = mid bins
// (8..64) on the offbeat; constant low treble hiss.
function makeAnalyser() {
	const binCount = 512;
	// Aperiodic noise: LCG-driven random spectra, no rhythm.
	let seed = 12345;
	const rand = () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};
	return {
		frequencyBinCount: binCount,
		getFloatFrequencyData(buf) {
			const t = this.tSec;
			if(noiseMode) {
				for(let i = 0; i < binCount; i++) {
					buf[i] = -60 + levelDb + 25 * rand();
				}
				return;
			}
			const phase = t % beatPeriod;
			const kick = Math.exp(-phase * 18);    // fast decay after each beat
			const off = ((t + beatPeriod / 2) % beatPeriod) / beatPeriod;
			const hat = Math.exp(-off * beatPeriod * 40);
			for(let i = 0; i < binCount; i++) {
				let db = -160;
				// Loud kick: bass bins jump from floor to -12 dB on each beat.
				if(i < 8) db = -12 - i * 2 + 30 * (kick - 1);
				else if(i < 64) db = -55 + 20 * hat + 5 * kick;
				else db = -80;
				buf[i] = db + levelDb;
			}
		}
	};
}

const analyser = makeAnalyser();
const det = new BeatDetector(48000);
const dt = 1 / FPS;

// Instrument the beat gate: log this frame's bassFlux vs its threshold.
const origUpdate = det.update.bind(det);
let lastLog = -1;
det.update = (analyser, dt, now) => {
	origUpdate(analyser, dt, now);
	if(now - lastLog >= 0.5) {
		lastLog = now;
		// fluxHistoryIndex was incremented after the write — read the
		// slot this frame wrote.
		const slot = (det.fluxHistoryIndex - 1) % 32;
		const flux = det.fluxHistory[slot];
		console.log(`t ${ now.toFixed(1) } bassFlux ${ flux.toExponential(2) } `
			+ `isBeat ${ det.isBeat } beats ${ det.beatCount } `
			+ `bpm ${ det.estimatedBPM.toFixed(1) }`);
	}
};

const buckets = [];
let bucket = { start: 0, beats: 0 };
for(let f = 0; f < DURATION_S * FPS; f++) {
	const t = f * dt;
	analyser.tSec = t;
	det.update(analyser, dt, t);
	if(t - bucket.start >= 5) {
		buckets.push(bucket);
		bucket = { start: t, beats: 0 };
	}
	if(det.isBeat) bucket.beats++;
}
buckets.push(bucket);

for(const b of buckets) {
	console.log(`t ${ b.start.toFixed(0) }-${ (b.start + 5).toFixed(0) }s: `
		+ `${ String(b.beats).padStart(3) } beats`
		+ `   bpm ${ det.estimatedBPM.toFixed(1) }`
		+ `   conf ${ det.beatPredictionConfidence.toFixed(2) }`);
}
console.log(`total beats: ${ det.beatCount } over ${ DURATION_S }s `
	+ `(expected ~${ noiseMode ? 0 : Math.round(DURATION_S * BPM / 60) }) `
	+ `[level ${ levelDb } dB${ noiseMode ? ', noise' : '' }]`);
