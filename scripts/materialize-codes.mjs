// Materialize data/songs/original/<hash>.js for every corpus track that
// has no code file on disk — the library ships most codes inline in the
// .gz HTML, but the cat-lab track picker fetches codes from this path
// (the same one the main app and corpus.mjs already use).
//
// Usage: node scripts/materialize-codes.mjs
// Idempotent — existing original/minified files are never touched.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { loadAllTracks } from '../src/analysis/corpus.mjs';

mkdirSync('data/songs/original', { recursive: true });

let written = 0; let skipped = 0; let noCode = 0;
for(const t of loadAllTracks()) {
	if(!t.hash || t.code == null) {
		noCode++;
		continue;
	}
	const path = `data/songs/original/${ t.hash }.js`;
	if(existsSync(path) || existsSync(`data/songs/minified/${ t.hash }.js`)) {
		skipped++;
		continue;
	}
	writeFileSync(path, t.code);
	written++;
}
console.log(`materialized ${ written } code files `
	+ `(skipped ${ skipped } already on disk, ${ noCode } without code)`);
