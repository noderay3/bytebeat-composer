// Phase 1 analysis results table (dev page, analysis.html). Fetches
// analysis-results.json (produced by scripts/analyze-tracks.mjs) and
// renders a sortable/filterable review queue. No playback, no
// overrides until Phase 4.

const MAX_SAMPLES_DEFAULT = 4800000;

import { fmtClock, verdictRef, periodIndex, AnalysisPlayer } from './analysis-player.mjs';

const state = {
	rows: [],
	verdict: '',
	mismatchesOnly: false,
	errorsOnly: false,
	playingId: null,
	lastPeriodIdx: 0
};

function fmtSeconds(samples, sampleRate) {
	if(!Number.isFinite(samples) || !sampleRate) return '';
	return (samples / sampleRate).toFixed(2);
}

/// Verdict icon + tooltip per kind (column + filter affordance).
const VERDICT_META = {
	LOOP: ['🔁', 'LOOP — byte-exact repeating pattern detected'],
	CUTOFF: ['⏹', 'CUTOFF — signal goes constant and never recovers'],
	PRACTICALLY_INFINITE: ['♾', 'PRACTICALLY_INFINITE — no repeat or ending within the analysis window'],
	ERROR: ['⚠', 'ERROR — track could not be analyzed']
};

/// Match badge: empirical divides symbolic → ✓; symbolic period ≤
/// maxSamples with no empirical loop (or a violation) → ✗; no symbolic
/// proof (or CUTOFF/ERROR) → neutral.
function matchBadge(r) {
	const v = r.verdict;
	const sym = r.symbolicPeriod;
	if(v.kind === 'LOOP' && sym) {
		return sym % v.periodSamples === 0
			? ['✓', 'match-ok'] : ['✗', 'match-bad'];
	}
	if(v.kind === 'PRACTICALLY_INFINITE' && sym && sym <= MAX_SAMPLES_DEFAULT) {
		return ['✗', 'match-bad'];
	}
	return ['—', 'match-none'];
}

function render() {
	const rows = state.rows.filter(r => {
		const v = r.verdict;
		if(state.verdict && v.kind !== state.verdict) return false;
		if(state.errorsOnly && v.kind !== 'ERROR') return false;
		if(state.mismatchesOnly && matchBadge(r)[0] !== '✗') return false;
		return true;
	});
	document.getElementById('count').textContent = `${ rows.length } / ${ state.rows.length } rows`;
	const body = document.getElementById('rows');
	body.textContent = '';
	for(const r of rows) {
		const v = r.verdict;
		const [badge, cls] = matchBadge(r);
		const [icon] = VERDICT_META[v.kind] || ['?', v.kind];
		const detail = v.kind === 'LOOP' ? `period ${ v.periodSamples }`
			: v.kind === 'CUTOFF' ? `ends at sample ${ v.endSample }`
			: v.kind === 'PRACTICALLY_INFINITE' ? `observed ${ v.samplesObserved } samples`
			: v.message;
		const tr = document.createElement('tr');
		tr.title = `${ VERDICT_META[v.kind] ? VERDICT_META[v.kind][1] : v.kind } — ${ detail }`;
		tr.dataset.trackId = r.trackId;
		// Play button cell
		const playTd = document.createElement('td');
		const playBtn = document.createElement('button');
		playBtn.className = 'play-btn';
		playBtn.textContent = state.playingId === r.trackId ? '⏹' : '▶';
		playBtn.title = state.playingId === r.trackId ? 'stop' : 'play';
		playBtn.addEventListener('click', () => togglePlay(r, playBtn));
		playTd.appendChild(playBtn);
		tr.appendChild(playTd);
		const cells = [
			[icon, 'icon'],
			[r.track.name, ''],
			[v.kind === 'LOOP' ? fmtSeconds(v.periodSamples, r.track.sampleRate)
			: v.kind === 'CUTOFF' ? fmtSeconds(v.endSample, r.track.sampleRate) : '', 'num'],
			[r.track.code ? r.track.code.slice(0, 60) : '(no code)', 'code'],
			[r.track.mode, ''],
			[v.kind, ''],
			[r.silenceGap ? fmtSeconds(r.silenceGap.samples, r.track.sampleRate) : '', 'num'],
			[v.kind === 'LOOP' ? v.periodSamples
			: v.kind === 'CUTOFF' ? v.endSample : '', 'num'],
			[v.confidence != null ? v.confidence.toFixed(2) : '', 'num'],
			[r.symbolicPeriod != null ? r.symbolicPeriod : '', 'num'],
			[badge, cls],
			[r.wallClockMs, 'num']
		];
		for(const [text, cls2] of cells) {
			const td = document.createElement('td');
			if(cls2) td.className = cls2;
			td.textContent = text;
			tr.appendChild(td);
		}
		body.appendChild(tr);
	}
}

// --- player --------------------------------------------------------

const player = new AnalysisPlayer({
	onTick(byteSample) {
		const { track } = player;
		document.getElementById('player-clock').textContent = `t ${ fmtClock(byteSample, track.sampleRate) }`;
		document.getElementById('player-sample').textContent = `(sample ${ byteSample })`;
		// Flash on each claimed period boundary — visual confirmation
		// that the audio repeats where the analysis says it does.
		const v = track.verdict;
		if(v.kind === 'LOOP') {
			const idx = periodIndex(byteSample, v.periodSamples);
			if(idx !== state.lastPeriodIdx && idx > 0) {
				const clock = document.getElementById('player-clock');
				clock.classList.add('flash');
				setTimeout(() => clock.classList.remove('flash'), 120);
			}
			state.lastPeriodIdx = idx;
		}
	},
	onError(err) {
		document.getElementById('player-error').textContent =
			`${ err.isCompiled ? 'compile' : 'runtime' }: ${ err.message }`;
	}
});

async function togglePlay(r, btn) {
	// Published snapshot truncates huge source codes — playing one would
	// compile to something wrong, so refuse with an explanation.
	if(r.track.codeTruncated) {
		document.getElementById('player-error').textContent =
			'code truncated in published snapshot — run the analyzer locally to play this track';
		return;
	}
	if(state.playingId === r.trackId) {
		player.stop();
		state.playingId = null;
		btn.textContent = '▶';
		btn.classList.remove('playing');
		return;
	}
	// Reset any other playing button (full re-render is simplest).
	state.playingId = r.trackId;
	state.lastPeriodIdx = 0;
	document.getElementById('player').classList.remove('is-hidden');
	document.getElementById('player-name').textContent =
		`${ r.track.name || '(untitled)' } — ${ r.track.mode } @ ${ r.track.sampleRate } Hz`;
	document.getElementById('player-ref').textContent = verdictRef(r.verdict, r.track.sampleRate);
	document.getElementById('player-error').textContent = '';
	document.getElementById('player-clock').textContent = 't 0.000 s';
	document.getElementById('player-sample').textContent = '(sample 0)';
	render();
	// codeTruncated guard lives at the top of togglePlay.
	try {
		await player.play(r.track);
	} catch(e) {
		document.getElementById('player-error').textContent = `audio: ${ e.message }`;
	}
}

async function boot() {
	// Local runs write analysis-results.json (gitignored); the repo ships
	// a trimmed analysis-results.snapshot.json so the live page works.
	let doc = null;
	for(const path of ['./analysis-results.json', './analysis-results.snapshot.json']) {
		try {
			const res = await fetch(path);
			if(res.ok) {
				doc = await res.json();
				break;
			}
		} catch(_) { /* try next */ }
	}
	if(!doc) {
		document.getElementById('empty').classList.remove('is-hidden');
		document.getElementById('table').classList.add('is-hidden');
		return;
	}
	// Review queue: lowest confidence first.
	state.rows = Object.values(doc.tracks)
		.sort((a, b) => (a.verdict.confidence ?? 2) - (b.verdict.confidence ?? 2));
	document.getElementById('filter-verdict').addEventListener('change', e => {
		state.verdict = e.target.value;
		render();
	});
	document.getElementById('filter-mismatch').addEventListener('change', e => {
		state.mismatchesOnly = e.target.checked;
		render();
	});
	document.getElementById('filter-errors').addEventListener('change', e => {
		state.errorsOnly = e.target.checked;
		render();
	});
	document.getElementById('player-stop').addEventListener('click', () => {
		player.stop();
		state.playingId = null;
		render();
	});
	render();
}

boot();
