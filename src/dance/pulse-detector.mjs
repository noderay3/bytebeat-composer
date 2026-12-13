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
const FLUX_THRESHOLD_OFFSET = 0.003;

// High-band click auto-disable: below this running peak of high-band flux
// the band carries no program content (8 kHz renders) — skip confirmation.
const HIGH_FLUX_PEAK_MIN = 1e-4;

// Phase oscillator
const OSC_PREDICTIVE_MIN = 0.3;   // min confidence × predictive to fire unsupported
const OSC_PREDICTIVE_HORIZON = 4; // cycles of onset support predictive fire

// Onset-phase histogram: the beat phase is the dominant onset cluster.
// Subdivision onsets (fills, hats) spread across bins instead of vetoing.
const PHASE_BINS = 24;
const PHASE_HIST_DECAY = 0.92;    // per crossing; half-life ~8 cycles
const PHASE_MIN_EVIDENCE = 3;     // histogram mass before firing starts
const OSC_ONSET_WINDOW = 0.15;    // onset within ±this of the reference = the beat
const OSC_REFRACTORY = 0.85;      // min fraction of a period between firings

// Style inference window
const STYLE_WINDOW_SEC = 4;

// Tempo engine
const ODF_BUFFER_SIZE = 512;
const AUTO_CORR_INTERVAL = 30;      // frames between histogram recomputes
const TEMPO_HIST_DECAY = 0.92;
const PRIOR_CENTER_BPM = 120;
const PRIOR_LOG_SIGMA = 0.9;
const HARMONIC_WEIGHT = 0.5;
const BOOTSTRAP_SEC = 2;            // interval-median bootstrap window
const MAX_BEAT_TIMESTAMPS = 24;
const MAX_RECENT_INTERVALS = 16;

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
		this.beatInterval = 0;   // seconds; tempo engine owns this

		// Phase oscillator state
		this._oscActive = false;
		this._oscPhase = 0;
		this._oscPeriod = 0;
		this._onsetSinceCrossing = false;
		this._phaseHist = new Float32Array(PHASE_BINS);
		this._phaseRefBin = -1;

		// Downbeat state
		this._downbeatCounter = 0;
		this._recentBeatEnergies = [];

		// Style tallies (4 s window)
		this._styleWindowStart = 0;
		this._beatsInWindow = 0;
		this._bassLedBeats = 0;
		this._midOnsetsInWindow = 0;
		this._midWithHighInWindow = 0;

		// Tempo engine state
		this._odfBuffer = new Float32Array(ODF_BUFFER_SIZE);
		this._odfIndex = 0;
		this._framesSinceAutoCorr = 0;
		this._avgProcessDt = 1 / 60;
		this._startTime = 0;
		this._beatTimestamps = [];
		this._recentIntervals = [];
		this._allocHistogram();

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
		// keep the pair ordered — an inverted range would make the
		// histogram allocation below throw
		if(this.minBPM > this.maxBPM) {
			const lo = this.minBPM;
			this.minBPM = this.maxBPM;
			this.maxBPM = lo;
		}
		if('subdivision' in opts) this.subdivision = opts.subdivision;
		if('predictive' in opts) this.predictive = opts.predictive;
		if('loopLengthSamples' in opts) this.loopLengthSamples = opts.loopLengthSamples;
		if('minBPM' in opts || 'maxBPM' in opts) this._allocHistogram();
	}

	_allocHistogram() {
		this._tempoMinBPM = Math.round(this.minBPM);
		this._tempoMaxBPM = Math.round(this.maxBPM);
		this._tempoHistogram = new Float32Array(this._tempoMaxBPM - this._tempoMinBPM + 1);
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
		this._oscActive = false;
		this._oscPhase = 0;
		this._oscPeriod = 0;
		this._onsetSinceCrossing = false;
		this._phaseHist.fill(0);
		this._phaseRefBin = -1;
		this._downbeatCounter = 0;
		this._recentBeatEnergies = [];
		this._styleWindowStart = 0;
		this._beatsInWindow = 0;
		this._bassLedBeats = 0;
		this._midOnsetsInWindow = 0;
		this._midWithHighInWindow = 0;
		this._odfBuffer.fill(0);
		this._odfIndex = 0;
		this._framesSinceAutoCorr = 0;
		this._avgProcessDt = 1 / 60;
		this._startTime = 0;
		this._beatTimestamps = [];
		this._recentIntervals = [];
		this._tempoHistogram.fill(0);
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
			// keep binHz correct for the resized analyser
			this.fftSize = this.halfN * 2;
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
		this._updateTempo(now, dt);
		this._updateOscillator(now, dt);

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
		// tracks without a strong kick can still contribute. The 0.5 s
		// fallback (2 s min gate) keeps offbeat hats from double-locking
		// the tempo while kicks are present at the beat rate.
		const midGate = Math.max(0.6 * this.beatInterval, 0.5) * 4;
		const midAllowed = (now - this._lastBassOnsetTime) > midGate;

		const candidate = bassOnset || (midOnset && midAllowed);
		const adaptiveCooldown = Math.max(this.cooldown, 0.6 * this.beatInterval);
		const onCooldown = (now - this._lastOnsetTime) < adaptiveCooldown;

		if(candidate && !onCooldown) {
			// onset strength: how far above its own threshold — strong
			// kicks outweigh weak melodic notes in the phase histogram
			const weight = Math.min(3, Math.max(0.5, bassOnset
				? bassFlux / bassThreshold
				: midFlux / midThreshold));
			this._lastOnsetTime = now;
			if(bassOnset) this._lastBassOnsetTime = now;
			this._beatTimestamps.push(now);
			if(this._beatTimestamps.length > MAX_BEAT_TIMESTAMPS) this._beatTimestamps.shift();
			if(this._beatTimestamps.length >= 2) {
				const iv = this._beatTimestamps[this._beatTimestamps.length - 1]
					- this._beatTimestamps[this._beatTimestamps.length - 2];
				this._recentIntervals.push(iv);
				if(this._recentIntervals.length > MAX_RECENT_INTERVALS) this._recentIntervals.shift();
			}
			if(this._oscActive) {
				// Bin this onset's phase, weighted by onset strength — the
				// histogram peak becomes the beat reference. Fractional
				// binning (spread across the two nearest bins) keeps the
				// cluster sharp under frame jitter. No incremental
				// correction: subdivision onsets spread across bins
				// instead of yanking the phase.
				const pos = this._oscPhase * PHASE_BINS;
				const idx = Math.floor(pos);
				const frac = pos - idx;
				this._phaseHist[idx % PHASE_BINS] += weight * (1 - frac);
				this._phaseHist[(idx + 1) % PHASE_BINS] += weight * frac;
				// Onset-quantized firing: an onset landing on the beat
				// reference IS the beat — fire at its precise time instead
				// of waiting for the crossing (kills period-drift scatter).
				if(this._canFire(now)) {
					const ref = this._beatPhaseRef();
					const rel = (this._oscPhase - ref + 1) % 1;
					if(rel <= OSC_ONSET_WINDOW || rel >= 1 - OSC_ONSET_WINDOW) {
						this.isBeat = true;
						this.lastBeatTime = now;
						this._updateDownbeat();
					}
				}
			}
			this._onsetSinceCrossing = true;
			this._tallyStyle(now, bassOnset, midOnset, highFlux > highThreshold);
		}
	}

	// The oscillator fires isBeat when the flywheel passes the dominant
	// onset-cluster phase (the beat). This replaces the old predictive-fire
	// overdue path: no double-firing, drift-free between onsets, and
	// beatPhase for free.
	_updateOscillator(now, dt) {
		if(this.beatInterval <= 0) {
			this.beatPhase = 0;
			this.timeToNextBeat = 0;
			return;
		}
		if(!this._oscActive) {
			this._oscActive = true;
			this._oscPhase = 0;
		}
		this._oscPeriod = this.beatInterval;
		const ref = this._beatPhaseRef();
		const prevRel = (this._oscPhase - ref + 1) % 1;
		this._oscPhase += dt / this._oscPeriod;
		if(this._oscPhase >= 1) this._oscPhase -= 1;
		const rel = (this._oscPhase - ref + 1) % 1;
		if(rel < prevRel) {
			// crossed the beat reference
			for(let i = 0; i < PHASE_BINS; i++) this._phaseHist[i] *= PHASE_HIST_DECAY;
			if(this._canFire(now)) {
				this._fireOnCrossing(now);
			}
			this._onsetSinceCrossing = false;
		}
		this.beatPhase = rel;
		this.timeToNextBeat = (1 - rel) * this._oscPeriod;
	}

	// Dominant onset-cluster phase in oscillator coordinates (0..1).
	_beatPhaseRef() {
		let sum = 0; let max = 0; let maxIdx = 0;
		for(let i = 0; i < PHASE_BINS; i++) {
			sum += this._phaseHist[i];
			if(this._phaseHist[i] > max) {
				max = this._phaseHist[i];
				maxIdx = i;
			}
		}
		if(sum < PHASE_MIN_EVIDENCE || max <= 0) return 0;
		const a = this._phaseHist[(maxIdx - 1 + PHASE_BINS) % PHASE_BINS];
		const b = this._phaseHist[maxIdx];
		const c = this._phaseHist[(maxIdx + 1) % PHASE_BINS];
		const denom = a - 2 * b + c;
		let peak = maxIdx;
		if(Math.abs(denom) > 1e-6) peak = maxIdx + 0.5 * (a - c) / denom;
		return ((peak + 0.5) / PHASE_BINS) % 1;
	}

	// Refractory: a beat just fired can't fire again — reference moves and
	// mid-cycle predictive crossings must not double-fire.
	_canFire(now) {
		return now - this.lastBeatTime >= OSC_REFRACTORY * this._oscPeriod;
	}

	_fireOnCrossing(now) {
		const period = this._oscPeriod;
		// Not enough onset evidence yet — the beat reference isn't formed.
		let mass = 0;
		for(let i = 0; i < PHASE_BINS; i++) mass += this._phaseHist[i];
		if(mass < PHASE_MIN_EVIDENCE) return;
		// An onset this cycle supports firing; high confidence fills cycles
		// the onset stage missed. Requires onset energy within the last few
		// cycles — the cat must not dance to silence.
		const onsetSupport = this._onsetSinceCrossing;
		const recentOnset = (now - this._lastOnsetTime) < OSC_PREDICTIVE_HORIZON * period;
		const predictiveFire = this.predictive > 0
			&& this.beatPredictionConfidence * this.predictive > OSC_PREDICTIVE_MIN
			&& recentOnset;
		if(onsetSupport || predictiveFire) {
			this.isBeat = true;
			this.lastBeatTime = now;
			this._updateDownbeat();
		}
	}

	_updateDownbeat() {
		this._recentBeatEnergies.push(this._bassFlux);
		if(this._recentBeatEnergies.length > 16) this._recentBeatEnergies.shift();
		if(this._recentBeatEnergies.length >= 4) {
			let sum = 0;
			for(const e of this._recentBeatEnergies) sum += e;
			const avg = sum / this._recentBeatEnergies.length;
			if(this._bassFlux > avg * 1.5 && this._downbeatCounter !== 0) {
				this._downbeatCounter = 0;
			}
		}
		this.beatInBar = this._downbeatCounter;
		this.isDownbeat = this.beatInBar === 0;
		this._downbeatCounter = (this._downbeatCounter + 1) % 4;
	}

	// Tempo: interval-median bootstrap for the first ~2 s, then the
	// autocorrelation tempo histogram is the single authority. Subdivision
	// reads histogram energies only — no instant octave flips.
	_updateTempo(now, dt) {
		if(this._startTime === 0) this._startTime = now;

		// ODF for autocorrelation (mixed band flux)
		this._odfBuffer[this._odfIndex % ODF_BUFFER_SIZE] = this._bassFlux + this._midFlux * 0.3;
		this._odfIndex++;

		// EMA the effective tick rate (autocorrelation needs lag→BPM)
		if(dt > 0 && dt < 0.2) {
			this._avgProcessDt = this._avgProcessDt * 0.9 + dt * 0.1;
		}

		if(now - this._startTime < BOOTSTRAP_SEC) {
			this._bootstrapFromIntervals();
		}

		this._framesSinceAutoCorr++;
		if(this._framesSinceAutoCorr >= AUTO_CORR_INTERVAL && this._odfIndex >= 120) {
			this._framesSinceAutoCorr = 0;
			this._updateTempoFromAutoCorrelation();
		}

		this._applySubdivision();

		if(this.estimatedBPM > 0) this.beatInterval = 60 / this.estimatedBPM;
	}

	_bootstrapFromIntervals() {
		if(this._recentIntervals.length < 3) return;
		const sorted = this._recentIntervals.slice().sort((a, b) => a - b);
		const median = sorted[sorted.length >> 1];
		if(median <= 0.12 || median >= 2.0) return;
		const bpm = Math.min(this.maxBPM, Math.max(this.minBPM, 60 / median));
		if(this.estimatedBPM > 0) {
			this.estimatedBPM += (bpm - this.estimatedBPM) * 0.5;
		} else {
			this.estimatedBPM = bpm;
		}
	}

	_updateTempoFromAutoCorrelation() {
		const filled = Math.min(this._odfIndex, ODF_BUFFER_SIZE);
		if(filled < 120) return;

		const startIdx = this._odfIndex >= ODF_BUFFER_SIZE ? this._odfIndex % ODF_BUFFER_SIZE : 0;
		const linear = new Float32Array(filled);
		let mean = 0;
		for(let i = 0; i < filled; i++) {
			const v = this._odfBuffer[(startIdx + i) % ODF_BUFFER_SIZE];
			linear[i] = v;
			mean += v;
		}
		mean /= filled;
		for(let i = 0; i < filled; i++) linear[i] -= mean;

		const effectiveFPS = 1.0 / this._avgProcessDt;
		const minLag = Math.max(2, Math.floor(effectiveFPS * 60.0 / this._tempoMaxBPM));
		const maxLag = Math.min(filled - 1, Math.floor(effectiveFPS * 60.0 / this._tempoMinBPM));
		if(maxLag <= minLag) return;

		// decay existing histogram
		for(let i = 0; i < this._tempoHistogram.length; i++) {
			this._tempoHistogram[i] *= TEMPO_HIST_DECAY;
		}

		// raw autocorrelation at each lag
		const lagCount = maxLag - minLag + 1;
		const rawCorr = new Float32Array(lagCount);
		for(let lag = minLag; lag <= maxLag; lag++) {
			const n = filled - lag;
			if(n <= 0) continue;
			let corr = 0;
			for(let i = 0; i < n; i++) corr += linear[i] * linear[i + lag];
			const v = corr / n;
			rawCorr[lag - minLag] = v > 0 ? v : 0;
		}

		// optional bytebeat hint: boost candidates whose beat period
		// divides the loop length evenly
		const loopSec = this.loopLengthSamples > 0
			? this.loopLengthSamples / this.sampleRate : 0;

		// comb-filter scoring across 4 harmonics, weighted by log-normal prior
		for(let bpm = this._tempoMinBPM; bpm <= this._tempoMaxBPM; bpm += 1) {
			const period = effectiveFPS * 60.0 / bpm;
			let score = 0; let weight = 1.0;
			for(let h = 1; h <= 4; h++) {
				const lag = Math.round(period * h);
				const idx = lag - minLag;
				if(idx < 0 || idx >= lagCount) break;
				score += weight * rawCorr[idx];
				weight *= HARMONIC_WEIGHT;
			}
			const logRatio = Math.log(bpm / PRIOR_CENTER_BPM);
			const prior = Math.exp(-logRatio * logRatio / (2.0 * PRIOR_LOG_SIGMA * PRIOR_LOG_SIGMA));
			let boost = 1;
			if(loopSec > 0) {
				const beatsPerLoop = loopSec / (60 / bpm);
				if(Math.abs(beatsPerLoop - Math.round(beatsPerLoop)) < 0.02) boost = 1.5;
			}
			const bin = bpm - this._tempoMinBPM;
			if(bin >= 0 && bin < this._tempoHistogram.length) {
				this._tempoHistogram[bin] += score * prior * boost;
			}
		}

		// peak find
		let maxVal = 0; let maxIdx = 0;
		for(let i = 0; i < this._tempoHistogram.length; i++) {
			if(this._tempoHistogram[i] > maxVal) {
				maxVal = this._tempoHistogram[i];
				maxIdx = i;
			}
		}
		if(maxVal <= 0) return;

		// octave disambiguation: prefer the higher tempo if beat intervals support it
		const doubleIdx = Math.floor((maxIdx + this._tempoMinBPM) * 2 - this._tempoMinBPM);
		if(doubleIdx >= 0 && doubleIdx < this._tempoHistogram.length) {
			const doubleVal = this._tempoHistogram[doubleIdx];
			const doubleBPM = doubleIdx + this._tempoMinBPM;
			const halfBPM = maxIdx + this._tempoMinBPM;

			let intervalSupportsDouble = false;
			if(this._beatTimestamps.length >= 6) {
				const ivs = [];
				for(let k = 1; k < this._beatTimestamps.length; k++) {
					const iv = this._beatTimestamps[k] - this._beatTimestamps[k - 1];
					if(iv > 0.12 && iv < 2.0) ivs.push(iv);
				}
				if(ivs.length > 0) {
					ivs.sort((a, b) => a - b);
					const medIV = ivs[ivs.length >> 1];
					const ivBPM = 60.0 / medIV;
					intervalSupportsDouble =
						Math.abs(ivBPM - doubleBPM) / doubleBPM
						< Math.abs(ivBPM - halfBPM) / halfBPM;
				}
			}
			if(doubleVal > maxVal * 0.4 && intervalSupportsDouble) {
				maxIdx = doubleIdx;
				maxVal = doubleVal;
			}
		}

		let bestBPM = maxIdx + this._tempoMinBPM;
		if(maxIdx > 0 && maxIdx < this._tempoHistogram.length - 1) {
			const a = this._tempoHistogram[maxIdx - 1];
			const b = this._tempoHistogram[maxIdx];
			const c = this._tempoHistogram[maxIdx + 1];
			const denom = a - 2 * b + c;
			if(Math.abs(denom) > 1e-6) {
				bestBPM = maxIdx + this._tempoMinBPM + 0.5 * (a - c) / denom;
			}
		}
		// histogram peak is the subdivision anchor — the fixed 'half'/
		// 'double' modes must target it, not the live estimate (which
		// would run away geometrically under the per-frame blend)
		this._histPeakBPM = bestBPM;

		if(this.estimatedBPM > 0 && bestBPM > 0) {
			const bpmDelta = Math.abs(bestBPM - this.estimatedBPM) / this.estimatedBPM;
			const alpha = bpmDelta < 0.05 ? 0.4 : bpmDelta < 0.15 ? 0.2 : 0.1;
			this.estimatedBPM = this.estimatedBPM * (1 - alpha) + bestBPM * alpha;
		} else if(bestBPM > 0) {
			this.estimatedBPM = bestBPM;
		}
		this.estimatedBPM = Math.min(this.maxBPM,
			Math.max(this.minBPM, this.estimatedBPM));

		// confidence from histogram peak prominence
		let sum = 0;
		for(let i = 0; i < this._tempoHistogram.length; i++) sum += this._tempoHistogram[i];
		const histMean = sum / this._tempoHistogram.length;
		const prominence = maxVal > 0
			? Math.min(1, Math.max(0, (maxVal - histMean) / maxVal)) : 0;
		this.beatPredictionConfidence = this.beatPredictionConfidence * 0.8 + prominence * 0.2;
	}

	// Octave/subdivision arbitration reads histogram energies ONLY, and the
	// result is blended — never an instant ×2/÷2 flip.
	_applySubdivision() {
		if(this.estimatedBPM <= 0) return;
		// Anchor on the histogram peak, not the live estimate — a target
		// relative to estimatedBPM runs away geometrically under the
		// per-frame blend below.
		const anchor = this._histPeakBPM || this.estimatedBPM;
		let target = 0;
		const fullEnergy = this._histogramEnergy(anchor);
		if(this.subdivision === 'half') {
			target = anchor / 2;
		} else if(this.subdivision === 'double') {
			target = anchor * 2;
		} else if(this.subdivision === 'auto') {
			const halfBPM = anchor / 2;
			const doubleBPM = anchor * 2;
			const halfEnergy = this._histogramEnergy(halfBPM);
			const doubleEnergy = this._histogramEnergy(doubleBPM);
			if(halfBPM >= this._tempoMinBPM && halfEnergy > fullEnergy * 1.2
					&& halfEnergy > doubleEnergy) {
				target = halfBPM;
			} else if(doubleBPM <= this._tempoMaxBPM && doubleEnergy > fullEnergy * 1.2
					&& doubleEnergy > halfEnergy) {
				target = doubleBPM;
			}
		}
		// 'integer-only': no subdivision adjustment
		if(target > 0) {
			const clamped = Math.min(this.maxBPM, Math.max(this.minBPM, target));
			this.estimatedBPM += (clamped - this.estimatedBPM) * 0.1;
		}
	}

	_histogramEnergy(bpm) {
		const idx = bpm - this._tempoMinBPM;
		const lo = Math.floor(idx);
		// allow lo == length - 1 when frac is 0 — the top bin is readable
		if(lo < 0 || lo >= this._tempoHistogram.length) return 0;
		const frac = idx - lo;
		if(lo === this._tempoHistogram.length - 1) return this._tempoHistogram[lo];
		return this._tempoHistogram[lo] * (1 - frac) + this._tempoHistogram[lo + 1] * frac;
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
