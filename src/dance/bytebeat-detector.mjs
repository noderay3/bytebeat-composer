// BytebeatDetector — sample-clock phase-lock to a known beat grid.
//
// Bytebeat is deterministic: when the track's beat grid is known (from the
// analysis corpus or computed on demand), beats are read off the app's
// sample counter instead of inferred from spectra — perfect sync, no drift,
// works indefinitely. Band energies still come from the analyser so the
// dance engines keep their dynamics inputs.
//
// When no trusted grid exists (absent or confidence below the floor), every
// output delegates to a fallback detector (the combo's legacy detector),
// which this detector keeps updated itself.
//
// Same duck-typed surface as the other detectors:
//   isBeat, estimatedBPM, bassEnergy, midEnergy, trebEnergy, isDownbeat,
//   beatInBar, kickDensity, snareProminence, beatPredictionConfidence,
//   vibeIntensity, gridActive

import {
	BASS_BIN_LO, BASS_BIN_HI,
	MID_BIN_LO, MID_BIN_HI,
	TREB_BIN_LO, TREB_BIN_HI
} from './hybrid-detector.mjs';

const CONFIDENCE_FLOOR = 0.15;
const PEAK_DECAY = 0.995;    // running-peak decay, matches hybrid-detector
const SMOOTH_ALPHA = 0.3;    // energy smoothing lerp factor

// Dance-tempo octave correction. Stored grids lock to the track's LOOP
// period, and the loop can contain 1–4 beats (or be a subdivision of
// one), so the reported dance tempo is scaled by the ratio best matching
// an external tempo hint (the pulse detector, when locked). Without a
// fresh hint: grids below TEMPO_FALLBACK_MAX_BPM are treated as
// half-tempo loops and doubled.
const TEMPO_FALLBACK_MAX_BPM = 100;
const HINT_TTL = 2.0;        // s — a hint older than this is ignored
const HYSTERESIS = 0.9;      // switch ratio only if ≥10% closer
const TEMPO_RATIOS = [1 / 3, 0.5, 1, 2, 3, 4];

/// Pick the dance-tempo ratio for the grid. hintBPM may be null;
/// prevScale is the current ratio (hysteresis anchor).
export function pickTempoScale(gridBPM, hintBPM, prevScale) {
	if(Number.isFinite(hintBPM) && hintBPM > 0 && gridBPM > 0) {
		const dist = k => Math.abs(k * gridBPM - hintBPM);
		let best = TEMPO_RATIOS[0];
		for(const k of TEMPO_RATIOS) if(dist(k) < dist(best)) best = k;
		if(Number.isFinite(prevScale) && prevScale !== best
				&& dist(best) > HYSTERESIS * dist(prevScale)) {
			return prevScale;
		}
		return best;
	}
	// no hint — threshold rule
	return gridBPM < TEMPO_FALLBACK_MAX_BPM ? 2 : 1;
}

export class BytebeatDetector {
	constructor(sampleRate, { getSampleCount, getGrid, fallback }) {
		this.sampleRate = sampleRate;
		this._getSampleCount = getSampleCount;
		this._getGrid = getGrid;
		this._fallback = fallback;

		this.isBeat = false;
		this.estimatedBPM = 0;
		this._tempoHint = null;   // { bpm, at } from setTempoHint()
		this._tempoScale = 1;
		this.bassEnergy = 0;
		this.midEnergy = 0;
		this.trebEnergy = 0;
		this.isDownbeat = false;
		this.beatInBar = 0;
		this.kickDensity = 0;
		this.snareProminence = 0;
		this.beatPredictionConfidence = 0;
		this.vibeIntensity = 0;
		this.gridActive = false;

		this._freqData = null;
		this._lastSample = 0;    // sample clock starts at 0 with the track
		this._runningPeakBass = 0.001;
		this._runningPeakMid = 0.001;
		this._runningPeakTreb = 0.001;
	}

	/// External tempo hint (the pulse detector's estimate when locked).
	/// now = same clock update() receives (performance.now()/1000).
	setTempoHint(bpm, now) {
		if(Number.isFinite(bpm) && bpm > 0) this._tempoHint = { bpm, at: now };
	}

	update(analyser, dt, now) {
		const grid = this._getGrid && this._getGrid();
		const trusted = grid && grid.confidence >= CONFIDENCE_FLOOR;
		this.gridActive = !!trusted;

		// Sample-clock bookkeeping runs every update so a grid that resolves
		// mid-play phase-locks from its first trusted frame.
		const cur = this._getSampleCount ? this._getSampleCount() : 0;
		const prev = this._lastSample;
		this._lastSample = cur;

		if(!trusted) {
			// Delegate — the fallback is updated here so it stays warm.
			this._fallback.update(analyser, dt, now);
			this.isBeat = this._fallback.isBeat;
			this.estimatedBPM = this._fallback.estimatedBPM;
			this.bassEnergy = this._fallback.bassEnergy;
			this.midEnergy = this._fallback.midEnergy;
			this.trebEnergy = this._fallback.trebEnergy;
			this.isDownbeat = this._fallback.isDownbeat;
			this.beatInBar = this._fallback.beatInBar;
			this.kickDensity = this._fallback.kickDensity;
			this.snareProminence = this._fallback.snareProminence;
			this.beatPredictionConfidence = this._fallback.beatPredictionConfidence;
			this.vibeIntensity = this._fallback.vibeIntensity;
			return;
		}

		// Dance tempo: octave-correct the grid BPM (see pickTempoScale).
		// Phase-locking below is untouched — only the reported tempo scales.
		const hint = this._tempoHint && (now - this._tempoHint.at) <= HINT_TTL
			? this._tempoHint.bpm : null;
		const gridBpm = Number.isFinite(grid.bpm) ? grid.bpm : 0;
		this._tempoScale = pickTempoScale(gridBpm, hint, this._tempoScale);
		this.estimatedBPM = gridBpm > 0 ? this._tempoScale * gridBpm : 0;
		this.beatPredictionConfidence = grid.confidence;
		// Beat crossing: at most one firing per update, never a catch-up
		// burst after a stall (rAF resume, tab background).
		this.isBeat = false;
		let beatIndex = null;
		if(cur > prev) {
			const period = grid.periodSamples;
			const kPrev = Math.floor((prev - grid.phaseSamples) / period);
			const kCur = Math.floor((cur - grid.phaseSamples) / period);
			if(kCur > kPrev) this.isBeat = true;
			beatIndex = kCur;
		}
		// 4/4 assumption — grids carry no meter. Keep beatInBar and
		// isDownbeat consistent (downbeat ⇔ beatInBar === 0), matching
		// what the fallback path reports.
		if(beatIndex !== null) {
			this.beatInBar = ((beatIndex % 4) + 4) % 4;
			this.isDownbeat = this.beatInBar === 0;
		}

		this._updateEnergies(analyser);
	}

	_updateEnergies(analyser) {
		const halfN = analyser.frequencyBinCount;
		if(!this._freqData || this._freqData.length !== halfN) {
			this._freqData = new Uint8Array(halfN);
		}
		analyser.getByteFrequencyData(this._freqData);
		const sum = (lo, hi) => {
			let s = 0;
			const end = Math.min(hi, halfN);
			for(let i = lo; i < end; i++) s += this._freqData[i];
			return s;
		};
		const rawBass = sum(BASS_BIN_LO, BASS_BIN_HI);
		const rawMid = sum(MID_BIN_LO, MID_BIN_HI);
		const rawTreb = sum(TREB_BIN_LO, TREB_BIN_HI);

		this._runningPeakBass = Math.max(this._runningPeakBass * PEAK_DECAY, rawBass);
		this._runningPeakMid = Math.max(this._runningPeakMid * PEAK_DECAY, rawMid);
		this._runningPeakTreb = Math.max(this._runningPeakTreb * PEAK_DECAY, rawTreb);

		this.bassEnergy = this._smooth(this.bassEnergy, rawBass / this._runningPeakBass);
		this.midEnergy = this._smooth(this.midEnergy, rawMid / this._runningPeakMid);
		this.trebEnergy = this._smooth(this.trebEnergy, rawTreb / this._runningPeakTreb);
	}

	_smooth(prev, next) {
		return prev + (Math.min(1, next) - prev) * SMOOTH_ALPHA;
	}
}
