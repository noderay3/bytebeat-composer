// Bytebeat player for the analysis page — wraps the composer's committed
// AudioWorklet (build/audio-processor.mjs) so playback uses the exact
// compile semantics the analyzer did. DOM-free: the UI wires callbacks.
//
// Message protocol (mirrors src/index.mjs):
//   → { mode, setFunction }              compile
//   → { sampleRate, sampleRatio }        track rate vs context rate
//   → { resetTime: true } / { isPlaying }
//   ← { byteSample }                     sample-accurate playhead
//   ← { error: { message, isCompiled } }

/// Human-readable clock: seconds with millisecond precision.
function fmtClock(samples, sampleRate) {
	return `${ (samples / sampleRate).toFixed(3) } s`;
}

/// Reference line shown next to the counter — what the analysis claims
/// should happen, in the same units the counter shows.
function verdictRef(verdict, sampleRate) {
	const v = verdict;
	if(v.kind === 'LOOP') {
		return `repeats every ${ fmtClock(v.periodSamples, sampleRate) } (${ v.periodSamples })`;
	}
	if(v.kind === 'CUTOFF') {
		return `ends at ${ fmtClock(v.endSample, sampleRate) } (${ v.endSample })`;
	}
	if(v.kind === 'PRACTICALLY_INFINITE') {
		return 'no expected end or repeat within the analysis window';
	}
	return `error: ${ v.message }`;
}

/// Which multiple of the period the playhead is past (0 = before the
/// first). The UI flashes the clock when this increments — a visual
/// check that the audio actually repeats where the analysis claims.
function periodIndex(byteSample, periodSamples) {
	if(!periodSamples) return 0;
	return Math.floor(byteSample / periodSamples);
}

class AnalysisPlayer {
	constructor({ workletUrl = './build/audio-processor.mjs', onTick, onError } = {}) {
		this.workletUrl = workletUrl;
		this.onTick = onTick || (() => {});
		this.onError = onError || (() => {});
		this.ctx = null;
		this.node = null;
		this.track = null;
	}

	/// Lazily create the context + worklet on first play (also satisfies
	/// the autoplay gesture requirement — play() is called from a click).
	async ensureNode() {
		if(this.node) return;
		this.ctx = new AudioContext({ latencyHint: 'balanced', sampleRate: 48000 });
		await this.ctx.audioWorklet.addModule(this.workletUrl);
		this.node = new AudioWorkletNode(this.ctx, 'audioProcessor',
			{ outputChannelCount: [2] });
		this.node.port.addEventListener('message', e => this.receive(e.data));
		this.node.port.start();
		this.node.connect(this.ctx.destination);
	}

	receive(data) {
		if(typeof data.byteSample === 'number') this.onTick(data.byteSample);
		if(data.error && data.error.message) this.onError(data.error);
	}

	/// Play a track (switches tracks in place if one is loaded).
	async play(track) {
		await this.ensureNode();
		this.track = track;
		this.node.port.postMessage({ mode: track.mode, setFunction: track.code });
		this.node.port.postMessage({
			sampleRate: track.sampleRate,
			sampleRatio: track.sampleRate / this.ctx.sampleRate
		});
		this.node.port.postMessage({ resetTime: true });
		this.node.port.postMessage({ isPlaying: true });
		if(this.ctx.state === 'suspended') await this.ctx.resume();
	}

	stop() {
		if(!this.node) return;
		this.node.port.postMessage({ isPlaying: false, resetTime: true });
	}
}

export { fmtClock, verdictRef, periodIndex, AnalysisPlayer };
