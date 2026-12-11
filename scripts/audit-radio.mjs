#!/usr/bin/env node
// Audit the radio module's playback logic. Pure-JS unit tests over the
// Radio class — exercises rating mutation, mode toggles, sequential
// next/prev (always wraps now — no Repeat button), weighted shuffle,
// lock-to-favorites, the orthogonal rating model edge cases (👎 + ⭐),
// and the universe-provider injection used to plug in the composer's
// existing library as the track source.
//
// Usage: node scripts/audit-radio.mjs
// Exit 0 on all-pass, 1 if any assertion fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const RADIO_PATH = resolve(__dirname, '../src/radio.mjs');

// --- stub the browser globals radio.mjs touches ---------------------

const storage = new Map();
globalThis.localStorage = {
	getItem(k) { return storage.has(k) ? storage.get(k) : null; },
	setItem(k, v) { storage.set(k, String(v)); },
	removeItem(k) { storage.delete(k); },
	clear() { storage.clear(); },
};

const { Radio, trackKey } = await import(RADIO_PATH);

// Synthetic 6-track universe (composer-library shape — has hash, code,
// description, author, mode, sampleRate).
function makeTracks() {
	return [
		{ hash: 'A', code: 'cA', author: 'a1', description: 'alpha',   mode: 'Bytebeat', sampleRate: 8000 },
		{ hash: 'B', code: 'cB', author: 'a2', description: 'bravo',   mode: 'Bytebeat', sampleRate: 8000 },
		{ hash: 'C', code: 'cC', author: 'a3', description: 'charlie', mode: 'Bytebeat', sampleRate: 8000 },
		{ hash: 'D', code: 'cD', author: 'a4', description: 'delta',   mode: 'Bytebeat', sampleRate: 8000 },
		{ hash: 'E', code: 'cE', author: 'a5', description: 'echo',    mode: 'Bytebeat', sampleRate: 8000 },
		{ hash: 'F', code: 'cF', author: 'a6', description: 'foxtrot', mode: 'Bytebeat', sampleRate: 8000 },
	];
}

// --- tiny test framework -------------------------------------------

let pass = 0, fail = 0;
const failures = [];
const queue = [];
function test(name, fn) { queue.push({ name, fn }); }
async function runAll() {
	for(const { name, fn } of queue) {
		storage.clear();
		try {
			const tracks = makeTracks();
			const r = new Radio();
			r.setUniverseProvider(() => tracks);
			await fn(r, tracks);
			pass++;
			console.log(`✓ ${ name }`);
		} catch(e) {
			fail++;
			failures.push({ name, error: e.message });
			console.log(`✗ ${ name }`);
			console.log(`  ${ e.message }`);
		}
	}
}

function eq(a, b, msg) {
	if(a !== b) throw new Error(`${ msg || 'eq' }: expected ${ JSON.stringify(b) }, got ${ JSON.stringify(a) }`);
}
function deepEq(a, b, msg) {
	const sa = JSON.stringify(a), sb = JSON.stringify(b);
	if(sa !== sb) throw new Error(`${ msg || 'deepEq' }: expected ${ sb }, got ${ sa }`);
}
function ok(v, msg) {
	if(!v) throw new Error(msg || 'expected truthy');
}

// --- trackKey helper -----------------------------------------------

test('trackKey prefers hash', async () => {
	eq(trackKey({ hash: 'X', code: 'q' }), 'X');
});
test('trackKey falls back to code if no hash', async () => {
	eq(trackKey({ code: 'q' }), 'q');
});

// --- ratings -------------------------------------------------------

test('initial rating is unset', async (r, t) => {
	deepEq(r.getRating(trackKey(t[0])), { rating: null, favorite: false });
});

test('setRating up then down replaces', async (r, t) => {
	r.setRating(t[0], 'up');
	eq(r.getRating('A').rating, 'up');
	r.setRating(t[0], 'down');
	eq(r.getRating('A').rating, 'down');
});

test('setRating to same value toggles off', async (r, t) => {
	r.setRating(t[0], 'up');
	r.setRating(t[0], 'up');
	eq(r.getRating('A').rating, null);
});

test('toggleFavorite is independent of thumbs', async (r, t) => {
	r.setRating(t[0], 'down');
	r.toggleFavorite(t[0]);
	const v = r.ratings.get('A');
	eq(v.rating, 'down');
	eq(v.favorite, true);
	r.toggleFavorite(t[0]);
	eq(r.ratings.get('A').favorite, false);
});

test('ratings persist via localStorage WITH metadata', async (r, t) => {
	r.setRating(t[1], 'up');
	r.toggleFavorite(t[2]);
	// Fresh radio, same storage
	const r2 = new Radio();
	r2.setUniverseProvider(() => []); // empty universe — favorites should still work
	eq(r2.getRating('B').rating, 'up');
	eq(r2.getRating('C').favorite, true);
	const favs = r2.getFavoriteTracks();
	eq(favs.length, 1);
	eq(favs[0].hash, 'C');
	eq(favs[0].description, 'charlie', 'metadata persisted alongside the rating');
});

// --- active list / pool --------------------------------------------

test('active list excludes 👎 when lock-favorites is OFF', async (r, t) => {
	r.setRating(t[1], 'down');
	r.setRating(t[3], 'down');
	const active = r.getActiveList();
	eq(active.length, 4);
	ok(!active.some(x => x.hash === 'B'));
	ok(!active.some(x => x.hash === 'D'));
});

test('active list is favorites only when lock-favorites ON', async (r, t) => {
	r.toggleFavorite(t[0]);
	r.toggleFavorite(t[2]);
	r.toggleFavorite(t[4]);
	r.setMode('lockFavorites', true);
	const active = r.getActiveList();
	eq(active.length, 3);
	deepEq(active.map(x => x.hash).sort(), ['A', 'C', 'E']);
});

test('lock-favorites IGNORES thumbs ratings', async (r, t) => {
	r.toggleFavorite(t[0]);
	r.toggleFavorite(t[1]);
	r.setRating(t[0], 'down'); // 👎 + ⭐ — should still play when locked
	r.setMode('lockFavorites', true);
	const active = r.getActiveList();
	eq(active.length, 2);
	ok(active.some(x => x.hash === 'A'),
		'a thumbs-down favorite must still appear when locked');
});

// --- sequential next/prev ------------------------------------------

test('sequential next walks the list in order', async (r, t) => {
	r.setCurrent(t[0]);
	eq(r.next().hash, 'B');
	eq(r.next().hash, 'C');
});

test('sequential next wraps end-to-start (no Repeat button)', async (r, t) => {
	r.setCurrent(t[t.length - 1]); // last track
	eq(r.next().hash, 'A', 'wrap should happen by default since Repeat is gone');
});

test('sequential previous walks back', async (r, t) => {
	r.setCurrent(t[2]); // C
	eq(r.previous().hash, 'B');
	eq(r.previous().hash, 'A');
});

test('sequential previous wraps start-to-end', async (r, t) => {
	r.setCurrent(t[0]);
	eq(r.previous().hash, 'F');
});

test('sequential skips 👎 tracks (when not locked)', async (r, t) => {
	r.setRating(t[1], 'down');
	r.setRating(t[2], 'down');
	r.setCurrent(t[0]); // A
	eq(r.next().hash, 'D', 'should skip past B and C');
});

// --- shuffle -------------------------------------------------------

test('shuffle picks from the active pool only', async (r, t) => {
	r.setRating(t[1], 'down');
	r.setRating(t[3], 'down');
	r.setMode('shuffle', true);
	for(let i = 0; i < 100; i++) {
		const pick = r.next();
		ok(pick !== null && pick.hash !== 'B' && pick.hash !== 'D');
	}
});

test('shuffle prev/next is symmetric (Spotify-style queue)', async (r, t) => {
	r.setMode('shuffle', true);
	r.setCurrent(t[0]);
	const fwd = [r.next(), r.next(), r.next()];
	// previous should walk back through the EXACT same sequence we
	// just went forward — same tracks at same positions, no fresh
	// random picks.
	eq(r.previous().hash, fwd[1].hash, 'prev returns the previously-visited track');
	eq(r.previous().hash, fwd[0].hash);
});

test('shuffle going forward AGAIN visits the same sequence', async (r, t) => {
	r.setMode('shuffle', true);
	r.setCurrent(t[0]);
	const fwd = [r.next(), r.next(), r.next()];
	// Walk all the way back, then forward — same tracks each time.
	r.previous(); r.previous(); r.previous();
	eq(r.next().hash, fwd[0].hash, 'shuffle queue is stable across direction changes');
	eq(r.next().hash, fwd[1].hash);
	eq(r.next().hash, fwd[2].hash);
});

test('shuffle weight: 👍 is ~3× more likely than unrated', async (r, t) => {
	r.setRating(t[0], 'up');
	r.setMode('shuffle', true);
	const N = 8000;
	let countA = 0;
	for(let i = 0; i < N; i++) {
		if(r.next().hash === 'A') countA++;
	}
	const pA = countA / N;
	ok(pA > 0.32 && pA < 0.43,
		`weighted shuffle: expected P(A) ~ 0.375, got ${ pA.toFixed(3) }`);
});

test('curate mode: 👍 plays 1× — even shuffle', async (r, t) => {
	r.setRating(t[0], 'up');
	r.setMode('curate', true);
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, t.length, 'queue is flat — no 3× duplication');
	const counts = new Map(t.map(x => [x.hash, 0]));
	for(let i = 0; i < r.shuffledQueue.length; i++) {
		const h = r.next().hash;
		counts.set(h, counts.get(h) + 1);
	}
	for(const x of t) eq(counts.get(x.hash), 1, `${ x.hash } plays exactly once`);
	// phase 2: curate + lock-favorites → uniform among favorites only
	r.toggleFavorite(t[1]);
	r.toggleFavorite(t[3]);
	r.setMode('lockFavorites', true);
	eq(r.shuffledQueue.length, 2, 'favorites-only pool stays flat');
});

test('toggling curate rebuilds the running shuffle queue', async (r, t) => {
	r.setRating(t[0], 'up');
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, t.length + 2, 'weighted queue: 👍 duplicated 3×');
	r.setMode('curate', true);
	eq(r.shuffledQueue.length, t.length, 'curate ON rebuilds flat');
	r.setMode('curate', false);
	eq(r.shuffledQueue.length, t.length + 2, 'curate OFF restores weighting');
	r.setMode('shuffle', false);
	r.setMode('curate', true);
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, t.length, 'flat after re-enable following an OFF-state flip');
});

test('curate persists; legacy modes JSON loads weighted', async r => {
	r.setMode('curate', true);
	const r2 = new Radio();
	eq(r2.modes.curate, true, 'curate survives a reload');
	storage.set('coderadio.modes', JSON.stringify({ shuffle: true, lockFavorites: false }));
	const r3 = new Radio();
	eq(r3.modes.curate, false, 'legacy JSON without curate → weighted default');
	eq(r3.modes.shuffle, true);
});

test('lock-favorites + shuffle stays in favorites', async (r, t) => {
	r.toggleFavorite(t[1]);
	r.toggleFavorite(t[3]);
	r.setMode('lockFavorites', true);
	r.setMode('shuffle', true);
	for(let i = 0; i < 50; i++) {
		const pick = r.next();
		ok(pick !== null && (pick.hash === 'B' || pick.hash === 'D'));
	}
});

// --- cursor sync ---------------------------------------------------

test('clicking a track updates the cursor', async (r, t) => {
	r.setCurrent(t[3]); // D
	eq(r.next().hash, 'E');
});

test('setCurrent persists last-played across reloads', async (r, t) => {
	r.setCurrent(t[2]); // C
	const tracks = makeTracks();
	const r2 = new Radio();
	r2.setUniverseProvider(() => tracks);
	r2.restoreLastTrack();
	eq(r2.currentTrack?.hash, 'C');
});

// --- modes persistence ---------------------------------------------

test('modes persist across reloads (repeat field is dropped)', async (r) => {
	r.setMode('shuffle', true);
	r.setMode('lockFavorites', true);
	const r2 = new Radio();
	r2.setUniverseProvider(() => []);
	eq(r2.modes.shuffle, true);
	eq(r2.modes.lockFavorites, true);
	eq(r2.modes.repeat, undefined, 'repeat should not be persisted');
});

test('legacy repeat=true in storage is ignored', async () => {
	storage.set('coderadio.modes', JSON.stringify({ shuffle: false, lockFavorites: false, repeat: true }));
	const r = new Radio();
	r.setUniverseProvider(() => []);
	eq(r.modes.repeat, undefined, 'old repeat flag should be dropped');
});

// --- edge cases ----------------------------------------------------

test('next returns null when active list is empty', async (r, t) => {
	for(const x of t) r.setRating(x, 'down');
	eq(r.next(), null);
});

test('lock-favorites with zero favorites: next returns null', async (r) => {
	r.setMode('lockFavorites', true);
	eq(r.next(), null);
});

test('empty universe: getFavoriteTracks still works (metadata persisted)', async (r, t) => {
	r.toggleFavorite(t[0]);
	r.toggleFavorite(t[4]);
	// Simulate library being unloaded — favorites should still render
	r.setUniverseProvider(() => []);
	const favs = r.getFavoriteTracks();
	eq(favs.length, 2);
	deepEq(favs.map(x => x.hash).sort(), ['A', 'E']);
});

// --- track-type filter ---------------------------------------------

// Mixed-type universe: 3 Bytebeat, 2 Floatbeat, 1 Funcbeat.
function makeMixedTracks() {
	return [
		{ hash: 'A', code: 'cA', author: 'a1', description: 'alpha', mode: 'Bytebeat', sampleRate: 8000 },
		{ hash: 'B', code: 'cB', author: 'a2', description: 'bravo', mode: 'Bytebeat', sampleRate: 8000 },
		{ hash: 'C', code: 'cC', author: 'a3', description: 'charlie', mode: 'Bytebeat', sampleRate: 8000 },
		{ hash: 'D', code: 'cD', author: 'a4', description: 'delta', mode: 'Floatbeat', sampleRate: 8000 },
		{ hash: 'E', code: 'cE', author: 'a5', description: 'echo', mode: 'Floatbeat', sampleRate: 8000 },
		{ hash: 'F', code: 'cF', author: 'a6', description: 'foxtrot', mode: 'Funcbeat', sampleRate: 8000 }
	];
}

test('types default: only Bytebeat enabled; shuffle queue filtered', async r => {
	eq(r.types.Bytebeat, true);
	eq(r.types['Signed Bytebeat'], false);
	eq(r.types.Floatbeat, false);
	eq(r.types.Funcbeat, false);
	r.setUniverseProvider(makeMixedTracks);
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, 3);
	deepEq([...new Set(r.shuffledQueue.map(t => t.mode))], ['Bytebeat']);
});

test('setTypeEnabled toggles + rebuilds queue while shuffle ON', async r => {
	const events = [];
	r.subscribe(ev => { if(ev.type === 'types') events.push(ev); });
	r.setUniverseProvider(makeMixedTracks);
	r.setMode('shuffle', true);
	eq(r.setTypeEnabled('Floatbeat', true), true);
	deepEq([...new Set(r.shuffledQueue.map(t => t.mode))].sort(), ['Bytebeat', 'Floatbeat']);
	eq(r.shuffledQueue.some(t => t.mode === 'Funcbeat'), false);
	eq(r.setTypeEnabled('Floatbeat', false), true);
	deepEq([...new Set(r.shuffledQueue.map(t => t.mode))], ['Bytebeat']);
	eq(events.length, 2);
	deepEq(events[0], { type: 'types', trackType: 'Floatbeat', value: true });
	deepEq(events[1], { type: 'types', trackType: 'Floatbeat', value: false });
});

test('last enabled type cannot be disabled', async r => {
	eq(r.setTypeEnabled('Bytebeat', false), false);
	eq(r.types.Bytebeat, true);
	eq(r.setTypeEnabled('Floatbeat', true), true);
	eq(r.setTypeEnabled('Bytebeat', false), true);
	eq(r.types.Bytebeat, false);
	eq(r.setTypeEnabled('Floatbeat', false), false);
	eq(r.types.Floatbeat, true);
});

test('types persist; legacy partial JSON falls back to defaults', async () => {
	storage.set('coderadio.types', '{"Bytebeat":false,"Floatbeat":true}');
	const r2 = new Radio();
	eq(r2.types.Bytebeat, false);
	eq(r2.types.Floatbeat, true);
	eq(r2.types['Signed Bytebeat'], false);
	eq(r2.types.Funcbeat, false);
	r2.setTypeEnabled('Funcbeat', true);
	const saved = JSON.parse(localStorage.getItem('coderadio.types'));
	deepEq(saved, { Bytebeat: false, 'Signed Bytebeat': false, Floatbeat: true, Funcbeat: true });
});

test('untyped track counts as Bytebeat', async r => {
	const tracks = [
		{ hash: 'A', code: 'cA', author: 'a1', description: 'alpha', sampleRate: 8000 },
		{ hash: 'D', code: 'cD', author: 'a4', description: 'delta', mode: 'Floatbeat', sampleRate: 8000 }
	];
	r.setUniverseProvider(() => tracks);
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, 1);
	eq(r.shuffledQueue[0].hash, 'A');
	// Bytebeat alone can't be disabled (last-type guard) — enable
	// Floatbeat first, then disabling Bytebeat drops the untyped track.
	r.setTypeEnabled('Floatbeat', true);
	r.setTypeEnabled('Bytebeat', false);
	deepEq(r.shuffledQueue.map(t => t.hash), ['D']);
});

test('type filter does not touch sequential next()', async r => {
	r.setUniverseProvider(makeMixedTracks);
	// Walk the whole pool sequentially with Floatbeat disabled.
	const seen = new Set();
	for(let i = 0; i < 6; i++) seen.add(r.next().hash);
	deepEq([...seen].sort(), ['A', 'B', 'C', 'D', 'E', 'F']);
});

test('lock-favorites composes with type filter', async r => {
	r.setUniverseProvider(makeMixedTracks);
	r.setRating({ hash: 'D', code: 'cD', mode: 'Floatbeat' }, 'up');
	r.toggleFavorite({ hash: 'D', code: 'cD', mode: 'Floatbeat' });
	r.setMode('lockFavorites', true);
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, 0);
	r.setTypeEnabled('Floatbeat', true);
	// 👍 weighting triples the single favorite — dedup to assert content.
	deepEq([...new Set(r.shuffledQueue.map(t => t.hash))], ['D']);
});

// --- analysis data ---------------------------------------------------

const { ANALYSIS_DATA, getAnalysis } = await import(resolve(__dirname, '../src/analysis-data.mjs'));

test('analysis data covers the full corpus', () => {
	ok(Object.keys(ANALYSIS_DATA).length > 1800, `only ${ Object.keys(ANALYSIS_DATA).length } entries`);
});
test('every entry has a valid kind', () => {
	for(const v of Object.values(ANALYSIS_DATA)) {
		ok(['loop', 'cutoff', 'pi'].includes(v.k), `bad kind ${ v.k }`);
	}
});
test('loop entries carry periodSamples, cutoff entries carry endSample', () => {
	for(const v of Object.values(ANALYSIS_DATA)) {
		if(v.k === 'loop') ok(v.p > 0, 'loop without period');
		if(v.k === 'cutoff') ok(v.e > 0, 'cutoff without endSample');
	}
});
test('getAnalysis normalizes and returns null for unknown tracks', () => {
	const known = getAnalysis({ hash: Object.keys(ANALYSIS_DATA)[0] });
	ok(known && ['loop', 'cutoff', 'pi'].includes(known.kind), 'no normalized kind');
	eq(getAnalysis({ hash: 'nope' }), null, 'unknown hash should be null');
	eq(getAnalysis(null), null, 'null track should be null');
});

// --- advance / trim math ---------------------------------------------

const { formatDuration, badgeFor, effectiveEndSamples, computePlayMs, trimJump }
	= await import(resolve(__dirname, '../src/radio-advance.mjs'));

// Spec defaults: loops 3, trim on, skip 1 s, cap 120 s, infinite limit 1 h.
const SETTINGS = {
	loopsBeforeAdvance: 3,
	trimSilence: true,
	skipSilenceSec: 1,
	maxLoopSec: 120,
	infiniteLimitSec: 3600
};

test('formatDuration: ms, sub-10s and long forms', () => {
	eq(formatDuration(4000, 8000), '500ms');
	eq(formatDuration(8000 * 2, 8000), '2s');
	eq(formatDuration(8000 * 4.5, 8000), '4.5s');
	eq(formatDuration(8000 * 165, 8000), '2:45');
});
test('badgeFor: loop, cutoff, pi, unknown, silence tail', () => {
	eq(badgeFor({ kind: 'loop', periodSamples: 8000 * 12, silenceGapSamples: 0 }, 8000).text, '⟳ 0:12');
	eq(badgeFor({ kind: 'cutoff', endSample: 8000 * 201 }, 8000).text, '3:21');
	eq(badgeFor(null, 8000).text, '∞');
	ok(badgeFor({ kind: 'loop', periodSamples: 8000, silenceGapSamples: 8000 * 18 }, 8000)
		.title.includes('18s silence'));
	eq(badgeFor({ kind: 'loop', periodSamples: 8000, silenceGapSamples: 8000 * 0.4 }, 8000)
		.title.includes('0.4s silence'), true);
});
test('unknown track treated as infinite', () => {
	eq(computePlayMs(null, SETTINGS, 8000), SETTINGS.infiniteLimitSec * 1000);
});
test('loop over cap plays once', () => {
	const info = { kind: 'loop', periodSamples: 8000 * 200, silenceGapSamples: 0 };
	eq(computePlayMs(info, { ...SETTINGS, maxLoopSec: 120 }, 8000), 200 * 1000);
});
test('loops before advancing multiplies trimmed period', () => {
	const info = { kind: 'loop', periodSamples: 8000 * 10, silenceGapSamples: 8000 * 2 };
	// trim on, skip 1s: effective period = (10 - 2 + 1) = 9s; 3 loops = 27s
	eq(computePlayMs(info, { ...SETTINGS, trimSilence: true, skipSilenceSec: 1 }, 8000), 27000);
});
test('cutoff plays to end + skip', () => {
	const info = { kind: 'cutoff', endSample: 8000 * 30 };
	eq(computePlayMs(info, { ...SETTINGS, skipSilenceSec: 1 }, 8000), 31000);
});
test('trim clamped to positive end', () => {
	const info = { kind: 'loop', periodSamples: 8000, silenceGapSamples: 8000 };
	ok(effectiveEndSamples(info, { skipSilenceSec: 1 }, 8000) > 0);
});
test('trimJump: phase math for per-cycle silence skips', () => {
	// P = 10s, C = 9s (1s tail skipped + 1s skip-into-silence... here C=9)
	const P = 8000 * 10, C = 8000 * 9;
	eq(trimJump(0, P, C).delaySamples, C);
	eq(trimJump(0, P, C).jumpTo, 0);
	eq(trimJump(C - 1, P, C).delaySamples, 1);
	// inside the skipped zone → jump now, back to the pass start
	eq(trimJump(C + 5, P, C).delaySamples, 0);
	eq(trimJump(C + 5, P, C).jumpTo, 0);
	// second pass: jump lands on the P-grid
	eq(trimJump(P + 5, P, C).delaySamples, C - 5);
	eq(trimJump(P + 5, P, C).jumpTo, P);
	eq(trimJump(P + C + 3, P, C).jumpTo, P);
	// negative t (shouldn't happen, but stay sane)
	eq(trimJump(-1, P, C).delaySamples, 0);
	eq(trimJump(-1, P, C).jumpTo, -P);
});

// --- skip-infinite pool filter ----------------------------------------

test('skipInfinite filters pi/unknown from the shuffle queue', () => {
	const loopHash = Object.keys(ANALYSIS_DATA).find(k => ANALYSIS_DATA[k].k === 'loop');
	const piHash = Object.keys(ANALYSIS_DATA).find(k => ANALYSIS_DATA[k].k === 'pi');
	const r = new Radio();
	r.setUniverseProvider(() => [{ hash: loopHash, mode: 'Bytebeat' }, { hash: piHash, mode: 'Bytebeat' }]);
	r.setMode('shuffle', true);
	r.setSkipInfinite(true);
	const keys = r.shuffledQueue.map(t => t.hash);
	ok(!keys.includes(piHash), 'pi track leaked into shuffle queue');
	ok(keys.includes(loopHash), 'loop track missing from queue');
});
test('lockFavorites bypasses skipInfinite', () => {
	const piHash = Object.keys(ANALYSIS_DATA).find(k => ANALYSIS_DATA[k].k === 'pi');
	const r = new Radio();
	r.setUniverseProvider(() => [{ hash: piHash, mode: 'Bytebeat' }]);
	r.toggleFavorite({ hash: piHash });
	r.setMode('shuffle', true);
	r.setMode('lockFavorites', true);
	r.setSkipInfinite(true);
	ok(r.shuffledQueue.some(t => t.hash === piHash), 'favorite pi track dropped despite lock');
});
test('skipInfinite rejected when pool would empty', () => {
	const piHash = Object.keys(ANALYSIS_DATA).find(k => ANALYSIS_DATA[k].k === 'pi');
	const r = new Radio();
	r.setUniverseProvider(() => [{ hash: piHash, mode: 'Bytebeat' }]);
	r.setMode('shuffle', true);
	eq(r.setSkipInfinite(true), false, 'should reject');
	eq(r.skipInfinite, false, 'state must not change');
});

// --- report --------------------------------------------------------

await runAll();

console.log('\n──────────────────────');
console.log(`pass: ${ pass }   fail: ${ fail }   total: ${ pass + fail }`);
if(fail > 0) {
	console.log('\nFailures:');
	for(const f of failures) console.log(`  ${ f.name }: ${ f.error }`);
	process.exit(1);
}
