// Change list — compare the regenerated analysis-results.json against a
// pre-run snapshot and report every track whose beat grid moved.
//
// Usage: node scripts/grid-changes.mjs [old.json] [--threshold 0.05] [--all]
//
//   old.json     pre-run snapshot (default analysis-results.old.json)
//   --threshold  relative bpm change considered "changed" (default 0.05)
//   --all        print every changed track, not just a summary + sample

import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const threshold = parseFloat(args[args.indexOf('--threshold') + 1] || '0.05') || 0.05;
const showAll = args.includes('--all');
const oldPath = args.find(a => a.endsWith('.json') && !a.includes('analysis-results.json'))
	|| 'analysis-results.old.json';

const { stdout } = process;
const oldDoc = JSON.parse(readFileSync(oldPath, 'utf8'));
const newDoc = JSON.parse(readFileSync('analysis-results.json', 'utf8'));

const rows = [];
let unchanged = 0; let lost = 0; let gained = 0;
for(const [key, entry] of Object.entries(newDoc.tracks)) {
	const name = entry.track ? entry.track.name || key : key;
	const g = entry.beatGrid;
	const old = oldDoc.tracks[key] && oldDoc.tracks[key].beatGrid;
	if(!g) {
		if(old) { lost++; rows.push({ name, kind: 'LOST', old: old.bpm, sup: '' }); }
		continue;
	}
	if(!old) { gained++; rows.push({ name, kind: 'GAINED', bpm: g.bpm, sup: g.support }); continue; }
	const rel = old.bpm > 0 ? Math.abs(g.bpm - old.bpm) / old.bpm : 0;
	if(rel <= threshold) { unchanged++; continue; }
	rows.push({
		name,
		kind: 'CHANGED',
		old: old.bpm,
		bpm: g.bpm,
		ratio: g.bpm / old.bpm,
		bpl: g.beatsPerLoop,
		corr: g.loopCorr,
		conf: g.confidence,
		sup: g.support
	});
}

const changed = rows.filter(r => r.kind === 'CHANGED');
const ratios = {};
for(const r of changed) {
	const bucket = r.ratio >= 0.95 && r.ratio <= 1.05 ? '~1'
		: r.ratio >= 1.9 && r.ratio <= 2.1 ? '×2'
		: r.ratio >= 2.9 && r.ratio <= 3.1 ? '×3'
		: r.ratio >= 3.9 && r.ratio <= 4.1 ? '×4'
		: r.ratio >= 0.45 && r.ratio <= 0.55 ? '÷2'
		: r.ratio >= 0.3 && r.ratio <= 0.37 ? '÷3'
		: 'other';
	(bucket => { ratios[bucket] = (ratios[bucket] || 0) + 1; })(bucket);
}

stdout.write(`grids: ${ unchanged } unchanged, ${ changed.length } changed, `
	+ `${ gained } gained, ${ lost } lost\n`);
stdout.write(`change ratios: ${ JSON.stringify(ratios) }\n\n`);

const fmt = r => {
	if(r.kind !== 'CHANGED') return `  ${ r.kind }: ${ r.name }`;
	const sup = r.sup ? Object.entries(r.sup)
		.map(([k, v]) => `${ k }:${ (+v).toFixed(2) }`).join(' ') : '';
	return `  ${ r.name }\n`
		+ `    ${ r.old.toFixed(1)} → ${ r.bpm.toFixed(1) } BPM `
		+ `(×${ r.ratio.toFixed(2) }) | bpl ${ r.bpl } | corr ${ r.corr } `
		+ `| conf ${ (+r.conf).toFixed(2) } | support ${ sup }`;
};

const sorted = changed.slice().sort((a, b) => b.ratio - a.ratio);
const n = showAll ? sorted.length : Math.min(40, sorted.length);
stdout.write(`changed tracks (${ n }/${ sorted.length } shown, sorted by ratio):\n`);
for(const r of sorted.slice(0, n)) stdout.write(fmt(r) + '\n');
if(lost) {
	stdout.write(`\nlost grids:\n`);
	for(const r of rows.filter(r => r.kind === 'LOST')) stdout.write(fmt(r) + '\n');
}
if(gained && gained <= 20) {
	stdout.write(`\ngained grids:\n`);
	for(const r of rows.filter(r => r.kind === 'GAINED')) stdout.write(fmt(r) + '\n');
} else if(gained) {
	stdout.write(`\n(${ gained } tracks gained grids — run with --all for details)\n`);
}
