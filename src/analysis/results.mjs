// Analysis results store — load/save the results JSON and diff two
// result documents. Diff compares verdict kinds (+ LOOP periods) and
// ignores wallClockMs and meta.

import { readFileSync, writeFileSync } from 'node:fs';

export function loadResults(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

export function saveResults(path, results) {
	writeFileSync(path, JSON.stringify(results));
}

/// Verdict label: kind, plus the period for LOOP (the interesting part
/// when a period changes between engine runs).
function label(r) {
	const v = r.verdict;
	return v.kind === 'LOOP' ? `LOOP ${ v.periodSamples }` : v.kind;
}

export function diffResults(oldResults, newResults) {
	const changed = [];
	const added = [];
	const removed = [];
	const oldTracks = oldResults.tracks || {};
	const newTracks = newResults.tracks || {};
	for(const [id, r] of Object.entries(newTracks)) {
		const old = oldTracks[id];
		if(!old) added.push(id);
		else if(label(old) !== label(r)) changed.push({ trackId: id, from: label(old), to: label(r) });
	}
	for(const id of Object.keys(oldTracks)) {
		if(!newTracks[id]) removed.push(id);
	}
	const summary = `${ changed.length } changed, ${ added.length } added, ${ removed.length } removed`;
	return { changed, added, removed, summary };
}
