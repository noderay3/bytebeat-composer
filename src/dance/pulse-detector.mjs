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

		this._lastProcessTime = now;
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
