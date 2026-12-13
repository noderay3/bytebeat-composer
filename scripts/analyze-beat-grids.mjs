// Batch beat-grid pass — compute a beat grid (period/phase/confidence) for
// every corpus track and merge it into analysis-results.json. Lightweight
// compared to the full analysis: render ~30 s, onset envelope, autocorr.
//
// Usage: node scripts/analyze-beat-grids.mjs [--seconds 30] [--limit N]
//        [--out analysis-results.json]
// Idempotent — re-runs overwrite each track's beatGrid.
//
// Corpus formulas run with globalThis in scope and some clobber globals
// (one killed process.stdout mid-run) — every track is wrapped in
// snapshotGlobals/cleanupGlobals like the full analysis. Render cost is
// bounded: a track that throws per-sample gets a throws-always fast path,
// and every track has a wall-clock budget.

import { readFileSync, writeFileSync } from 'node:fs';
import { loadAllTracks } from '../src/analysis/corpus.mjs';
import { compileFormula, snapshotGlobals, cleanupGlobals } from '../src/analysis/eval.mjs';
import { computeBeatGridFromSamples } from '../src/dance/beat-grid.mjs';

// Capture stdout before any formula can touch globalThis.
const { stdout } = process;

const args = process.argv.slice(2);
function argValue(name, fallback) {
	const i = args.indexOf(name);
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const seconds = parseFloat(argValue('--seconds', '30'));
const limit = parseInt(argValue('--limit', '0'), 10);
const out = argValue('--out', 'analysis-results.json');
const BUDGET_MS = 2000;    // wall-clock render budget per track

/// Render up to `seconds` of a track within the time budget.
/// Returns Float32Array in [-1, 1] (-1/NaN → silence) or null on compile error.
function renderTrack(code, mode, sr) {
	let fn;
	try {
		fn = compileFormula(code, mode, sr);
	} catch(_) {
		return null;
	}
	const count = Math.min(Math.floor(seconds * sr), 3e6);
	const samples = new Float32Array(count);
	const deadline = Date.now() + BUDGET_MS;
	let throwsAlways = false;
	for(let base = 0; base < count && !throwsAlways; base += 4096) {
		const end = Math.min(count, base + 4096);
		if(base > 0 && Date.now() > deadline) break;
		if(throwsAlways) break;
		try {
			for(let t = base; t < end; t++) samples[t] = fn(t);
		} catch(_) {
			// Per-sample fallback; if the whole chunk throws, assume the
			// formula throws everywhere and skip the exception storm.
			let threw = 0;
			for(let t = base; t < end; t++) {
				let v;
				try {
					v = fn(t);
				} catch(_) {
					v = -1;
					threw++;
				}
				samples[t] = v;
			}
			if(threw === end - base) throwsAlways = true;
		}
	}
	for(let t = 0; t < count; t++) {
		samples[t] = samples[t] < 0 ? 0 : samples[t] / 127.5 - 1;
	}
	return samples;
}

const doc = JSON.parse(readFileSync(out, 'utf8'));
const tracks = loadAllTracks();
const run = limit > 0 ? tracks.slice(0, limit) : tracks;

const start = Date.now();
let grids = 0; let nulls = 0; let done = 0;
for(const track of run) {
	const sr = track.sampleRate || 8000;
	const snap = snapshotGlobals();
	let samples = null;
	try {
		samples = renderTrack(track.code, track.mode, sr);
	} finally {
		cleanupGlobals(snap);
	}
	let grid = null;
	if(samples) grid = computeBeatGridFromSamples(samples, sr);

	const key = track.hash || track.code;
	if(!doc.tracks[key]) {
		doc.tracks[key] = { track, verdict: { kind: 'UNKNOWN' } };
	}
	if(grid) {
		doc.tracks[key].beatGrid = {
			bpm: grid.bpm,
			periodSamples: grid.periodSamples,
			phaseSamples: grid.phaseSamples,
			confidence: grid.confidence
		};
		grids++;
	} else {
		delete doc.tracks[key].beatGrid;
		nulls++;
	}

	done++;
	if(done % 25 === 0 || done === run.length) {
		const elapsed = (Date.now() - start) / 1000;
		const eta = done > 0 ? elapsed / done * (run.length - done) : 0;
		stdout.write(`\r${ done }/${ run.length } `
			+ `(${ grids } grids, ${ nulls } null) `
			+ `elapsed ${ elapsed.toFixed(0) }s eta ${ eta.toFixed(0) }s   `);
	}
}
stdout.write('\n');

doc.meta.beatGridsAt = new Date().toISOString();
writeFileSync(out, JSON.stringify(doc));
stdout.write(`merged beat grids into ${ out }: ${ grids } grids / ${ nulls } null\n`);
