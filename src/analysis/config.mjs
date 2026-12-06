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
export function resolveConfig(partial = {}, sampleRate) {
	const sr = sanitizeSampleRate(sampleRate);
	return {
		...DEFAULT_CONFIG,
		...partial,
		sampleRate: sr,
		constantRunLimit: (partial.constantRunLimitSec ?? DEFAULT_CONFIG.constantRunLimitSec) * sr
	};
}
