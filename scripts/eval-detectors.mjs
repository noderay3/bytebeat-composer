// Batch detector evaluation — score HybridDetector ("hybrid") and
// BeatDetector ("spectral") against the stored beat grids for every
// corpus track that has one. This is the feedback loop for detector
// tuning: aggregate metrics + worst-offender lists, fully headless.
//
// Ground truth = the machine-generated grids in analysis-results.json
// (Ray-approved as the reference). The objective allows bobbing at any
// integer multiple of the grid beat, so all metrics are multiple-aware.
//
// Usage: node scripts/eval-detectors.mjs [--seconds 30] [--limit N]
//        [--rate 48000] [--out eval-results.json]

import { readFileSync, writeFileSync } from 'node:fs';
import { loadAllTracks } from '../src/analysis/corpus.mjs';
import { compileFormula, snapshotGlobals, cleanupGlobals } from '../src/analysis/eval.mjs';
import { blackmanWindow, spectrumDb } from '../src/analysis/fft.mjs';
import { HybridDetector } from '../src/dance/hybrid-detector.mjs';
import { BeatDetector } from '../src/dance/beat-detector.mjs';
import { PulseDetector } from '../src/dance/pulse-detector.mjs';

const { stdout } = process;

const args = process.argv.slice(2);
function argValue(name, fallback) {
	const i = args.indexOf(name);
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const seconds = parseFloat(argValue('--seconds', '30'));
const limit = parseInt(argValue('--limit', '0'), 10);
const rate = parseFloat(argValue('--rate', '48000'));
const out = argValue('--out', 'eval-results.json');
const BUDGET_MS = 2000;
const FPS = 60;
const FFT_SIZE = 1024;
const TOL_S = 0.05;    // multiple-aware P/R tolerance (±50 ms)
const LOCK_R = 0.6;    // resultant-length threshold for "locked"
const LOCK_HOLD_S = 4; // R must hold this long to count as locked

/// Render up to `seconds` of a track (same pattern as analyze-beat-grids).
/// Returns Float32Array in [-1, 1] or null on compile error.
function renderTrack(code, mode, sr) {
	let fn;
	try {
		fn = compileFormula(code, mode, sr);
	} catch(_) {
		return null;
	}
	const count = Math.min(Math.floor(seconds * sr), 3e6);
	const samples = new Float32Array(count);
	const deadline = Date.now() + BUDGET_MS;
	let throwsAlways = false;
	for(let base = 0; base < count && !throwsAlways; base += 4096) {
		const end = Math.min(count, base + 4096);
		if(base > 0 && Date.now() > deadline) break;
		try {
			for(let t = base; t < end; t++) samples[t] = fn(t);
		} catch(_) {
			let threw = 0;
			for(let t = base; t < end; t++) {
				let v;
				try {
					v = fn(t);
				} catch(_) {
					v = -1;
					threw++;
				}
				samples[t] = v;
			}
			if(threw === end - base) throwsAlways = true;
		}
	}
	for(let t = 0; t < count; t++) {
		samples[t] = samples[t] < 0 ? 0 : samples[t] / 127.5 - 1;
	}
	return samples;
}

/// Linear-interpolation resample to the eval rate (the AudioContext
/// resamples the 8 kHz worklet stream similarly).
function resample(samples, fromRate, toRate) {
	if(fromRate === toRate) return samples;
	const count = Math.floor(samples.length * toRate / fromRate);
	const outArr = new Float32Array(count);
	const step = fromRate / toRate;
	for(let i = 0; i < count; i++) {
		const pos = i * step;
		const i0 = Math.floor(pos);
		const frac = pos - i0;
		const a = samples[i0] || 0;
		const b = samples[i0 + 1] || a;
		outArr[i] = a + (b - a) * frac;
	}
	return outArr;
}

/// AnalyserNode stand-in: serves precomputed spectrum frames at a fixed
/// hop, byte-identical normalization to Chrome (verified against a live
/// AnalyserNode: full-scale sine → −14.04 dB peak).
function makeAnalyser(frames) {
	let frameIdx = -1;
	const cur = new Float32Array(FFT_SIZE / 2);
	return {
		frequencyBinCount: FFT_SIZE / 2,
		minDecibels: -100,
		setFrame(i) {
			frameIdx = i;
		},
		getFloatFrequencyData(buf) {
			const f = frames[Math.min(frameIdx, frames.length - 1)];
			if(!f) {
				buf.fill(-Infinity);
				return;
			}
			cur.set(f);
			buf.set(cur);
		}
	};
}

/// Compute all spectrum frames for the resampled track.
function computeFrames(samples) {
	const hop = Math.round(rate / FPS);
	const nFrames = Math.max(0, Math.floor((samples.length - FFT_SIZE) / hop));
	const frames = new Array(nFrames);
	const win = blackmanWindow(FFT_SIZE);
	const re = new Float32Array(FFT_SIZE);
	const im = new Float32Array(FFT_SIZE);
	const frame = new Float32Array(FFT_SIZE);
	for(let f = 0; f < nFrames; f++) {
		const start = f * hop;
		// analyser sees the most recent fftSize samples at call time
		for(let i = 0; i < FFT_SIZE; i++) frame[i] = samples[start + i] || 0;
		frames[f] = Float32Array.from(
			spectrumDb(frame, win, re, im, new Float32Array(FFT_SIZE / 2)));
	}
	return frames;
}

/// Multiple-aware metrics of firings (s) vs a grid (periodSec, phaseSec).
/// windowStart: only count firings/expected beats at/after this time —
/// used for the post-lock R (the cat's steady-state behavior).
function scoreAgainstGrid(firings, periodSec, phaseSec, durationSec, windowStart = 0) {
	const n = Math.max(1, Math.ceil(durationSec / periodSec));
	const expected = [];
	for(let k = 0; k < n; k++) {
		const t = phaseSec + k * periodSec;
		if(t >= windowStart - TOL_S) expected.push(t);
	}

	let hits = 0;
	const phases = [];
	for(const t of firings) {
		if(t < windowStart) continue;
		const pos = ((t - phaseSec) % periodSec + periodSec) % periodSec;
		phases.push(pos / periodSec);
		const dist = Math.min(
			...expected.map(b => Math.abs(t - b)),
			Math.abs(t - (phaseSec - periodSec)));    // beat before window start
		if(dist <= TOL_S) hits++;
	}

	// circular statistics on firing phase
	let sumRe = 0; let sumIm = 0;
	for(const p of phases) {
		sumRe += Math.cos(2 * Math.PI * p);
		sumIm += Math.sin(2 * Math.PI * p);
	}
	const R = phases.length ? Math.hypot(sumRe, sumIm) / phases.length : 0;
	let circMean = Math.atan2(sumIm, sumRe) / (2 * Math.PI);
	if(circMean < 0) circMean += 1;
	// convert to a signed offset in ms relative to the grid beat
	let offsetMs = circMean <= 0.5 ? circMean * periodSec : (circMean - 1) * periodSec;
	offsetMs *= 1000;

	const precision = firings.length ? hits / firings.length : 0;
	const recall = expected.length ? hits / expected.length : 0;
	const f1 = precision + recall > 0
		? 2 * precision * recall / (precision + recall) : 0;
	return { hits, precision, recall, f1, R, offsetMs, expectedCount: expected.length };
}

/// Firing regularity: fraction of consecutive intervals within
/// [0.8, 1.25] × the median interval — the "drunk bob" detector.
function regularity(firings) {
	const ivs = [];
	for(let i = 1; i < firings.length; i++) ivs.push(firings[i] - firings[i - 1]);
	if(ivs.length < 4) return 0;
	const sorted = ivs.slice().sort((a, b) => a - b);
	const median = sorted[sorted.length >> 1];
	if(median <= 0) return 0;
	let ok = 0;
	for(const iv of ivs) if(iv >= median * 0.8 && iv <= median * 1.25) ok++;
	return ok / ivs.length;
}

/// Time to lock: first t where the resultant length of firings in the
/// trailing LOCK_HOLD_S window exceeds LOCK_R (checked every 0.5 s).
function timeToLock(firings, periodSec, phaseSec, durationSec) {
	if(firings.length < 4) return null;
	for(let t = LOCK_HOLD_S; t <= durationSec; t += 0.5) {
		const window = firings.filter(f => f > t - LOCK_HOLD_S && f <= t);
		if(window.length < 4) continue;
		const s = scoreAgainstGrid(window, periodSec, phaseSec, t);
		if(s.R > LOCK_R) return t;
	}
	return null;
}

const doc = JSON.parse(readFileSync('analysis-results.json', 'utf8'));
const tracks = loadAllTracks();
const byHash = new Map(tracks.map(t => [t.hash, t]));
const run = Object.values(doc.tracks).filter(e =>
	e.beatGrid && e.track && byHash.has(e.track.hash))
	.slice(0, limit > 0 ? limit : Infinity);

const DETS = ['hybrid', 'spectral', 'pulse'];
const results = { meta: { rate, seconds, at: new Date().toISOString() }, tracks: {} };
const agg = {};
for(const d of DETS) {
	agg[d] = { n: 0, f1: [], R: [], Rpost: [], reg: [], ttl: [], danceable: 0, stalled: 0, tempoOk: 0 };
}

const start = Date.now();
let done = 0;
for(const entry of run) {
	const track = byHash.get(entry.track.hash);
	const trackRate = track.sampleRate || 8000;
	const snap = snapshotGlobals();
	let samples = null;
	try {
		samples = renderTrack(track.code, track.mode, trackRate);
	} finally {
		cleanupGlobals(snap);
	}
	if(!samples) continue;

	// Trim silence tails (CUTOFF tracks) so recall isn't punished for
	// audio that was never rendered.
	let last = samples.length - 1;
	while(last > 0 && samples[last] === 0) last--;
	samples = samples.slice(0, last + 1);
	const durationSec = samples.length / trackRate;
	if(durationSec < 3) continue;

	const up = resample(samples, trackRate, rate);
	const frames = computeFrames(up);
	const analyser = makeAnalyser(frames);

	// grid in eval-rate seconds
	const k = rate / trackRate;
	const gridPeriodSec = entry.beatGrid.periodSamples * k / rate;
	const gridPhaseSec = entry.beatGrid.phaseSamples * k / rate;

	const per = {};
	for(const name of DETS) {
		const det = name === 'hybrid'
			? new HybridDetector(rate)
			: name === 'spectral' ? new BeatDetector(rate)
			: new PulseDetector(rate);
		if(name === 'pulse' && track.symbolicPeriod) {
			// bytebeat loop hint: symbolic loop period, converted to eval rate
			det.configure({ loopLengthSamples: Math.round(track.symbolicPeriod * rate / trackRate) });
		}
		const firings = [];
		let bpm = 0;
		const nFrames = frames.length;
		for(let f = 0; f < nFrames; f++) {
			const t = f / FPS;
			analyser.setFrame(f);
			det.update(analyser, 1 / FPS, t);
			if(det.isBeat) firings.push(t);
			bpm = det.estimatedBPM;
		}
		const s = scoreAgainstGrid(firings, gridPeriodSec, gridPhaseSec, durationSec);
		// Octave-aware train selection: the stored grid can lock to the
		// loop period (8192-sample loops → 58.6 BPM) when the true beat is
		// twice as fast, or double-time when the true beat is slower.
		// Score against whichever train — grid, grid/2, or grid×2 — the
		// firings are most phase-coherent with.
		const sHalf = scoreAgainstGrid(firings, gridPeriodSec / 2, gridPhaseSec, durationSec);
		const sDouble = scoreAgainstGrid(firings, gridPeriodSec * 2, gridPhaseSec, durationSec);
		const cands = [
			{ R: s.R, periodSec: gridPeriodSec, phaseSec: gridPhaseSec, score: s },
			{ R: sHalf.R, periodSec: gridPeriodSec / 2, phaseSec: gridPhaseSec, score: sHalf },
			{ R: sDouble.R, periodSec: gridPeriodSec * 2, phaseSec: gridPhaseSec, score: sDouble }
		];
		const train = cands.reduce((a, b) => b.R > a.R ? b : a);
		// Post-lock R: steady-state behavior over the last 15 s. The full-
		// window R conflates the find-the-beat period with lock quality.
		const sPost = scoreAgainstGrid(firings, train.periodSec, train.phaseSec, durationSec, 15);
		const reg = regularity(firings);
		const ttl = timeToLock(firings, train.periodSec, train.phaseSec, durationSec);
		// tempo correct if log2 ratio is within 0.15 of an integer
		let tempoErr = null;
		if(bpm > 0 && train.periodSec > 0) {
			const ratio = Math.log2(bpm * train.periodSec / 60);
			tempoErr = Math.abs(ratio - Math.round(ratio));
		}
		const buckets = [];
		for(let t = 0; t < durationSec; t += 5) {
			buckets.push(firings.filter(f => f >= t && f < t + 5).length);
		}
		const stalled = durationSec > 10 && buckets.slice(1).some(b => b === 0);
		const danceable = ttl != null && ttl <= 10
			&& sPost.R > LOCK_R && tempoErr != null && tempoErr < 0.15 && !stalled;

		per[name] = {
			firings: firings.length,
			precision: +train.score.precision.toFixed(3),
			recall: +train.score.recall.toFixed(3),
			f1: +train.score.f1.toFixed(3),
			R: +train.R.toFixed(3),
			Rpost: +sPost.R.toFixed(3),
			offsetMs: Math.round(train.score.offsetMs),
			reg: +reg.toFixed(3),
			ttl: ttl == null ? null : +ttl.toFixed(1),
			bpm: +bpm.toFixed(1),
			tempoErr: tempoErr == null ? null : +tempoErr.toFixed(3),
			stalled,
			danceable
		};

		const a = agg[name];
		a.n++;
		a.f1.push(train.score.f1);
		a.R.push(train.R);
		a.Rpost.push(sPost.R);
		a.reg.push(reg);
		if(ttl != null) a.ttl.push(ttl);
		if(danceable) a.danceable++;
		if(stalled) a.stalled++;
		if(tempoErr != null && tempoErr < 0.15) a.tempoOk++;
	}
	results.tracks[track.hash] = { name: track.name, per };
	done++;
	if(done % 50 === 0) {
		const elapsed = (Date.now() - start) / 1000;
		stdout.write(`\r${ done }/${ run.length } elapsed ${ elapsed.toFixed(0) }s   `);
	}
}
stdout.write('\n');

// Aggregate summary
const med = arr => arr.length
	? arr.slice().sort((a, b) => a - b)[arr.length >> 1] : 0;
console.log(`\n=== ${ done } tracks, ${ seconds }s @ ${ rate } Hz ===`);
for(const name of DETS) {
	const a = agg[name];
	console.log(`${ name }: n ${ a.n } `
		+ `| F1 med ${ med(a.f1).toFixed(2) } `
		+ `| R med ${ med(a.R).toFixed(2) } `
		+ `| Rpost med ${ med(a.Rpost).toFixed(2) } `
		+ `| reg med ${ med(a.reg).toFixed(2) } `
		+ `| lock≤10s ${ (100 * a.ttl.filter(t => t <= 10).length / a.n).toFixed(0) }% `
		+ `| DANCEABLE ${ (100 * a.danceable / a.n).toFixed(0) }% `
		+ `| stalled ${ (100 * a.stalled / a.n).toFixed(0) }% `
		+ `| tempo-multiple-ok ${ (100 * a.tempoOk / a.n).toFixed(0) }%`);
}

// Worst offenders by R (locked-ness) for each detector
for(const name of DETS) {
	const worst = Object.entries(results.tracks)
		.map(([hash, r]) => [hash, r.name, r.per[name].R, r.per[name].f1])
		.filter(([, , R]) => R != null)
		.sort((a, b) => a[2] - b[2])
		.slice(0, 10);
	console.log(`\nworst R (${ name }):`);
	for(const [hash, nm, R, f1] of worst) {
		console.log(`  R ${ R.toFixed(2) } f1 ${ f1.toFixed(2) }  ${ nm } (${ hash.slice(0, 8) })`);
	}
}

writeFileSync(out, JSON.stringify(results));
stdout.write(`wrote ${ out }\n`);
