// Batch beat-grid pass v2 — beat-level grids via sample-exact loop +
// onset-support beats-per-loop (src/dance/beat-grid-v2.mjs), merged into
// analysis-results.json.
//
// Usage: node scripts/analyze-beat-grids-v2.mjs [--seconds 30] [--limit N]
//        [--only name-substring] [--out analysis-results.json]
//
// For each track: render ~30 s at the track's own rate, find the loop by
// waveform autocorrelation, fold the onset envelope modulo it, pick the
// beats-per-loop. Stored beatGrid is BEAT-level (bpm/period/phase describe
// the musical beat, not the loop) plus loopSamples/loopCorr/beatsPerLoop
// and the per-n support profile for offline threshold tuning.
//
// When v2 finds no trustworthy loop, the v1 autocorr grid is stored as
// fallback (or the grid is deleted, as in v1). Idempotent — re-runs
// overwrite each track's beatGrid.
//
// Corpus formulas run with globalThis in scope and some clobber globals —
// every track is wrapped in snapshotGlobals/cleanupGlobals like the full
// analysis. Render cost is bounded per track.

import { readFileSync, writeFileSync } from 'node:fs';
import { loadAllTracks } from '../src/analysis/corpus.mjs';
import { compileFormula, snapshotGlobals, cleanupGlobals } from '../src/analysis/eval.mjs';
import { computeBeatGridFromSamples } from '../src/dance/beat-grid.mjs';
import { computeBeatGridV2 } from '../src/dance/beat-grid-v2.mjs';

// Capture stdout before any formula can touch globalThis.
const { stdout } = process;

const args = process.argv.slice(2);
function argValue(name, fallback) {
	const i = args.indexOf(name);
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const seconds = parseFloat(argValue('--seconds', '30'));
const limit = parseInt(argValue('--limit', '0'), 10);
const only = argValue('--only', '');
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
const run = tracks
	.filter(t => !only || (t.name || '').includes(only))
	.slice(0, limit > 0 ? limit : Infinity);

const start = Date.now();
let v2 = 0; let v1 = 0; let nulls = 0; let done = 0;
for(const track of run) {
	const sr = track.sampleRate || 8000;
	const snap = snapshotGlobals();
	let samples = null;
	try {
		samples = renderTrack(track.code, track.mode, sr);
	} finally {
		cleanupGlobals(snap);
	}

	let grid = null; let kind = 'null';
	if(samples) grid = computeBeatGridV2(samples, sr);
	if(grid) {
		kind = 'v2';
	} else if(samples) {
		grid = computeBeatGridFromSamples(samples, sr);
		kind = grid ? 'v1' : 'null';
	}

	const key = track.hash || track.code;
	if(!doc.tracks[key]) {
		doc.tracks[key] = { track, verdict: { kind: 'UNKNOWN' } };
	}
	if(grid) {
		const g = {
			bpm: grid.bpm,
			periodSamples: grid.periodSamples,
			phaseSamples: grid.phaseSamples,
			confidence: grid.confidence
		};
		if(kind === 'v2') {
			g.beatsPerLoop = grid.beatsPerLoop;
			g.loopSamples = grid.loopSamples;
			g.loopCorr = +grid.loopCorr.toFixed(3);
			g.support = grid.support;
		}
		doc.tracks[key].beatGrid = g;
		if(kind === 'v2') v2++; else v1++;
	} else {
		delete doc.tracks[key].beatGrid;
		nulls++;
	}

	done++;
	if(done % 25 === 0 || done === run.length) {
		const elapsed = (Date.now() - start) / 1000;
		const eta = done > 0 ? elapsed / done * (run.length - done) : 0;
		stdout.write(`\r${ done }/${ run.length } `
			+ `(${ v2 } v2, ${ v1 } v1-fallback, ${ nulls } null) `
			+ `elapsed ${ elapsed.toFixed(0) }s eta ${ eta.toFixed(0) }s   `);
	}
}
stdout.write('\n');

doc.meta.beatGridsV2At = new Date().toISOString();
writeFileSync(out, JSON.stringify(doc));
stdout.write(`merged beat grids into ${ out }: `
	+ `${ v2 } v2 / ${ v1 } v1-fallback / ${ nulls } null\n`);
