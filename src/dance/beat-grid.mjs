// Beat-grid — pure, DOM-free rhythm extraction for bytebeat audio.
//
// Bytebeat is deterministic: its rhythmic structure is knowable exactly.
// This module renders a track (or takes rendered samples), builds an onset
// envelope, and recovers the beat period + phase by autocorrelation — the
// ground truth the vibing cat phase-locks to and the cat-lab scores
// detectors against.
//
// Sample convention: input samples are floats in [-1, 1]; -1 is the old
// render() NaN marker and counts as silence (engine v2 semantics).

import { compileFormula } from '../analysis/eval.mjs';

const ENV_RATE = 250;    // envelope bins per second
const BPM_MIN = 40;
const BPM_MAX = 220;
const DETREND_WINDOW_S = 0.5;    // moving-average detrend window
const CONFIDENCE_FLOOR = 0.15;    // below this: no rhythm found

/// ÷2 candidate must be this close to keep halving (shared with v2's
/// envelope-basis period search).
export const HALVE_RATIO = 0.9;const MAX_RENDER_SAMPLES = 3e6;

/// Rectified-difference onset envelope, decimated to ~envRate Hz and
/// detrended by moving-average subtraction. detrendWindowS should stay
/// well under half the beat spacing (0.27 s at 220 BPM) — a longer window
/// lets a loud neighboring beat raise the baseline and erase a weaker
/// beat's onset entirely.
export function computeOnsetEnvelope(samples, sampleRate, { envRate = ENV_RATE, detrendWindowS = DETREND_WINDOW_S } = {}) {
	const binSize = sampleRate / envRate;
	const binCount = Math.max(0, Math.floor(samples.length / binSize));
	// Rectified first differences computed globally, then binned — a per-bin
	// diff loop would drop the diff at each bin boundary (with a period
	// that's an exact bin multiple, that's every onset).
	const raw = new Float32Array(binCount);
	for(let i = 1; i < samples.length; i++) {
		const b = Math.floor(i / binSize);
		if(b >= binCount) break;
		raw[b] += Math.abs(samples[i] - samples[i - 1]);
	}
	// Detrend: subtract a moving average (prefix sums).
	const w = Math.max(1, Math.round(detrendWindowS * envRate));
	const prefix = new Float64Array(binCount + 1);
	for(let b = 0; b < binCount; b++) prefix[b + 1] = prefix[b] + raw[b];
	const envelope = new Float32Array(binCount);
	for(let b = 0; b < binCount; b++) {
		const lo = Math.max(0, b - w); const hi = Math.min(binCount, b + w + 1);
		envelope[b] = raw[b] - (prefix[hi] - prefix[lo]) / (hi - lo);
	}
	return { envelope, envRate };
}

/// Recover { bpm, periodSamples, phaseSamples, confidence } from rendered
/// samples, or null when no rhythm is found (silence, NaN, aperiodic).
export function computeBeatGridFromSamples(samples, sampleRate, opts = {}) {
	const { envelope, envRate } = computeOnsetEnvelope(samples, sampleRate, opts);
	const n = envelope.length;
	const lagMin = Math.max(2, Math.round(envRate * 60 / BPM_MAX));
	const lagMax = Math.min(n >> 1, Math.round(envRate * 60 / BPM_MIN));
	if(n < lagMax * 2) return null;

	// Near-zero envelope: silence.
	let energy = 0;
	for(let i = 0; i < n; i++) energy += envelope[i] * envelope[i];
	if(energy <= 0) return null;

	// Normalized autocorrelation over the tempo lag range.
	const corr = new Float32Array(lagMax + 1);
	for(let lag = lagMin; lag <= lagMax; lag++) {
		let r = 0; let e0 = 0; let e1 = 0;
		for(let i = 0; i + lag < n; i++) {
			r += envelope[i] * envelope[i + lag];
			e0 += envelope[i] * envelope[i];
			e1 += envelope[i + lag] * envelope[i + lag];
		}
		corr[lag] = r / Math.sqrt(e0 * e1 || 1);
	}

	// Peak lag (first max wins — favors the shorter period on ties).
	let peak = lagMin;
	for(let lag = lagMin + 1; lag <= lagMax; lag++) {
		if(corr[lag] > corr[peak]) peak = lag;
	}
	if(corr[peak] <= 0) return null;

	// ÷2 halving: a near-equal half-lag means the true period is shorter
	// (autocorr is equally high at every multiple of the true period).
	while(peak / 2 >= lagMin && corr[Math.round(peak / 2)] >= HALVE_RATIO * corr[peak]) {
		peak = Math.round(peak / 2);
	}

	// Coherence: for real periodicity the autocorr stays high at 2× the
	// period; for noise it collapses. No multiple in range → no penalty.
	let confidence = corr[peak];
	if(peak * 2 <= lagMax) {
		const twice = corr[peak * 2];
		confidence *= twice >= 0.6 * corr[peak] ? 1 : Math.max(0, twice / corr[peak]);
	}
	if(confidence < CONFIDENCE_FLOOR) return null;

	// Phase: energy-max bin of the envelope folded modulo the period.
	const period = Math.round(peak);
	const fold = new Float64Array(period);
	for(let i = 0; i < n; i++) fold[i % period] += envelope[i];
	let phaseBin = 0;
	for(let b = 1; b < period; b++) {
		if(fold[b] > fold[phaseBin]) phaseBin = b;
	}

	const binSize = sampleRate / envRate;
	return {
		bpm: 60 / (peak / envRate),
		periodSamples: peak * binSize,
		phaseSamples: phaseBin * binSize,
		confidence
	};
}

/// Render `code` (up to `seconds`, capped) and compute its beat grid.
/// Compile errors propagate; thrown samples render as -1 (silence).
export function computeBeatGrid(code, { sampleRate = 8000, mode = 'Bytebeat', seconds = 30 } = {}) {
	const fn = compileFormula(code, mode, sampleRate);
	const count = Math.min(Math.floor(seconds * sampleRate), MAX_RENDER_SAMPLES);
	const samples = new Float32Array(count);
	for(let base = 0; base < count; base += 4096) {
		const end = Math.min(count, base + 4096);
		try {
			for(let t = base; t < end; t++) samples[t] = fn(t);
		} catch(_) {
			for(let t = base; t < end; t++) {
				let v;
				try {
					v = fn(t);
				} catch(_) {
					v = -1;
				}
				samples[t] = v;
			}
		}
	}
	// -1 is the NaN marker → silence; bytes → [-1, 1].
	for(let t = 0; t < count; t++) {
		samples[t] = samples[t] < 0 ? 0 : samples[t] / 127.5 - 1;
	}
	return computeBeatGridFromSamples(samples, sampleRate);
}
