// Streaming loop + constant-run detectors.
//
// The loop detector is a streaming wrapper around the proven needle-
// search core from scripts/compute-library-loop-samples.mjs findPeriod:
// buffer the bytes, and at checkpoints (window completions — every
// windowSize samples for the first few, then sparser) run a needle
// search + byte-exact verify + divisor reduction. Window hashes are a
// diagnostic only (hashHits) — a window-hash state machine cannot find
// periods that don't align with the window size (e.g. period 100 at
// windowSize 1024 needs 25 windows before any hash hit).
//
// Byte-exact verification before any LOOP verdict — a false LOOP is the
// worst failure mode (the radio would cut a track mid-phrase).

const EARLY_CHECKPOINTS = 8;   // search every window for the first 8
const CHECKPOINT_EVERY = 64;   // then every 64th window

function createLoopDetector(config) {
	const { windowSize: W, maxSamples, loopMinPeriod, loopMinRepeats, sampleRate: SR } = config;
	let buf = Buffer.allocUnsafe(65536);
	let len = 0;
	let windowsComplete = 0;
	let hashHits = 0;
	const windowHashes = new Map();
	let result = null;

	const grow = () => {
		const next = Buffer.allocUnsafe(buf.length * 2);
		buf.copy(next, 0, 0, len);
		buf = next;
	};

	/// Byte-exact check: does the region [from, len-p) repeat at p?
	const verify = (p, from) => {
		for(let i = from; i + p < len; i++) {
			if(buf[i] !== buf[i + p]) return false;
		}
		return true;
	};

	/// Smallest divisor of p that verifies from anchor (old reduce()).
	const reduce = (p, anchor) => {
		let best = p;
		for(let d = 1; d * d <= p; d++) {
			if(p % d) continue;
			for(const cand of [d, p / d]) {
				if(cand < best && verify(cand, anchor)) best = cand;
			}
		}
		return best;
	};

	/// Needle search over the buffered bytes (old findPeriod core).
	const search = () => {
		const N = len;
		if(N < 16) return;
		const L = Math.min(4096, N >> 3);
		const offsets = [SR, SR * 2, 0].filter(o => o + L * 2 < N);
		const tried = new Set();
		for(const O of offsets) {
			if(tried.has(O)) continue;
			tried.add(O);
			if(N - O - L < 8) continue;
			const needle = buf.toString('latin1', O, O + L);
			let idx = buf.indexOf(needle, O + 1, 'latin1');
			while(idx !== -1 && !result) {
				const p = idx - O;
				// Pre-filter: candidates below loopMinPeriod always reduce
				// below it (divisors only shrink) — skip without verify.
				// loopMinRepeats: the verified region must hold at least
				// that many full periods before we believe a LOOP.
				if(p >= loopMinPeriod && (N - O) >= loopMinRepeats * p && verify(p, O)) {
					const best = reduce(p, O);
					if(best >= loopMinPeriod) {
						result = { kind: 'LOOP', periodSamples: best, firstSeenAt: O };
						return;
					}
					// reduce < loopMinPeriod ⇒ the true period from this
					// anchor is sub-minimum; no later occurrence of the
					// same needle can succeed — stop scanning this anchor.
					break;
				}
				idx = buf.indexOf(needle, idx + 1, 'latin1');
			}
		}
	};

	return {
		feed(byte) {
			if(result || len >= maxSamples) return;
			if(len === buf.length) grow();
			// Error/NaN markers (-1) hash as 0 — old render() semantics.
			buf[len++] = byte < 0 ? 0 : byte & 255;
			const wc = (len / W) | 0;
			if(wc > windowsComplete) {
				windowsComplete = wc;
				// Diagnostic: 32-bit polynomial hash of the completed window.
				let h = 0;
				const base = (wc - 1) * W;
				for(let k = 0; k < W; k++) h = (Math.imul(h, 31) + buf[base + k]) | 0;
				if(windowHashes.has(h)) hashHits++;
				else windowHashes.set(h, wc - 1);
				// Checkpoint: needle search.
				if(wc <= EARLY_CHECKPOINTS || wc % CHECKPOINT_EVERY === 0) search();
			}
		},
		verdict() {
			return result;
		},
		get hashHits() {
			return hashHits;
		}
	};
}

function createConstantRunDetector(config) {
	const { constantRunLimit } = config;
	let prev = null;
	let run = 0;
	let runStart = 0;
	let result = null;
	return {
		feed(byte, index) {
			if(result) return;
			if(byte === prev && byte >= 0) {
				run++;
			} else {
				run = 1;
				runStart = index;
			}
			prev = byte;
			// -1 (error/NaN) never counts as a constant run.
			if(byte >= 0 && run >= constantRunLimit) {
				result = { kind: 'CUTOFF', endSample: runStart };
			}
		},
		verdict() {
			return result;
		}
	};
}

export { createLoopDetector, createConstantRunDetector };
