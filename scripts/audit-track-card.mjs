#!/usr/bin/env node
// Audit the track-card module's pure logic — the markup builder that
// feeds the media-session artwork rasterizer. Escaping, truncation,
// fallback order, rating chips, inline colors.
//
// Usage: node scripts/audit-track-card.mjs
// Exit 0 on all-pass, 1 if any assertion fails.

import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CARD_PATH = resolve(__dirname, '../src/track-card.mjs');

const { buildTrackCardMarkup, wrapCardSvg, CARD_SIZE } = await import(CARD_PATH);

// --- tiny test framework -------------------------------------------

let pass = 0;
let fail = 0;
const failures = [];
const queue = [];
function test(name, fn) {
	queue.push({ name, fn });
}
async function runAll() {
	for(const { name, fn } of queue) {
		try {
			await fn();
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

function ok(cond, msg) {
	if(!cond) throw new Error(`ok: ${ msg }`);
}

const COLORS = { bg: '#1a1d22', fg: '#dfe5ec', accent: '#2e8b57' };
const OPTS = { colors: COLORS };

// --- tests ---------------------------------------------------------

test('escapes HTML-dangerous title/author/description', () => {
	const m = buildTrackCardMarkup({
		name: '<script>alert(1)</script>',
		author: '" onclick="evil'
	}, OPTS);
	ok(!m.includes('<script>'), 'raw <script> leaked into markup');
	ok(m.includes('&quot; onclick=&quot;evil'), 'author quotes not escaped (attribute breakout)');
	ok(m.includes('&lt;script&gt;'), 'title not entity-escaped');
	// Description surfaces as the title fallback when there's no name.
	const d = buildTrackCardMarkup({ description: 'a < b & c > d', code: 't*2' }, OPTS);
	ok(d.includes('a &lt; b &amp; c &gt; d'), 'description entities wrong');
});

test('truncates long title/code to limits with ellipsis', () => {
	const long = 'x'.repeat(200);
	const m = buildTrackCardMarkup({ name: long, code: 'y'.repeat(200) }, OPTS);
	ok(!m.includes('x'.repeat(81)), 'title not truncated at 80');
	ok(!m.includes('y'.repeat(61)), 'code not truncated at 60');
	ok(m.includes('…'), 'no ellipsis after truncation');
});

test('fallback order: name, then description, then code, then "bytebeat"', () => {
	const withName = buildTrackCardMarkup({ name: 'N', description: 'D', code: 'C' }, OPTS);
	ok(withName.includes('>N<'), 'name not used');
	const noName = buildTrackCardMarkup({ description: 'D', code: 'C' }, OPTS);
	ok(noName.includes('>D<'), 'description not used as fallback');
	const noNameDesc = buildTrackCardMarkup({ code: 'C' }, OPTS);
	ok(noNameDesc.includes('>C<'), 'code not used as fallback');
	const empty = buildTrackCardMarkup({}, OPTS);
	ok(empty.includes('>bytebeat<'), 'empty track did not fall back to "bytebeat"');
});

test('rating chips: favorite, thumbs-up, thumbs-down, none', () => {
	const fav = buildTrackCardMarkup({}, { ...OPTS, favorite: true });
	ok(fav.includes('⭐'), 'favorite chip missing');
	ok(buildTrackCardMarkup({}, { ...OPTS, rating: 'up' }).includes('👍'), 'up chip missing');
	ok(buildTrackCardMarkup({}, { ...OPTS, rating: 'down' }).includes('👎'), 'down chip missing');
	const none = buildTrackCardMarkup({}, OPTS);
	const chips = ['⭐', '👍', '👎'];
	ok(chips.every(c => !none.includes(c)), 'chips present with no rating');
});

test('colors are inlined verbatim; muted is fg + opacity', () => {
	const m = buildTrackCardMarkup({ code: 't*2' }, OPTS);
	ok(m.includes(COLORS.bg), 'bg color missing');
	ok(m.includes(COLORS.fg), 'fg color missing');
	ok(m.includes(COLORS.accent), 'accent color missing');
	ok(m.includes('opacity:.6'), 'muted treatment (fg + opacity) missing');
});

test('info line carries mode and sample rate', () => {
	const m = buildTrackCardMarkup({ mode: 'Floatbeat', sampleRate: 44100 }, OPTS);
	ok(m.includes('Floatbeat'), 'mode missing');
	ok(m.includes('44100Hz'), 'sample rate missing');
});

test('svg wrapper declares the XHTML namespace (blank-render guard)', () => {
	const svg = wrapCardSvg('<div>hi</div>');
	ok(svg.includes('xmlns="http://www.w3.org/1999/xhtml"'), 'foreignObject content lacks XHTML namespace');
	ok(svg.includes('<div>hi</div>'), 'inner markup not embedded');
	ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'), 'svg root namespace missing');
});

test('svg wrapper establishes the full square (collapsed-layout guard)', () => {
	// The foreignObject's direct child must carry width/height 100% —
	// without it, percentage heights inside the card collapse to content
	// height and the layout crams into the top of the square (verified
	// on-device: content painted rows 0-236 of 512).
	const svg = wrapCardSvg('<div>hi</div>');
	const fo = svg.slice(svg.indexOf('<foreignObject'));
	// Explicit pixels: Chrome does not resolve % heights of foreignObject
	// children against the foreignObject box (verified on-device).
	ok(new RegExp(`<div[^>]*style="[^"]*width:\\s*${ CARD_SIZE }px[^"]*height:\\s*${ CARD_SIZE }px`).test(fo),
		'foreignObject child does not establish the full pixel square');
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
