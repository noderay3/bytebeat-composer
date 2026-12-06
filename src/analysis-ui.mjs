// Phase 1 analysis results table (dev page, analysis.html). Fetches
// analysis-results.json (produced by scripts/analyze-tracks.mjs) and
// renders a sortable/filterable review queue. No playback, no
// overrides until Phase 4.

const MAX_SAMPLES_DEFAULT = 4800000;

const state = {
	rows: [],
	verdict: '',
	mismatchesOnly: false,
	errorsOnly: false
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
		const cells = [
			[icon, 'icon'],
			[r.track.name, ''],
			[r.track.code.slice(0, 60), 'code'],
			[r.track.mode, ''],
			[v.kind, ''],
			[v.kind === 'LOOP' ? v.periodSamples
			: v.kind === 'CUTOFF' ? v.endSample : '', 'num'],
			[v.kind === 'LOOP' ? fmtSeconds(v.periodSamples, r.track.sampleRate)
			: v.kind === 'CUTOFF' ? fmtSeconds(v.endSample, r.track.sampleRate) : '', 'num'],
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

async function boot() {
	let doc;
	try {
		const res = await fetch('./analysis-results.json');
		if(!res.ok) throw new Error(res.status);
		doc = await res.json();
	} catch(_) {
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
	render();
}

boot();
