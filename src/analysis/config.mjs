// Analysis pipeline configuration. Defaults + resolution against a
// partial override and a (possibly corrupt) corpus sample rate.

export const DEFAULT_CONFIG = {
	windowSize: 1024,
	maxSamples: 4800000,      // 2^32 samples is 149 h @ 8 kHz — cap the probe
	constantRunLimitSec: 300,
	// dead-silence floor before CUTOFF — silence gaps up to 5 minutes are
	// survived and flagged (silenceGap), not fatal; only ≥ 5 min of dead
	// silence ends a track
	loopMinPeriod: 32,
	loopMinRepeats: 2,
	timeoutMs: 60000
};

/// Sanitize a corpus sample rate: positive finite number, else 8000.
function sanitizeSampleRate(sr) {
	return Number.isFinite(sr) && sr > 0 ? sr : 8000;
}

/// Fill a partial config over DEFAULT_CONFIG, deriving constantRunLimit
/// (samples) from constantRunLimitSec and the sanitized sample rate.
///
/// The limit is clamped to half the probe window: above 8 kHz,
/// constantRunLimitSec × sr exceeds maxSamples, and no constant run —
/// dead silence or a NaN ending — could ever fire CUTOFF. Half the
/// window keeps 8 kHz at the full 300 s floor while making endings
/// detectable at every rate (54 s of dead air at 44.1 kHz).
export function resolveConfig(partial = {}, sampleRate) {
	const sr = sanitizeSampleRate(sampleRate);
	const { maxSamples } = { ...DEFAULT_CONFIG, ...partial };
	const runLimitSec = partial.constantRunLimitSec ?? DEFAULT_CONFIG.constantRunLimitSec;
	return {
		...DEFAULT_CONFIG,
		...partial,
		sampleRate: sr,
		constantRunLimit: Math.min(runLimitSec * sr, maxSamples / 2)
	};
}
