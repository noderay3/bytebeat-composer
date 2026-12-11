// Bytebeat radio core — manages per-track ratings + favorites + shuffle
// state, plus the next/previous queue logic. Pure logic; no DOM.
//
// IMPORTANT — this is the v2 design (after user feedback 2026-06-14):
//
// The radio does NOT own a hardcoded curated library anymore. Tracks come
// from the composer's existing library (the upstream Library class loads
// data/library/*.gz on demand) — we hook in via a `universeProvider`
// callback. The radio is just rating + state + queue logic; the source of
// truth for "what tracks exist" stays in the composer.
//
// Ratings + favorites are persisted to localStorage. Each rated/favorited
// track stores its FULL metadata alongside the rating, so the Favorites
// section renders correctly even before the composer has loaded its
// libraries (which it lazy-loads on user click).
//
// Spec (decisions locked on Trello card #36):
// - Rating model is ORTHOGONAL: rating ∈ {null,'up','down'} and favorite
//   ∈ {true,false} are independent per track.
// - 👎 thumbs down: excluded from the active pool when lock-favorites is
//   OFF. (No effect when lock-favorites is ON — only the favorites list
//   plays in that mode.)
// - 👍 thumbs up: weighted 3× more likely in shuffle (when
//   lock-favorites is OFF).
// - 🧑‍🍳 curate mode: when ON, the 👍 3× weighting is disabled (even shuffle).
// - ⭐ favorite: track appears in the favorites list. When
//   lock-favorites is ON, only favorited tracks play in their saved
//   order; thumbs ratings are ignored entirely.
// - Sequential cursor moves on user track-click + next/prev. Next at end
//   of list wraps back to the start (no repeat button per user request —
//   keep behavior simple since there's no auto-advance).
// - Shuffle weighted-random from the active pool; previous walks back
//   through a ring-buffer history.

import { getAnalysis } from './analysis-data.mjs';

const STORAGE_RATINGS = 'coderadio.ratings';
const STORAGE_MODES   = 'coderadio.modes';
const STORAGE_TYPES   = 'coderadio.types';
const STORAGE_LAST    = 'coderadio.lastTrack';
const STORAGE_SKIP_INF = 'coderadio.skipInfinite';

const SHUFFLE_WEIGHT_UP = 3;

/// Track types the radio can filter its shuffle pool by. Display order.
export const TRACK_TYPES = ['Bytebeat', 'Signed Bytebeat', 'Floatbeat', 'Funcbeat'];

/// Boot/default state: only classic Bytebeat plays until the user opts in.
const DEFAULT_TYPES = {
	Bytebeat: true,
	'Signed Bytebeat': false,
	Floatbeat: false,
	Funcbeat: false
};

/// trackKey(track) — the canonical identifier used by the rating store.
/// Prefer the composer's stable `hash` if present; fall back to the code
/// itself (only happens for our older curated-JSON entries which lacked
/// hashes — kept so legacy persisted ratings keep working).
export function trackKey(track) {
	if(!track) return null;
	return track.hash || track.code || null;
}

export class Radio {
	constructor() {
		this.ratings = new Map(); // key → { rating, favorite, track (metadata) }
		this.modes = { shuffle: false, lockFavorites: false, curate: false };
		// Which track types the shuffle pool draws from (see TRACK_TYPES).
		this.types = { ...DEFAULT_TYPES };
		this.cursor = 0;
		// Shuffle queue — generated once when shuffle mode is enabled
		// (or when the active pool changes via lock-favorites). prev/next
		// walk this queue like sequential, so going back-and-forth is
		// fully symmetric — the same track always lives at the same
		// index until the queue is regenerated. Weighted by duplicating
		// thumbs-up tracks SHUFFLE_WEIGHT_UP times in the queue before
		// the Fisher-Yates pass.
		this.shuffledQueue = [];
		this.shuffledIndex = 0;
		// Skip infinite/unknown tracks in the shuffle pool (Radio Mode
		// setting) — the pool then draws from verified loops + cutoffs.
		this.skipInfinite = false;
		this.currentTrack = null;
		this._listeners = new Set();
		this._universeProvider = () => [];
		this._loadRatings();
		this._loadModes();
		this._loadTypes();
		this._loadSkipInfinite();
	}

	/// Plug in a function that returns the array of all currently-known
	/// tracks. Called every time the active list is computed, so it
	/// reflects whatever the composer has loaded. Pure dependency-injection
	/// so we don't have to know anything about Library here.
	setUniverseProvider(fn) {
		this._universeProvider = typeof fn === 'function' ? fn : () => [];
		this._emit({ type: 'universe-changed' });
	}

	/// Restore the last-played track if we have one. Called by index.mjs
	/// after the universe provider is wired so we can look up the track.
	restoreLastTrack() {
		const lastKey = this._loadLastTrackKey();
		if(!lastKey) return;
		const universe = this._universeProvider();
		const idx = universe.findIndex(t => trackKey(t) === lastKey);
		if(idx >= 0) {
			this.currentTrack = universe[idx];
			const active = this.getActiveList();
			const ai = active.findIndex(t => trackKey(t) === lastKey);
			this.cursor = Math.max(0, ai);
		}
	}

	// --- listeners ----------------------------------------------------

	subscribe(fn) {
		this._listeners.add(fn);
		return () => this._listeners.delete(fn);
	}
	_emit(ev) {
		for(const fn of this._listeners) {
			try { fn(ev); } catch(e) { console.error('radio listener:', e); }
		}
	}

	// --- ratings ------------------------------------------------------

	getRating(key) {
		return this.ratings.get(key) || { rating: null, favorite: false };
	}

	/// Apply a thumbs rating to a track. Passing the SAME rating clears it
	/// (button is a toggle). `track` must include all metadata so the
	/// rating store can persist enough info to render the favorites list
	/// even when the underlying library hasn't been loaded.
	setRating(track, rating) {
		const key = trackKey(track);
		if(!key) return;
		const cur = this.getRating(key);
		const next = {
			...cur,
			rating: cur.rating === rating ? null : rating,
			track: this._slimTrack(track),
		};
		this._writeRating(key, next);
		this._emit({ type: 'rating', key, track });
	}

	toggleFavorite(track) {
		const key = trackKey(track);
		if(!key) return;
		const cur = this.getRating(key);
		const next = {
			...cur,
			favorite: !cur.favorite,
			track: this._slimTrack(track),
		};
		this._writeRating(key, next);
		this._emit({ type: 'rating', key, track });
	}

	_writeRating(key, value) {
		if(value.rating === null && !value.favorite) {
			this.ratings.delete(key);
		} else {
			this.ratings.set(key, value);
		}
		this._saveRatings();
	}

	/// Strip the track down to the fields the rating store needs to play
	/// it back later — keeps localStorage compact for big libraries.
	/// codeFile / codeType are preserved for file-based library entries
	/// (the upstream library stores big tracks in data/songs/<type>/<hash>.js
	/// rather than inline).
	_slimTrack(track) {
		if(!track) return null;
		return {
			hash:        track.hash || null,
			code:        track.code || '',
			codeFile:    track.codeFile || null,
			codeType:    track.codeType || null,
			author:      track.author || '',
			description: track.description || track.name || '',
			mode:        track.mode || 'Bytebeat',
			sampleRate:  track.sampleRate || 8000,
		};
	}

	// --- modes --------------------------------------------------------

	setMode(field, value) {
		if(!(field in this.modes)) return;
		const before = { ...this.modes };
		this.modes[field] = !!value;
		this._saveModes();
		// Rebuild the shuffle queue whenever the pool composition or the
		// mode itself changes meaningfully — fresh enable of shuffle, or
		// a lock-favorites or curate flip while shuffle is on.
		const needsRebuild =
			(field === 'shuffle' && !before.shuffle && this.modes.shuffle) ||
			(field === 'lockFavorites' && this.modes.shuffle &&
				before.lockFavorites !== this.modes.lockFavorites) ||
			(field === 'curate' && this.modes.shuffle && before.curate !== this.modes.curate);
		if(needsRebuild) this._buildShuffleQueue();
		this._emit({ type: 'mode', field, value: this.modes[field] });
	}
	toggleMode(field) {
		this.setMode(field, !this.modes[field]);
	}

	// --- track types ---------------------------------------------------

	/// Unknown type names are absent from this.types → false, so stray
	/// modes can never leak into the pool.
	isTypeEnabled(type) {
		return !!this.types[type];
	}

	/// Returns true if applied, false if rejected (unknown type, or
	/// turning off the last enabled type — an empty pool would leave the
	/// radio silently silent, which reads as broken).
	setTypeEnabled(type, on) {
		if(!(type in this.types)) return false;
		if(!on) {
			const othersOn = TRACK_TYPES.some(t => t !== type && this.types[t]);
			if(!othersOn) return false;
		}
		this.types[type] = !!on;
		this._saveTypes();
		if(this.modes.shuffle) this._buildShuffleQueue();
		this._emit({ type: 'types', trackType: type, value: this.types[type] });
		return true;
	}

	/// True when the track has a known finite/looping analysis (loop or
	/// cutoff) — false for pi and tracks with no analysis entry.
	_isFiniteTrack(t) {
		const info = getAnalysis(t);
		return !!info && info.kind !== 'pi';
	}

	/// Radio Mode: exclude infinite/unknown tracks from the shuffle pool.
	/// Returns false (state unchanged) when applying it would empty the
	/// pool — mirror of setTypeEnabled's last-type guard. lock-favorites
	/// bypasses the filter entirely (favorites always play).
	setSkipInfinite(on) {
		on = !!on;
		if(on === this.skipInfinite) return true;
		if(on && !this.modes.lockFavorites) {
			const pool = this.getActiveList().filter(t =>
				this.isTypeEnabled(t.mode || 'Bytebeat') && this._isFiniteTrack(t));
			if(pool.length === 0) return false;
		}
		this.skipInfinite = on;
		try {
			localStorage.setItem(STORAGE_SKIP_INF, on ? '1' : '0');
		} catch(_) {}
		if(this.modes.shuffle) this._buildShuffleQueue();
		this._emit({ type: 'skipInfinite', value: on });
		return true;
	}

	_loadSkipInfinite() {
		try {
			this.skipInfinite = localStorage.getItem(STORAGE_SKIP_INF) === '1';
		} catch(_) {
			this.skipInfinite = false;
		}
	}

	// --- listing ------------------------------------------------------

	/// Tracks that have been favorited. Pulled from the rating store, so
	/// they're available even before the underlying library is loaded —
	/// each entry has its metadata stashed in the store.
	getFavoriteTracks() {
		const out = [];
		for(const [, v] of this.ratings) {
			if(v.favorite && v.track) out.push(v.track);
		}
		return out;
	}

	/// The pool the next/previous logic walks. Filtered by lock-favorites
	/// (only favorites) or by thumbs-down (excluded). Sequential and
	/// shuffle both draw from this.
	getActiveList() {
		if(this.modes.lockFavorites) return this.getFavoriteTracks();
		const universe = this._universeProvider();
		return universe.filter(t => {
			const key = trackKey(t);
			return this.getRating(key).rating !== 'down';
		});
	}

	// --- playback queue -----------------------------------------------

	setCurrent(track) {
		this.currentTrack = track;
		const active = this.getActiveList();
		const key = trackKey(track);
		const idx = active.findIndex(t => trackKey(t) === key);
		if(idx >= 0) this.cursor = idx;
		// Also sync the shuffle position to the nearest occurrence of this
		// track in the shuffled queue, so subsequent next/prev continue
		// from where the user landed rather than jumping arbitrarily.
		this._syncShuffleIndexToCurrent();
		this._saveLastTrackKey(key);
		this._emit({ type: 'current', track });
	}

	next() {
		if(this.modes.shuffle) return this._shuffleStep(+1);
		const pool = this.getActiveList();
		if(pool.length === 0) return null;
		const newIdx = (this.cursor + 1) % pool.length;
		this.cursor = newIdx;
		this.setCurrent(pool[newIdx]);
		return pool[newIdx];
	}

	previous() {
		if(this.modes.shuffle) return this._shuffleStep(-1);
		const pool = this.getActiveList();
		if(pool.length === 0) return null;
		const newIdx = (this.cursor - 1 + pool.length) % pool.length;
		this.cursor = newIdx;
		this.setCurrent(pool[newIdx]);
		return pool[newIdx];
	}

	// --- shuffle queue ------------------------------------------------

	/// Walk the shuffled queue by one step. The queue is generated once
	/// per shuffle session so back-and-forth is fully symmetric — same
	/// index always returns the same track until the queue is rebuilt.
	_shuffleStep(dir) {
		if(this.shuffledQueue.length === 0) this._buildShuffleQueue();
		if(this.shuffledQueue.length === 0) return null;
		const len = this.shuffledQueue.length;
		this.shuffledIndex = (this.shuffledIndex + dir + len) % len;
		const track = this.shuffledQueue[this.shuffledIndex];
		// Call setCurrent BUT this would re-sync shuffledIndex to nearest
		// occurrence of `track`, which is fine — duplicate-aware sync
		// stays put if we're already on a valid index for this track.
		this.setCurrent(track);
		return track;
	}

	_buildShuffleQueue() {
		// Type filter lives HERE, not in getActiveList — sequential
		// next/prev and manual selection stay type-agnostic. Same
		// precedent for skip-infinite: shuffle-only, and lock-favorites
		// bypasses it (favorites always play).
		const pool = this.getActiveList()
			.filter(t => this.isTypeEnabled(t.mode || 'Bytebeat'))
			.filter(t => this.modes.lockFavorites || !this.skipInfinite || this._isFiniteTrack(t));
		// Weight by duplicating thumbs-up tracks SHUFFLE_WEIGHT_UP times.
		const queue = [];
		for(const t of pool) {
			const up = this.getRating(trackKey(t)).rating === 'up';
			const w = !this.modes.curate && up ? SHUFFLE_WEIGHT_UP : 1;
			for(let i = 0; i < w; i++) queue.push(t);
		}
		// Fisher-Yates shuffle (in place).
		for(let i = queue.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[queue[i], queue[j]] = [queue[j], queue[i]];
		}
		this.shuffledQueue = queue;
		this._syncShuffleIndexToCurrent();
	}

	/// Pick the occurrence of currentTrack in the shuffled queue closest
	/// to the present shuffledIndex. Handles the case where weighting put
	/// the same track at multiple positions — we want next/prev to stay
	/// coherent with where the user has already walked.
	_syncShuffleIndexToCurrent() {
		if(!this.currentTrack || this.shuffledQueue.length === 0) return;
		const curKey = trackKey(this.currentTrack);
		let bestIdx = -1, bestDist = Infinity;
		for(let i = 0; i < this.shuffledQueue.length; i++) {
			if(trackKey(this.shuffledQueue[i]) === curKey) {
				const d = Math.abs(i - this.shuffledIndex);
				if(d < bestDist) { bestDist = d; bestIdx = i; }
			}
		}
		if(bestIdx >= 0) this.shuffledIndex = bestIdx;
	}

	// --- persistence --------------------------------------------------

	_loadRatings() {
		try {
			const raw = localStorage.getItem(STORAGE_RATINGS);
			if(!raw) return;
			const obj = JSON.parse(raw);
			this.ratings = new Map(Object.entries(obj));
		} catch(_) {}
	}
	_saveRatings() {
		try {
			const obj = Object.fromEntries(this.ratings);
			localStorage.setItem(STORAGE_RATINGS, JSON.stringify(obj));
		} catch(_) {}
	}
	_loadModes() {
		try {
			const raw = localStorage.getItem(STORAGE_MODES);
			if(!raw) return;
			const obj = JSON.parse(raw);
			// Defensive — drop unknown fields (e.g. the removed `repeat` flag).
			this.modes = {
				shuffle: !!obj.shuffle,
				lockFavorites: !!obj.lockFavorites,
				curate: !!obj.curate
			};
		} catch(_) {}
	}
	_saveModes() {
		try {
			localStorage.setItem(STORAGE_MODES, JSON.stringify(this.modes));
		} catch(_) {}
	}
	_loadTypes() {
		try {
			const raw = localStorage.getItem(STORAGE_TYPES);
			if(!raw) return;
			const obj = JSON.parse(raw);
			// Missing keys (legacy JSON, or a type added later) fall back
			// to defaults instead of being coerced to false.
			for(const t of TRACK_TYPES) {
				this.types[t] = obj && t in obj ? !!obj[t] : DEFAULT_TYPES[t];
			}
		} catch(_) {}
	}
	_saveTypes() {
		try {
			localStorage.setItem(STORAGE_TYPES, JSON.stringify(this.types));
		} catch(_) {}
	}
	_loadLastTrackKey() {
		try { return localStorage.getItem(STORAGE_LAST); } catch(_) { return null; }
	}
	_saveLastTrackKey(key) {
		try { localStorage.setItem(STORAGE_LAST, key); } catch(_) {}
	}
}
