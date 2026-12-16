// Beat-grid v2 — sample-exact loop + onset-support beats-per-loop.
//
// v1 (beat-grid.mjs) recovers the tempo by onset-envelope autocorrelation,
// which cannot split a loop into beats when the beats differ (kick vs
// snare score low similarity, so the loop itself wins and the dance runs
// at half tempo). v2 instead:
//   1. finds the track's LOOP by full-waveform autocorrelation (FFT) —
//      bytebeat loops are sample-exact, so the peak is sharp;
//   2. folds the onset envelope modulo the loop (exact phase, no drift);
//   3. picks the largest beats-per-loop whose every beat phase shows
//      onset support — differing beats still align in phase.
//
// Support is normalized by the loop-mean onset strength, so beats weaker
// than ~7× below the loudest beat don't register (a mean is dominated by
// the loudest hit). Real drum onsets are usually within that; the full
// support profile is stored per track so the threshold can be re-tuned
// offline without re-rendering.
//
// All sample counts are at the track's own rate (loops are exact integers
// there; they need not be after any resample).
//
// Sample convention: input samples are floats in [-1, 1]; -1 is the old
// render() NaN marker and counts as silence (engine v2 semantics).

import { computeOnsetEnvelope, HALVE_RATIO } from './beat-grid.mjs';

const ENV_RATE = 250;            // envelope bins per second
const BPM_MIN = 40;
const BPM_MAX = 220;
const LOOP_MIN_S = 0.3;          // loop-length search range
const LOOP_MAX_S = 6.0;
const LOOP_CORR_FLOOR = 0.5;     // weaker loop evidence → fold on the
                                 // envelope-autocorr period instead
const ENV_CORR_FLOOR = 0.15;     // envelope-basis confidence floor (v1's)
const FUND_RATIO = 0.95;         // corr(L/k) this close → L/k is the
                                 // fundamental (argmax often lands on a
                                 // 2× or 3× multiple by edge effects)
const SHARPNESS_MIN = 0.15;      // corr must drop this far (relative) just
                                 // off-peak; drones/tones correlate with
                                 // themselves at every lag and get no grid
const SUPPORT_MIN = 0.9;         // every beat phase needs this much support
const SUPPORT_WINDOW = 0.06;     // ± fraction of beat spacing
const TIE = 0.95;                // fallback: finest grid whose support is
                                 // this close to the best (smeared folds
                                 // never capture; near-tied supports mean
                                 // the offbeats are real — prefer finer)
const SIG_FRACTION = 0.6;        // fold peaks above this of the max must
                                 // be captured by the beat grid
const PEAK_SEP_BINS = 32;        // min peak separation, in fractions of B
const DETREND_WINDOW_S = 0.1;    // < half the min beat spacing (see beat-grid.mjs)
const BEAT_NS = [1, 2, 3, 4, 6, 8, 12, 16];

/// In-place iterative radix-2 complex FFT.
function fft(re, im) {
	const n = re.length;
	for(let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1;
		for(; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if(i < j) {
			const tr = re[i]; re[i] = re[j]; re[j] = tr;
			const ti = im[i]; im[i] = im[j]; im[j] = ti;
		}
	}
	for(let len = 2; len <= n; len <<= 1) {
		const ang = -2 * Math.PI / len;
		const wr = Math.cos(ang), wi = Math.sin(ang);
		const half = len >> 1;
		for(let i = 0; i < n; i += len) {
			let cr = 1, ci = 0;
			for(let k = 0; k < half; k++) {
				const ur = re[i + k], ui = im[i + k];
				const vr = re[i + k + half] * cr - im[i + k + half] * ci;
				const vi = re[i + k + half] * ci + im[i + k + half] * cr;
				re[i + k] = ur + vr; im[i + k] = ui + vi;
				re[i + k + half] = ur - vr; im[i + k + half] = ui - vi;
				const ncr = cr * wr - ci * wi;
				ci = cr * wi + ci * wr; cr = ncr;
			}
		}
	}
}

/// Normalized autocorrelation over [lagMin, lagMax] via FFT.
/// Returns Float64Array indexed by lag (values in [-1, 1]).
/// Exported for diagnostics.
export function normalizedAutocorr(samples, lagMin, lagMax) {
	const n = samples.length;
	const size = 1 << Math.ceil(Math.log2(n + lagMax + 1));
	const re = new Float64Array(size);
	const im = new Float64Array(size);
	for(let i = 0; i < n; i++) re[i] = samples[i];
	fft(re, im);
	for(let i = 0; i < size; i++) {
		re[i] = re[i] * re[i] + im[i] * im[i];
		im[i] = 0;
	}
	// Power spectrum is real and even → forward FFT recovers n × autocorr.
	fft(re, im);
	// Normalization: energy in the two overlap windows (prefix sums).
	const prefix = new Float64Array(n + 1);
	for(let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + samples[i] * samples[i];
	const out = new Float64Array(lagMax + 1);
	for(let lag = lagMin; lag <= lagMax; lag++) {
		const e0 = prefix[n - lag];
		const e1 = prefix[n] - prefix[lag];
		out[lag] = re[lag] / size / Math.sqrt(e0 * e1 || 1);
	}
	return out;
}

/// Sample-exact loop period by waveform autocorrelation. Returns
/// { samples, corr } or null. Takes the argmax — any exact period works,
/// even a multiple of the shortest one, because the fold stage recovers
/// beats-per-loop from the onset profile (a 2× loop just means n=2).
export function findLoopPeriod(samples, sampleRate) {
	const n = samples.length;
	const lagMin = Math.max(2, Math.round(LOOP_MIN_S * sampleRate));
	const lagMax = Math.min((n >> 1) - 1, Math.round(LOOP_MAX_S * sampleRate));
	if(n < 2 * lagMax + 2) return null;
	const corr = normalizedAutocorr(samples, lagMin, lagMax);
	let peak = lagMin;
	for(let lag = lagMin + 1; lag <= lagMax; lag++) {
		if(corr[lag] > corr[peak]) peak = lag;
	}
	if(corr[peak] <= 0) return null;
	// Fundamental: shrink by 2 or 3 while the shorter lag correlates
	// nearly as well (a multiple of the loop is an equally exact period,
	// but the fold stage needs the loop itself as the n=1 basis).
	let shrunk = true;
	while(shrunk) {
		shrunk = false;
		for(const k of [2, 3]) {
			const cand = Math.round(peak / k);
			if(cand < lagMin) continue;
			if(corr[cand] >= FUND_RATIO * corr[peak]) {
				peak = cand;
				shrunk = true;
				break;
			}
		}
	}
	// Sharpness: a real loop has a peak — corr drops just off-period. A
	// flat profile (drones, sustained tones) correlates with itself at
	// every lag and must not become a grid.
	const dipLo = Math.round(peak * 1.02);
	const dipHi = Math.min(lagMax, Math.round(peak * 1.25));
	if(dipLo <= dipHi) {
		let dip = Infinity;
		for(let lag = dipLo; lag <= dipHi; lag++) dip = Math.min(dip, corr[lag]);
		if(corr[peak] - dip < SHARPNESS_MIN * corr[peak]) return null;
	}
	return { samples: peak, corr: corr[peak] };
}

/// Envelope-autocorr period (v1's tempo estimate) — the fold basis for
/// EVOLVING tracks whose waveform never repeats exactly. Returns
/// { bins, corr } or null. ÷2 halving as in v1.
export function findEnvelopePeriod(envelope, envRate) {
	const n = envelope.length;
	const lagMin = Math.max(2, Math.round(envRate * 60 / BPM_MAX));
	const lagMax = Math.min((n >> 1) - 1, Math.round(envRate * 60 / BPM_MIN));
	if(n < lagMax * 2) return null;
	let energy = 0;
	for(let i = 0; i < n; i++) energy += envelope[i] * envelope[i];
	if(energy <= 0) return null;
	const corr = new Float64Array(lagMax + 1);
	for(let lag = lagMin; lag <= lagMax; lag++) {
		let r = 0, e0 = 0, e1 = 0;
		for(let i = 0; i + lag < n; i++) {
			r += envelope[i] * envelope[i + lag];
			e0 += envelope[i] * envelope[i];
			e1 += envelope[i + lag] * envelope[i + lag];
		}
		corr[lag] = r / Math.sqrt(e0 * e1 || 1);
	}
	let peak = lagMin;
	for(let lag = lagMin + 1; lag <= lagMax; lag++) {
		if(corr[lag] > corr[peak]) peak = lag;
	}
	if(corr[peak] <= ENV_CORR_FLOOR) return null;
	while(peak / 2 >= lagMin && corr[Math.round(peak / 2)] >= HALVE_RATIO * corr[peak]) {
		peak = Math.round(peak / 2);
	}
	return { bins: peak, corr: corr[peak] };
}

/// Beat-level grid: { bpm, periodSamples, phaseSamples, confidence,
/// beatsPerLoop, loopSamples, loopCorr, basis, support } or null when no
/// rhythm is found (silence, aperiodic noise).
export function computeBeatGridV2(samples, sampleRate) {
	const { envelope, envRate } = computeOnsetEnvelope(samples, sampleRate, {
		envRate: ENV_RATE,
		detrendWindowS: DETREND_WINDOW_S
	});
	const n = envelope.length;
	let energy = 0;
	for(let i = 0; i < n; i++) energy += envelope[i] * envelope[i];
	if(energy <= 0) return null;

	// Fold basis: the sample-exact waveform loop when the track has one;
	// otherwise (evolving track) the envelope-autocorr period. Both are
	// expressed in track samples (the envelope period is fractional there,
	// which the exact-phase fold handles).
	const binSamples = sampleRate / envRate;
	let loop = findLoopPeriod(samples, sampleRate);
	let basis = 'wave';
	if(!loop || loop.corr < LOOP_CORR_FLOOR) {
		const envPeriod = findEnvelopePeriod(envelope, envRate);
		if(!envPeriod) return null;
		loop = { samples: envPeriod.bins * binSamples, corr: envPeriod.corr };
		basis = 'envelope';
	}
	const L = loop.samples;

	// Fold the positive onset envelope modulo the loop. Bin i covers track
	// samples [i*binSamples, (i+1)*binSamples) — exact phase, no drift.
	const B = Math.max(8, Math.round(L / binSamples));
	const fold = new Float64Array(B);
	for(let i = 0; i < n; i++) {
		const v = envelope[i];
		if(v <= 0) continue;
		const phase = (i * binSamples) % L;
		fold[Math.floor(phase / L * B)] += v;
	}
	// Perceptual compression: support must reflect whether an onset EXISTS
	// at a beat phase, not whether it matches the loudest beat's level (a
	// deep kick's rectified-difference onset is inherently far weaker than
	// a snare's). Log with eps = half the mean positive fold.
	let posSum = 0; let posCount = 0;
	for(let b = 0; b < B; b++) if(fold[b] > 0) { posSum += fold[b]; posCount++; }
	const eps = posCount > 0 ? 0.5 * posSum / posCount : 1;
	for(let b = 0; b < B; b++) fold[b] = fold[b] > 0 ? Math.log(1 + fold[b] / eps) : 0;
	// Circular 1-2-1 smoothing.
	const sm = new Float64Array(B);
	for(let b = 0; b < B; b++) {
		sm[b] = (fold[(b + B - 1) % B] + 2 * fold[b] + fold[(b + 1) % B]) / 4;
	}
	let meanFold = 0;
	for(let b = 0; b < B; b++) meanFold += sm[b];
	meanFold /= B;
	if(meanFold <= 0) return null;

	// Strongest onset phase — beat 0 of every candidate layout.
	let arg = 0;
	for(let b = 1; b < B; b++) if(sm[b] > sm[arg]) arg = b;

	// Fold peaks: local maxima, separated by ≥ B/PEAK_SEP_BINS bins.
	const sep = Math.max(1, Math.round(B / PEAK_SEP_BINS));
	const peaks = [];
	for(let b = 0; b < B; b++) {
		if(sm[b] <= 0) continue;
		if(sm[b] < sm[(b + B - 1) % B] || sm[b] < sm[(b + 1) % B]) continue;
		const prev = peaks[peaks.length - 1];
		if(prev && (b - prev.b + B) % B < sep) {
			if(sm[b] > prev.v) { prev.b = b; prev.v = sm[b]; }
			continue;
		}
		peaks.push({ b, v: sm[b] });
	}
	if(!peaks.length) return null;
	let maxPeak = 0;
	for(const p of peaks) maxPeak = Math.max(maxPeak, p.v);

	// Beats-per-loop. A candidate n is VALID when every beat phase has
	// onset support (≥ SUPPORT_MIN × loop mean — differing beats allowed)
	// AND every significant fold peak sits on a beat phase (the grid must
	// explain the strong onsets — kills n=1 when a second real beat
	// exists, and polyrhythm mis-grids like 16 over a 12-grid). Largest
	// valid n wins. When capture fails everywhere (smeared fold on a
	// weak-loop track), fall back to the finest grid whose support ties
	// the best within TIE.
	const loopBpm = 60 * sampleRate / L;
	const support = {};
	let valid = 0; let bestSup = 0;
	for(const nSeg of BEAT_NS) {
		const beatBpm = nSeg * loopBpm;
		if(beatBpm < BPM_MIN || beatBpm > BPM_MAX) continue;
		const spacing = B / nSeg;
		const tol = Math.max(1, Math.round(spacing * SUPPORT_WINDOW));
		let minSup = Infinity;
		for(let k = 0; k < nSeg; k++) {
			const ph = Math.round(arg + k * spacing);
			let sup = 0;
			for(let d = -tol; d <= tol; d++) sup += sm[((ph + d) % B + B) % B];
			minSup = Math.min(minSup, sup / (2 * tol + 1) / meanFold);
		}
		support[nSeg] = minSup;
		if(minSup > bestSup) bestSup = minSup;
		// Capture: every significant peak within tol of a beat phase.
		let captures = true;
		for(const p of peaks) {
			if(p.v < SIG_FRACTION * maxPeak) continue;
			let on = false;
			for(let k = 0; k < nSeg && !on; k++) {
				const ph = ((arg + k * spacing) % B + B) % B;
				let d = Math.abs(p.b - ph);
				if(d > B / 2) d = B - d;
				if(d <= tol) on = true;
			}
			if(!on) { captures = false; break; }
		}
		// BEAT_NS ascends, so the last valid n is the largest.
		if(captures && minSup >= SUPPORT_MIN) valid = nSeg;
	}
	let fallback = 0;
	if(!valid && bestSup >= SUPPORT_MIN) {
		for(const nSeg of BEAT_NS) {
			const beatBpm = nSeg * loopBpm;
			if(beatBpm < BPM_MIN || beatBpm > BPM_MAX) continue;
			if(support[nSeg] >= TIE * bestSup) fallback = nSeg;
		}
	}
	const chosen = valid || fallback;
	if(!chosen) return null;

	const periodSamples = L / chosen;
	return {
		bpm: 60 * sampleRate / periodSamples,
		periodSamples,
		phaseSamples: (arg / B * L) % periodSamples,
		confidence: loop.corr * Math.min(1, support[chosen] || 1),
		beatsPerLoop: chosen,
		loopSamples: L,
		loopCorr: +loop.corr.toFixed(3),
		basis,
		support
	};
}
