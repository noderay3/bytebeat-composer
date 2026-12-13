// PulseDetector — merged general-purpose beat detector for the vibing cat.
//
// Clean rewrite taking the best of the two Swift-port detectors:
// - SuperFlux max-filtered onset front-end (from HybridDetector)
// - Per-band adaptive thresholds (from BeatDetector's cleaner separation)
// - Autocorrelation tempo histogram as the single tempo authority (from
//   BeatDetector — runs whether or not beats fire, survives stalls)
// - A phase oscillator that fires isBeat on flywheel crossings corrected
//   by onsets (new — replaces both detectors' ad-hoc predictive-fire paths)
//
// Interface-compatible with HybridDetector/BeatDetector (drop-in for the
// engines and the lab), plus beatPhase (0..1) and timeToNextBeat (s).
//
// Band edges are derived in Hz from sampleRate/fftSize — no hardcoded bins.
// Magnitudes get log compression log(1 + γ·mag) for level robustness on
// quantized 8-bit waveforms.

const LOG_GAMMA = 20;

// Band edges in Hz (bass 0-250, mid 250-2000, high 2000-Nyquist)
const BASS_HZ = 250;
const MID_HZ = 2000;

// Running-peak normalization for band energies
const PEAK_ATTACK = 0.4;
const PEAK_DECAY = 0.08;

// SuperFlux max-filter width (bins)
const SUPERFLUX_MAX_W = 3;

// BTrack adaptive threshold: centered moving mean over the flux history
const FLUX_HISTORY = 32;
const FLUX_WINDOW_HALF = 7;
const FLUX_THRESHOLD_OFFSET = 0.005;

// High-band click auto-disable: below this running peak of high-band flux
// the band carries no program content (8 kHz renders) — skip confirmation.
const HIGH_FLUX_PEAK_MIN = 1e-4;

// Style inference window
const STYLE_WINDOW_SEC = 4;

export class PulseDetector {

	constructor(sampleRate, fftSize = 1024) {
		this.sampleRate = sampleRate;
		this.fftSize = fftSize;
		this.halfN = fftSize >> 1;

		// User-tweakable parameters (defaults = calibrated constants)
		this.sensitivity = 1.0;
		this.minFlux = 0.005;
		this.cooldown = 0.15;
		this.minBPM = 40;
		this.maxBPM = 220;
		this.subdivision = 'auto';
		this.predictive = 1.0;
		this.loopLengthSamples = 0;   // optional bytebeat hint; 0 = off

		// Outputs
		this.isBeat = false;
		this.isDownbeat = false;
		this.estimatedBPM = 0;
		this.bassEnergy = 0;
		this.midEnergy = 0;
		this.trebEnergy = 0;
		this.beatInBar = 0;
		this.kickDensity = 0;
		this.snareProminence = 0;
		this.beatPredictionConfidence = 0;
		this.vibeIntensity = 0;
		this.lastBeatTime = 0;
		this.beatPhase = 0;
		this.timeToNextBeat = 0;

		// Spectrum buffers
		this._magsDb = new Float32Array(this.halfN);
		this._mag = new Float32Array(this.halfN);
		this._prevMag = new Float32Array(this.halfN);
		this._maxFilteredPrev = new Float32Array(this.halfN);
		this._flux = new Float32Array(this.halfN);

		// Running peaks for band-energy normalization
		this._bandPeak = { bass: 1e-6, mid: 1e-6, high: 1e-6 };

		// Per-band flux histories for the adaptive thresholds
		this._bassFluxHistory = new Float32Array(FLUX_HISTORY);
		this._midFluxHistory = new Float32Array(FLUX_HISTORY);
		this._highFluxHistory = new Float32Array(FLUX_HISTORY);
		this._bassFluxIdx = 0;
		this._midFluxIdx = 0;
		this._highFluxIdx = 0;
		this._highFluxPeak = 0;

		// Onset state
		this._lastOnsetTime = -1e9;
		this._lastBassOnsetTime = -1e9;
		this.beatInterval = 0;   // seconds; tempo engine owns this from Task 3

		// Style tallies (4 s window)
		this._styleWindowStart = 0;
		this._beatsInWindow = 0;
		this._bassLedBeats = 0;
		this._midOnsetsInWindow = 0;
		this._midWithHighInWindow = 0;

		// Band bin edges, derived from the actual rate/fftSize
		this._computeBandBins();

		this._lastProcessTime = 0;
	}

	_computeBandBins() {
		const binHz = this.sampleRate / this.fftSize;
		this._bassEnd = Math.max(1, Math.min(this.halfN, Math.ceil(BASS_HZ / binHz)));
		this._midEnd = Math.max(this._bassEnd + 1,
			Math.min(this.halfN, Math.ceil(MID_HZ / binHz)));
	}

	configure(opts = {}) {
		if('sensitivity' in opts) this.sensitivity = opts.sensitivity;
		if('minFlux' in opts) this.minFlux = opts.minFlux;
		if('cooldown' in opts) this.cooldown = opts.cooldown;
		if('minBPM' in opts) this.minBPM = opts.minBPM;
		if('maxBPM' in opts) this.maxBPM = opts.maxBPM;
		if('subdivision' in opts) this.subdivision = opts.subdivision;
		if('predictive' in opts) this.predictive = opts.predictive;
		if('loopLengthSamples' in opts) this.loopLengthSamples = opts.loopLengthSamples;
	}

	reset() {
		this._mag.fill(0);
		this._prevMag.fill(0);
		this._maxFilteredPrev.fill(0);
		this._flux.fill(0);
		this._bandPeak = { bass: 1e-6, mid: 1e-6, high: 1e-6 };
		this._bassFluxHistory.fill(0);
		this._midFluxHistory.fill(0);
		this._highFluxHistory.fill(0);
		this._bassFluxIdx = 0;
		this._midFluxIdx = 0;
		this._highFluxIdx = 0;
		this._highFluxPeak = 0;
		this._lastOnsetTime = -1e9;
		this._lastBassOnsetTime = -1e9;
		this.beatInterval = 0;
		this._styleWindowStart = 0;
		this._beatsInWindow = 0;
		this._bassLedBeats = 0;
		this._midOnsetsInWindow = 0;
		this._midWithHighInWindow = 0;
		this.isBeat = false;
		this.isDownbeat = false;
		this.estimatedBPM = 0;
		this.bassEnergy = 0;
		this.midEnergy = 0;
		this.trebEnergy = 0;
		this.beatInBar = 0;
		this.kickDensity = 0;
		this.snareProminence = 0;
		this.beatPredictionConfidence = 0;
		this.vibeIntensity = 0;
		this.lastBeatTime = 0;
		this.beatPhase = 0;
		this.timeToNextBeat = 0;
		this._lastProcessTime = 0;
	}

	// Main entry point. now = performance.now()/1000.
	update(analyser, dt, now) {
		// Caller used a different fftSize — resize lazily, floor cleanly at
		// whatever bins are available (no stale-magnitude diffs, no throw).
		if(analyser.frequencyBinCount !== this.halfN) {
			this.halfN = analyser.frequencyBinCount;
			this._magsDb = new Float32Array(this.halfN);
			this._mag = new Float32Array(this.halfN);
			this._prevMag = new Float32Array(this.halfN);
			this._maxFilteredPrev = new Float32Array(this.halfN);
			this._flux = new Float32Array(this.halfN);
			this._computeBandBins();
		}

		this._loadMagnitudes(analyser);
		this._updateBandEnergies();

		this.isBeat = false;
		this.isDownbeat = false;

		this._updateOnsets(now);

		const beatBoost = this.isBeat ? 0.4 : 0;
		this.vibeIntensity = Math.min(1.0,
			this.bassEnergy * 0.5 + this.midEnergy * 0.2 + this.trebEnergy * 0.1 + beatBoost);

		this._lastProcessTime = now;
	}

	// SuperFlux ODF → per-band adaptive thresholds → onset candidates.
	_updateOnsets(now) {
		const { halfN } = this;
		const mag = this._mag;
		const prevMag = this._prevMag;
		const maxFilteredPrev = this._maxFilteredPrev;
		const flux = this._flux;

		// SuperFlux: maximum filter on previous magnitudes (±3 bins).
		// Suppresses vibrato/bin-wobble so they don't trigger spurious flux.
		const w = SUPERFLUX_MAX_W;
		for(let i = 0; i < halfN; i++) {
			const lo = Math.max(0, i - w);
			const hi = Math.min(halfN - 1, i + w);
			let m = 0;
			for(let j = lo; j <= hi; j++) {
				const v = prevMag[j];
				if(v > m) m = v;
			}
			maxFilteredPrev[i] = m;
		}

		// Half-wave rectified spectral flux, summed per band
		let bassFlux = 0; let midFlux = 0; let highFlux = 0;
		for(let i = 0; i < halfN; i++) {
			const d = mag[i] - maxFilteredPrev[i];
			const f = d > 0 ? d : 0;
			flux[i] = f;
			if(i < this._bassEnd) bassFlux += f;
			else if(i < this._midEnd) midFlux += f;
			else highFlux += f;
		}
		this._bassFlux = bassFlux;
		this._midFlux = midFlux;
		this._highFlux = highFlux;

		// Save magnitudes for next frame's max filter
		prevMag.set(mag);

		// High-band click auto-disable: a persistently negligible high-band
		// flux peak means no program content up there (8 kHz renders).
		this._highFluxPeak = Math.max(highFlux, this._highFluxPeak * 0.999);
		const clickEnabled = this._highFluxPeak > HIGH_FLUX_PEAK_MIN;

		// BTrack-style adaptive thresholds (centered moving mean), per band
		const offset = FLUX_THRESHOLD_OFFSET * this.sensitivity;
		const bassThreshold = this._pushAndThreshold(
			this._bassFluxHistory, this._bassFluxIdx++, bassFlux) + offset;
		const midThreshold = this._pushAndThreshold(
			this._midFluxHistory, this._midFluxIdx++, midFlux) + offset;
		const highThreshold = this._pushAndThreshold(
			this._highFluxHistory, this._highFluxIdx++, highFlux) + offset;

		const bassOnset = bassFlux > bassThreshold && bassFlux > this.minFlux
			// dual-band confirmation: a real kick carries a high-band click —
			// unless the high band is dead (8 kHz), then accept on flux alone
			&& (!clickEnabled || highFlux > highThreshold || bassFlux > bassThreshold * 3);
		const midOnset = midFlux > midThreshold && midFlux > this.minFlux;

		// Mid gate scales with the beat interval — hi-hat/snare-driven
		// tracks without a strong kick can still contribute.
		const midGate = Math.max(0.6 * this.beatInterval, 0.15) * 4;
		const midAllowed = (now - this._lastBassOnsetTime) > midGate;

		const candidate = bassOnset || (midOnset && midAllowed);
		const adaptiveCooldown = Math.max(this.cooldown, 0.6 * this.beatInterval);
		const onCooldown = (now - this._lastOnsetTime) < adaptiveCooldown;

		if(candidate && !onCooldown) {
			this.isBeat = true;
			this.lastBeatTime = now;
			this._lastOnsetTime = now;
			if(bassOnset) this._lastBassOnsetTime = now;
			this._tallyStyle(now, bassOnset, midOnset, highFlux > highThreshold);
		}
	}

	_tallyStyle(now, bassOnset, midOnset, highClick) {
		if(now - this._styleWindowStart > STYLE_WINDOW_SEC) {
			this._beatsInWindow = 0;
			this._bassLedBeats = 0;
			this._midOnsetsInWindow = 0;
			this._midWithHighInWindow = 0;
			this._styleWindowStart = now;
		}
		this._beatsInWindow++;
		if(bassOnset) this._bassLedBeats++;
		if(midOnset) {
			this._midOnsetsInWindow++;
			if(highClick) this._midWithHighInWindow++;
		}
		// One definition each: kickDensity = fraction of beats that are
		// bass-led; snareProminence = fraction of mid onsets with a
		// high-band co-occurrence. Quiet windows report 0, not stale values.
		this.kickDensity = this._beatsInWindow > 0
			? this._bassLedBeats / this._beatsInWindow : 0;
		this.snareProminence = this._midOnsetsInWindow >= 4
			? this._midWithHighInWindow / this._midOnsetsInWindow : 0;
	}

	_pushAndThreshold(history, logicalIndex, value) {
		const n = history.length;
		const histIdx = logicalIndex % n;
		history[histIdx] = value;
		const filledCount = Math.min(logicalIndex + 1, n);
		let sum = 0; let count = 0;
		for(let offset = -FLUX_WINDOW_HALF; offset <= FLUX_WINDOW_HALF; offset++) {
			const idx = histIdx + offset;
			const wrapped = ((idx % filledCount) + filledCount) % filledCount;
			sum += history[wrapped];
			count++;
		}
		return sum / count;
	}

	// dB → linear, floored at minDecibels, log-compressed. Non-finite bins
	// (a hostile analyser) become 0 rather than poisoning the state.
	_loadMagnitudes(analyser) {
		const { halfN } = this;
		const minDb = analyser.minDecibels ?? -100;
		analyser.getFloatFrequencyData(this._magsDb);
		const mag = this._mag;
		for(let i = 0; i < halfN; i++) {
			const db = this._magsDb[i];
			let lin = 0;
			if(Number.isFinite(db) && db > minDb) lin = Math.pow(10, db / 20);
			mag[i] = Math.log(1 + LOG_GAMMA * lin);
		}
	}

	_updateBandEnergies() {
		const mag = this._mag;
		let bassSum = 0;
		for(let i = 0; i < this._bassEnd; i++) bassSum += mag[i];
		let midSum = 0;
		for(let i = this._bassEnd; i < this._midEnd; i++) midSum += mag[i];
		let highSum = 0;
		for(let i = this._midEnd; i < this.halfN; i++) highSum += mag[i];

		this.bassEnergy = this._normalize('bass', bassSum);
		this.midEnergy = this._normalize('mid', midSum);
		this.trebEnergy = this._normalize('high', highSum);
	}

	_normalize(band, sum) {
		const peak = this._bandPeak;
		peak[band] += (sum - peak[band]) * (sum > peak[band] ? PEAK_ATTACK : PEAK_DECAY);
		return sum / peak[band];
	}

}
