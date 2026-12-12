// Batch track analysis CLI — worker pool over the dedup'd corpus.
//
// Usage: node scripts/analyze-tracks.mjs [--tracks all|<bucket>]
//   [--track <hash>] [--out <path>] [--diff <path>] [--max-samples N]
//   [--workers N] [--timeout-ms N] [--limit N]
//   [--verdicts KIND,KIND] [--merge <path>]
//
// --verdicts re-runs only tracks whose verdict in --merge (or --diff)
// matches one of the comma-separated kinds. --merge merges the new
// results into the given file (new verdicts win) instead of writing
// the selected tracks alone.

import { readFileSync, writeFileSync } from 'node:fs';
import { loadAllTracks } from '../src/analysis/corpus.mjs';
import { resolveConfig, DEFAULT_CONFIG } from '../src/analysis/config.mjs';
import { runInWorker } from '../src/analysis/worker.mjs';

// v2: NaN (-1) counts as silence for endings and gaps (t%0 idioms
// now CUTOFF); v1 treated NaN as never-constant.
const ENGINE_VERSION = 2;

function parseArgs(argv) {
	const args = {
		tracks: 'all',
		track: null,
		out: 'analysis-results.json',
		diff: null,
		maxSamples: DEFAULT_CONFIG.maxSamples,
		workers: 4,
		timeoutMs: DEFAULT_CONFIG.timeoutMs,
		constantRunSec: DEFAULT_CONFIG.constantRunLimitSec,
		skip: 0,
		limit: Infinity,
		verdicts: null,
		merge: null,
		minRate: 0
	};
	for(let i = 0; i < argv.length; i++) {
		const k = argv[i];
		if(k === '--tracks') args.tracks = argv[++i];
		else if(k === '--track') args.track = argv[++i];
		else if(k === '--out') args.out = argv[++i];
		else if(k === '--diff') args.diff = argv[++i];
		else if(k === '--verdicts') args.verdicts = argv[++i].split(',');
		else if(k === '--merge') args.merge = argv[++i];
		else if(k === '--min-rate') args.minRate = Number(argv[++i]);
		else if(k === '--max-samples') args.maxSamples = Number(argv[++i]);
		else if(k === '--workers') args.workers = Number(argv[++i]);
		else if(k === '--timeout-ms') args.timeoutMs = Number(argv[++i]);
		else if(k === '--constant-run-sec') args.constantRunSec = Number(argv[++i]);
		else if(k === '--skip') args.skip = Number(argv[++i]);
		else if(k === '--limit') args.limit = Number(argv[++i]);
		else throw new Error(`unknown flag: ${ k }`);
	}
	return args;
}

/// Minimal verdict diff vs a previous results file (Task 8's
/// diffResults supersedes this for programmatic use).
function diffVerdicts(oldResults, newResults) {
	const changed = [];
	const added = [];
	const removed = [];
	const label = r => {
		const v = r.verdict;
		return v.kind === 'LOOP' ? `LOOP ${ v.periodSamples }` : v.kind;
	};
	for(const [id, r] of Object.entries(newResults.tracks)) {
		const old = oldResults.tracks[id];
		if(!old) added.push(id);
		else if(label(old) !== label(r)) changed.push({ trackId: id, from: label(old), to: label(r) });
	}
	for(const id of Object.keys(oldResults.tracks)) {
		if(!newResults.tracks[id]) removed.push(id);
	}
	return { changed, added, removed };
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const all = loadAllTracks();
	// Verdict filter source: the merge file, falling back to the diff
	// file (both hold a previous full run).
	const baseResults = args.merge || args.diff
		? JSON.parse(readFileSync(args.merge || args.diff, 'utf8')) : null;
	const selected = all.filter(t =>
		(args.track ? t.hash === args.track : true) &&
		(args.tracks === 'all' || t.bucket === args.tracks) &&
		((t.sampleRate || 8000) >= args.minRate) &&
		(!args.verdicts || (() => {
			const prev = baseResults && baseResults.tracks[t.hash];
			return prev && args.verdicts.includes(prev.verdict.kind);
		})())
	).slice(args.skip, args.skip + args.limit);
	console.error(`analyzing ${ selected.length } of ${ all.length } tracks ` +
		`(bucket ${ args.tracks }, ${ args.workers } workers)`);

	const results = {};
	let idx = 0;
	let done = 0;
	const totalWall = { ms: 0 };
	const startedAt = Date.now();
	const progress = () => {
		// Every 10 tracks: count, elapsed, ETA — the PI re-run takes
		// hours, so coarse logging is hard to follow.
		if(done % 10 === 0 && done > 0) {
			const elapsed = (Date.now() - startedAt) / 1000;
			const eta = elapsed / done * (selected.length - done);
			console.error(`progress: ${ done }/${ selected.length }  ` +
				`${ (elapsed / 60).toFixed(1) }m elapsed, ~${ (eta / 60).toFixed(1) }m left`);
		}
	};
	await Promise.all(Array.from({ length: args.workers }, async () => {
		while(idx < selected.length) {
			const track = selected[idx++];
			const config = resolveConfig(
				{
					maxSamples: args.maxSamples,
					timeoutMs: args.timeoutMs,
					constantRunLimitSec: args.constantRunSec
				},
				track.sampleRate
			);
			const r = await runInWorker(track, config);
			results[r.trackId] = r;
			totalWall.ms += r.wallClockMs;
			done++;
			progress();
		}
	}));

	const out = {
		meta: {
			generatedAt: new Date().toISOString(),
			engineVersion: ENGINE_VERSION,
			config: {
				maxSamples: args.maxSamples,
				timeoutMs: args.timeoutMs,
				constantRunLimitSec: args.constantRunSec,
				workers: args.workers
			}
		},
		tracks: args.merge
			? { ...baseResults.tracks, ...results }
			: results
	};
	writeFileSync(args.out, JSON.stringify(out));

	// --- report ---------------------------------------------------
	const dist = {};
	let errors = 0;
	for(const r of Object.values(out.tracks)) {
		dist[r.verdict.kind] = (dist[r.verdict.kind] || 0) + 1;
		if(r.verdict.kind === 'ERROR') errors++;
	}
	console.log(`total tracks: ${ Object.keys(out.tracks).length }`);
	console.log(`verdicts: ${ JSON.stringify(dist) }`);
	console.log(`errors: ${ errors }`);
	console.log(`total wall-clock: ${ (totalWall.ms / 1000).toFixed(1) }s`);

	const graded = Object.values(results)
		.filter(r => r.verdict.kind === 'LOOP' || r.verdict.kind === 'CUTOFF')
		.sort((a, b) => a.verdict.confidence - b.verdict.confidence)
		.slice(0, 10);
	console.log('\n10 lowest-confidence LOOP/CUTOFF tracks:');
	for(const r of graded) {
		const v = r.verdict;
		const p = v.periodSamples ?? v.endSample;
		console.log(`  ${ v.confidence }  ${ v.kind } ${ p }  ${ r.track.name } (${ r.track.author })`);
	}

	if(args.diff) {
		const old = JSON.parse(readFileSync(args.diff, 'utf8'));
		const d = diffVerdicts(old, out);
		console.log(`\ndiff vs ${ args.diff }:`);
		console.log(`  changed: ${ d.changed.length }` +
			`  added: ${ d.added.length }  removed: ${ d.removed.length }`);
		for(const c of d.changed.slice(0, 20)) {
			console.log(`  ~ ${ c.trackId }: ${ c.from } → ${ c.to }`);
		}
	}
}

main().catch(e => {
	console.error(e);
	process.exit(1);
});
