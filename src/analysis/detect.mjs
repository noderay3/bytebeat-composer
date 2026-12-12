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

// Bind Buffer at module level: track formulas run in this scope and a
// bare `Buffer = ...` assignment in non-strict code overwrites the
// worker global (track: HydrideX - Two2Fall Remix). The import binding
// is immune to globalThis clobbering.
import { Buffer } from 'node:buffer';

const EARLY_CHECKPOINTS = 8;   // search every window for the first 8
const MAX_MATCHES = 4096;      // safety cap — dead-pair caching makes
// re-searches free, so this rarely binds
const NEEDLE_MAX = 512;        // short needle: indexOf cost scales with it
const MIN_VERIFY_SEC = 4;      // fire-time evidence floor, in seconds

function createLoopDetector(config) {
	const { windowSize: W, maxSamples, loopMinPeriod, loopMinRepeats, sampleRate: SR } = config;
	let buf = Buffer.allocUnsafe(65536);
	let len = 0;
	let windowsComplete = 0;
	let hashHits = 0;
	const windowHashes = new Map();
	// Verify failures per anchor — a candidate that failed once fails
	// forever (same bytes), so re-searches skip it for free. Without
	// this, every checkpoint re-verifies the same sub-period matches.
	const deadPeriods = new Map();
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
		const L = Math.min(NEEDLE_MAX, N >> 3);
		const offsets = [SR, SR * 2, 0].filter(o => o + L * 2 < N);
		const tried = new Set();
		for(const O of offsets) {
			if(tried.has(O)) continue;
			tried.add(O);
			if(N - O - L < 8) continue;
			const needle = buf.toString('latin1', O, O + L);
			let idx = buf.indexOf(needle, O + 1, 'latin1');
			// Safety cap only — failed candidates are dead-cached, so the
			// verify cost is paid once per distinct (anchor, period).
			let matches = 0;
			const dead = deadPeriods.get(O) || new Set();
			while(idx !== -1 && !result && matches < MAX_MATCHES) {
				matches++;
				const p = idx - O;
				// Pre-filter: candidates below loopMinPeriod always reduce
				// below it (divisors only shrink) — skip without verify.
				// Evidence floor: the verified region [O, len-p) must
				// cover ≥ loopMinRepeats comparison periods AND ≥ 4 s of
				// audio — drifting signals (hierarchical bytebeats with
				// slow terms) coincide over a few periods, then diverge.
				// 26/119 LOOP verdicts in the first sample were false
				// with region ≥ 2p alone; the seconds-based floor plus
				// checkpoint re-verification caught all 26 in simulation.
				if(p >= loopMinPeriod &&
					(N - O) >= p + Math.max(loopMinRepeats * p, MIN_VERIFY_SEC * SR) &&
					!dead.has(p) &&
					verify(p, O)) {
					const best = reduce(p, O);
					if(best >= loopMinPeriod) {
						// Fires immediately but UNCONFIRMED — a drifting
						// signal can coincide over a few periods
						// (ff248613: 8192-periodic for 3 periods, true
						// period 65536). The orchestrator only early-exits
						// on confirmed verdicts; the next checkpoint
						// re-verifies and confirms or retracts.
						result = { kind: 'LOOP', periodSamples: best, firstSeenAt: O, confirmed: false };
						return;
					}
					// reduce < loopMinPeriod ⇒ the true period from this
					// anchor is sub-minimum; no later occurrence of the
					// same needle can succeed — stop scanning this anchor.
					break;
				}
				// Cache the failure (verify ran and failed — pre-filtered
				// candidates stay live, they may verify later).
				if(p >= loopMinPeriod &&
					(N - O) >= p + Math.max(loopMinRepeats * p, MIN_VERIFY_SEC * SR)) {
					dead.add(p);
					deadPeriods.set(O, dead);
				}
				idx = buf.indexOf(needle, idx + 1, 'latin1');
			}
		}
	};

	return {
		feed(byte) {
			// Keep buffering while a candidate is unconfirmed — the
			// re-verification needs the grown buffer.
			if(result && result.confirmed) return;
			if(len >= maxSamples) return;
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
				// Re-verify an unconfirmed candidate against the grown
				// buffer: confirm (evidence doubled) or retract (drift).
				if(result && !result.confirmed) {
					if(verify(result.periodSamples, result.firstSeenAt)) {
						result.confirmed = true;
					} else {
						// Failed over a larger region — dead forever.
						const dead = deadPeriods.get(result.firstSeenAt) || new Set();
						dead.add(result.periodSamples);
						deadPeriods.set(result.firstSeenAt, dead);
						result = null;
					}
				}
				// Checkpoint schedule: every window early (small periods
				// need only 2p samples), then powers of two — a period-p
				// loop becomes verifiable at buffer 2p, so doubling
				// detection is at most 2× late and cost stays ~linear.
				if(!result && (wc <= EARLY_CHECKPOINTS || (wc & (wc - 1)) === 0)) search();
				// Final search: periods in (N/4, N/2] would otherwise
				// be missed when maxSamples isn't a window power of two.
				if(!result && len === maxSamples && windowsComplete === wc) search();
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
	// NaN (-1) renders as silence, so it counts toward a constant run —
	// but only after audible content: a track that is NaN from sample 0
	// is dead, not a song that ended.
	let sawAudio = false;
	return {
		feed(byte, index) {
			if(result) return;
			if(byte > 0) sawAudio = true;
			const silent = byte < 0 || byte === 0;
			const prevSilent = index > 0 && (prev < 0 || prev === 0);
			if(index > 0 && (byte === prev || (silent && prevSilent))) {
				run++;
			} else {
				run = 1;
				runStart = index;
			}
			prev = byte;
			if((byte >= 0 || sawAudio) && run >= constantRunLimit) {
				result = { kind: 'CUTOFF', endSample: runStart };
			}
		},
		verdict() {
			return result;
		}
	};
}

export { createLoopDetector, createConstantRunDetector };
