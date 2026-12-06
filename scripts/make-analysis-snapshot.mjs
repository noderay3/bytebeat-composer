// Produce analysis-results.snapshot.json — a publishable copy of the
// analysis results for the live site (analysis-results.json itself is
// gitignored; only the snapshot is committed).
//
// Tracks whose source code exceeds CODE_LIMIT get the code truncated and
// a codeTruncated flag: the analysis page refuses to play those (a cut
// formula would compile to something wrong) but verdicts still review.
import { readFileSync, writeFileSync } from 'node:fs';

const CODE_LIMIT = 65536;
const SRC = 'analysis-results.json';
const OUT = 'analysis-results.snapshot.json';

const doc = JSON.parse(readFileSync(SRC, 'utf8'));
let truncated = 0;
for(const t of Object.values(doc.tracks)) {
	if((t.track.code || '').length > CODE_LIMIT) {
		t.track.code = t.track.code.slice(0, CODE_LIMIT);
		t.track.codeTruncated = true;
		truncated++;
	}
}
doc.meta.snapshot = { codeLimit: CODE_LIMIT, truncatedTracks: truncated };
writeFileSync(OUT, JSON.stringify(doc));
const mb = (JSON.stringify(doc).length / 1e6).toFixed(1);
console.log(`wrote ${ OUT } (${ mb } MB, ${ truncated } codes truncated)`);
