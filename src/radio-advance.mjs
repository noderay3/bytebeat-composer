// Pure radio auto-advance + silence-trim math over the phase-1 analysis
// data (src/analysis-data.mjs). No DOM, no audio state — the player
// (src/index.mjs) turns computePlayMs into a timer; track-list renders
// badgeFor. All sample math is in track samples at the track's rate.

/// Human duration for badges and the counter total: sub-1 s shows
/// milliseconds (`250ms`), sub-10 s one decimal (`0.5s`), longer shows
/// `m:ss` (`2:45`).
export function formatDuration(samples, sr) {
	if(!Number.isFinite(samples) || !sr || samples <= 0) return null;
	const sec = samples / sr;
	if(sec < 1) return `${ Math.round(sec * 1000) }ms`;
	const s1 = Math.round(sec * 10) / 10;
	if(s1 < 10) return `${ s1 }s`;
	const total = Math.round(sec);
	return `${ Math.floor(total / 60) }:${ String(total % 60).padStart(2, '0') }`;
}

function silenceSuffix(info, sr) {
	if(!info.silenceGapSamples) return '';
	const sec = info.silenceGapSamples / sr;
	// Whole seconds read cleaner; keep one decimal under 10 so a 0.4s
	// gap doesn't render as "0s".
	const label = sec < 10 && sec % 1 ? sec.toFixed(1) : String(Math.round(sec));
	return ` · ${ label }s silence tail`;
}

/// Library/player badge for a track's analysis: { text, title, evolving }.
/// evolving = no known length (∞) — pi or no analysis entry at all.
/// Loop badges carry the ⟳ glyph; cutoffs show the audible length bare.
export function badgeFor(info, sr) {
	if(!info || info.kind === 'pi') {
		return { text: '∞', title: 'no repeat within analysis window', evolving: true };
	}
	if(info.kind === 'cutoff') {
		const text = formatDuration(info.endSample, sr);
		const title = `ends (silence after) · ${ text }${ silenceSuffix(info, sr) }`;
		return { text, title, evolving: false };
	}
	const text = `⟳ ${ formatDuration(info.periodSamples, sr) }`;
	return { text, title: `verified loop · ${ text.slice(2) }${ silenceSuffix(info, sr) }`, evolving: false };
}

/// Samples where audible playback should stop, or null to play on:
/// loop with a silence tail → period − gap + skip (clamped > 0);
/// cutoff → endSample + skip (the rest is dead silence, always trimmed);
/// everything else → null.
export function effectiveEndSamples(info, settings, sr) {
	if(!info) return null;
	const skip = (settings.skipSilenceSec || 0) * sr;
	if(info.kind === 'cutoff') return Math.round(info.endSample + skip);
	// trimSilence absent → spec default (on); explicit false disables.
	if(info.kind === 'loop' && settings.trimSilence !== false && info.silenceGapSamples) {
		return Math.max(1, Math.round(info.periodSamples - info.silenceGapSamples + skip));
	}
	return null;
}

/// Phase math for silence-trimmed loop playback. Given the current
/// sample t, the loop period P and the trimmed cycle C (period − gap
/// + skip), returns the delay in samples until the next cycle jump
/// and the absolute sample to jump to — the current pass's audible
/// start. Jumps land on the P-grid, so the phase stays consistent
/// across jumps, pauses and resumes.
export function trimJump(t, periodSamples, cycleSamples) {
	const q = ((t % periodSamples) + periodSamples) % periodSamples;
	return {
		delaySamples: q >= cycleSamples ? 0 : cycleSamples - q,
		jumpTo: t - q
	};
}

/// Auto-advance duration in ms for a track's analysis:
/// - loop: loopsBeforeAdvance × effective period; a single loop at or
///   over maxLoopSec plays exactly once.
/// - cutoff: to the trimmed end.
/// - pi / unknown: the infinite-track time limit.
export function computePlayMs(info, settings, sr) {
	if(!info || info.kind === 'pi') return settings.infiniteLimitSec * 1000;
	if(info.kind === 'cutoff') {
		return effectiveEndSamples(info, settings, sr) / sr * 1000;
	}
	const end = effectiveEndSamples(info, settings, sr) || info.periodSamples;
	const loopSec = info.periodSamples / sr;
	const loops = loopSec >= settings.maxLoopSec ? 1 : settings.loopsBeforeAdvance;
	return loops * end / sr * 1000;
}
