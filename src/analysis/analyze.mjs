// Analysis orchestrator — compiles a track, streams its bytes through
// both detectors with early exit, and assembles the AnalysisResult.
//
// Early-exit rule (CUTOFF beats LOOP): stop immediately on CUTOFF; on
// LOOP, stop only when no constant run is in progress — a signal that
// just went constant will trip the constant-run detector shortly, and
// CUTOFF must win (a track that loops then dies plays to its cutoff).

import { compileFormula } from './eval.mjs';
import { createLoopDetector, createConstantRunDetector } from './detect.mjs';
import { provePeriod } from './symbolic.mjs';

const CHUNK = 8192;

/// Confidence for a byte-exact LOOP: 0.95, +0.05 when the symbolic
/// pre-pass proves a period the empirical one divides (Match-consistent).
function loopConfidence(periodSamples, symbolicPeriod) {
	const consistent = symbolicPeriod !== null && symbolicPeriod % periodSamples === 0;
	return consistent ? 1 : 0.95;
}

export async function analyzeTrack(track, config) {
	const start = Date.now();
	const base = {
		trackId: track.hash || track.code,
		track: {
			hash: track.hash,
			name: track.name,
			author: track.author,
			code: track.code,
			mode: track.mode,
			sampleRate: track.sampleRate
		},
		symbolicPeriod: null,
		hashHits: 0,
		autocorrPeaks: [],
		sampleCount: 0,
		distinctBytesSeen: 0,
		longestConstantRun: 0,
		silenceGap: null,
		note: null
	};

	// Symbolic pre-pass (never throws).
	const proof = provePeriod(track.code);
	base.symbolicPeriod = proof ? proof.period : null;

	// Compile — failure is an ERROR verdict, not a crash.
	let fn;
	try {
		fn = compileFormula(track.code, track.mode, track.sampleRate);
	} catch(_) {
		return { ...base, verdict: { kind: 'ERROR', message: 'compile' }, wallClockMs: Date.now() - start };
	}

	const { maxSamples } = config;
	const loopDet = createLoopDetector(config);
	const constDet = createConstantRunDetector(config);
	// Int16Array, not Uint8Array: thrown samples are marked -1 (old
	// render() semantics) and the buffer must hold them for the post-pass.
	const buf = new Int16Array(maxSamples);

	let sampleCount = 0;
	let loop = null;
	let cutoff = null;
	let prev = null;
	let run = 0;
	let runStart = 0;
	let longestRun = 0;
	// Longest survived silence gap (constant run the track came back
	// from), ≥ 1 s — the radio trims these at loop ends.
	let silenceGap = null;
	const seen = new Uint8Array(256);

	const feedSample = (v, t) => {
		buf[t] = v;
		sampleCount = t + 1;
		if(v >= 0) seen[v] = 1;
		// 0 and NaN (-1) render identically as silence — both count as
		// one continuous silence run.
		const silent = v < 0 || v === 0;
		const prevSilent = prev !== null && (prev < 0 || prev === 0);
		if(silent && prevSilent) {
			run++;
			if(run > longestRun) longestRun = run;
		} else if(v === prev) {
			run++;
			if(run > longestRun) longestRun = run;
		} else {
			// Run ended: the track came back from `run` constant samples.
			if(run >= config.sampleRate &&
				(!silenceGap || run > silenceGap.samples)) {
				silenceGap = { start: runStart, samples: run };
			}
			run = 1;
			runStart = t;
			if(longestRun === 0) longestRun = 1;
		}
		prev = v;
		loopDet.feed(v, t);
		constDet.feed(v, t);
	};

	stream:
	for(let baseIdx = 0; baseIdx < maxSamples; baseIdx += CHUNK) {
		const end = Math.min(baseIdx + CHUNK, maxSamples);
		try {
			for(let t = baseIdx; t < end; t++) feedSample(fn(t), t);
		} catch(_) {
			// Per-sample fallback: mark thrown samples -1, keep going
			// (mirrors the old render()).
			for(let t = baseIdx; t < end; t++) {
				let v;
				try {
					v = fn(t);
				} catch(_) {
					v = -1;
				}
				feedSample(v, t);
			}
		}
		// Early exit, per chunk: CUTOFF always stops; LOOP stops only
		// when confirmed (survived a re-verification against a doubled
		// buffer) and no constant run is in progress (a signal that
		// just went constant will trip the constant-run detector
		// shortly, and CUTOFF must win).
		cutoff = constDet.verdict();
		if(cutoff) break stream;
		loop = loopDet.verdict();
		if(loop && loop.confirmed && run === 0) break stream;
	}

	// CUTOFF post-pass: did a loop exist before the cutoff? The streaming
	// detector already saw every byte up to endSample, so only run a
	// fresh pass when it never fired (defensive — checkpoint schedule).
	let truncatedLoop = null;
	if(cutoff && !loop) {
		const pre = createLoopDetector(config);
		for(let t = 0; t < cutoff.endSample; t++) pre.feed(buf[t], t);
		truncatedLoop = pre.verdict();
	} else if(cutoff && loop) {
		truncatedLoop = loop;
	}

	let verdict;
	let note = null;
	if(cutoff) {
		verdict = { kind: 'CUTOFF', endSample: cutoff.endSample, confidence: 0.9 };
		if(truncatedLoop) note = `truncated loop ${ truncatedLoop.periodSamples }`;
	} else if(loop) {
		// Strip the internal confirmed flag — not part of the pinned
		// AnalysisResult shape.
		verdict = {
			kind: loop.kind,
			periodSamples: loop.periodSamples,
			firstSeenAt: loop.firstSeenAt,
			confidence: loopConfidence(loop.periodSamples, base.symbolicPeriod)
		};
	} else {
		verdict = { kind: 'PRACTICALLY_INFINITE', samplesObserved: sampleCount };
	}

	let distinct = 0;
	for(let i = 0; i < 256; i++) distinct += seen[i];

	return {
		...base,
		verdict,
		hashHits: loopDet.hashHits,
		sampleCount,
		distinctBytesSeen: distinct,
		longestConstantRun: longestRun,
		silenceGap,
		note,
		wallClockMs: Date.now() - start
	};
}
