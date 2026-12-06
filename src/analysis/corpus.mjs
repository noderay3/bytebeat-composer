// Corpus loader — dedup'd union of all data/library/*.gz buckets.
// Node-only (node:zlib); the browser UI never imports this module.
//
// Fixes the old loader's mode-resolution precedence bug
// (song.mode || bucket.includes('float') ? … parsed as
// (song.mode || bucket.includes('float')) ? …, forcing every
// mode-carrying track — including all Signed/Funcbeat — to Floatbeat).

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';

const VALID_MODES = new Set(['Bytebeat', 'Signed Bytebeat', 'Floatbeat', 'Funcbeat']);

/// Sample-rate rule shared with config.mjs: positive finite, else 8000.
function sanitizeSampleRate(sr) {
	return Number.isFinite(sr) && sr > 0 ? sr : 8000;
}

/// Read a track's formula from the external code files the app fetches
/// at runtime (data/songs/original/<hash>.js, minified fallback).
/// Returns null when neither exists.
function readExternalCode(songsDir, hash) {
	if(!hash) return null;
	for(const sub of ['original', 'minified']) {
		const p = join(songsDir, sub, `${ hash }.js`);
		if(existsSync(p)) {
			try {
				return readFileSync(p, 'utf8');
			} catch(_) {
				return null;
			}
		}
	}
	return null;
}

/// Load every bucket, dedup by hash || code (first occurrence wins).
/// Mode: explicit song.mode when valid, else bucket-name inference.
/// Code: song.code, else song.codeMin, else the external code file —
/// 438 corpus entries carry no inline formula; 434 of them live in
/// data/songs/{original,minified}/<hash>.js.
export function loadAllTracks(libDir = 'data/library', songsDir = null) {
	const sDir = songsDir || join(dirname(libDir), 'songs');
	const tracks = [];
	const seen = new Set();
	const files = readdirSync(libDir).filter(f => f.endsWith('.gz'));
	// all.gz is a superset of the other buckets — load it LAST so
	// first-wins dedup keeps the specific-bucket occurrence (real
	// bucket metadata; --tracks <bucket> filtering works).
	files.sort((a, b) => (a === 'all.gz') - (b === 'all.gz'));
	for(const file of files) {
		const bucket = file.replace('.gz', '');
		const arr = JSON.parse(gunzipSync(readFileSync(join(libDir, file))).toString('utf8'));
		for(const entry of arr) {
			const author = String(entry.author ?? '') || 'unknown';
			for(const song of entry.songs || []) {
				const key = song.hash || song.code;
				if(seen.has(key)) continue;
				seen.add(key);
				tracks.push({
					hash: song.hash || null,
					name: song.name || '(untitled)',
					author,
					code: song.code || song.codeMin || readExternalCode(sDir, song.hash),
					mode: VALID_MODES.has(song.mode) ? song.mode
					: bucket.includes('float') ? 'Floatbeat'
					: bucket.includes('func') ? 'Funcbeat' : 'Bytebeat',
					sampleRate: sanitizeSampleRate(song.sampleRate),
					bucket
				});
			}
		}
	}
	return tracks;
}
