// Track-card rasterizer — renders a library-entry-style card (title,
// author, info line, rating chips, code snippet) into a square PNG data
// URL. Two consumers: mediaSession.metadata.artwork (desktop media
// cards) and track-change notification icons.
//
// The markup builder is pure and Node-auditable (scripts/audit-track-card.mjs);
// only renderTrackCard touches browser APIs. Every track-derived string is
// treated as untrusted and escaped. Render failure resolves null — the
// card must never break playback or metadata.

const TITLE_MAX = 80;
const CODE_MAX = 60;
export const CARD_SIZE = 512;

function escapeHTML(s) {
	return String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function truncate(s, n) {
	s = String(s);
	return s.length > n ? s.slice(0, n) + '…' : s;
}

/// Title fallback order mirrors _updateMediaMetadata: name, then
/// description, then truncated code, then a plain "bytebeat".
function cardTitle(track) {
	const t = track || {};
	return truncate(
		(t.name && String(t.name).trim()) ||
		(t.description && String(t.description).trim()) ||
		(t.code && String(t.code)) ||
		'bytebeat',
		TITLE_MAX
	);
}

export function buildTrackCardMarkup(track, opts = {}) {
	const t = track || {};
	const c = opts.colors || {};
	const title = escapeHTML(cardTitle(t));
	const author = t.author ? escapeHTML(truncate(t.author, 60)) : 'unknown';
	const mode = t.mode ? escapeHTML(String(t.mode)) : '';
	const hz = t.sampleRate ? `${ Number(t.sampleRate) }Hz` : '';
	const code = t.code ? escapeHTML(truncate(t.code, CODE_MAX)) : '';

	let chips = '';
	if(opts.favorite) chips += '<span class="chip">⭐</span>';
	if(opts.rating === 'up') chips += '<span class="chip">👍</span>';
	if(opts.rating === 'down') chips += '<span class="chip">👎</span>';

	const info = [mode, hz].filter(Boolean).join(' · ');

	// Inline styles only — the SVG rasterization can't see external CSS.
	// Muted text = fg at reduced opacity (theme-safe — no per-theme
	// muted hex needed). Newlines inside attribute values are legal
	// HTML — used to keep template lines under max-len.
	return `<div style="box-sizing:border-box;width:100%;height:100%;
		display:flex;flex-direction:column;justify-content:center;gap:10px;
		padding:36px;background:${ c.bg };color:${ c.fg };
		font-family:-apple-system,'Segoe UI',sans-serif;">
	<div style="font-size:30px;font-weight:700;line-height:1.25;overflow:hidden;">${ title }</div>
	<div style="font-size:20px;color:${ c.accent };font-weight:600;">by ${ author }</div>
	${ info ? `<div style="font-size:16px;opacity:.6;">${ info }</div>` : '' }
	${ chips ? `<div style="font-size:22px;">${ chips }</div>` : '' }
	${ code ? `<div style="font-size:14px;font-family:Menlo,monospace;
		opacity:.6;white-space:nowrap;overflow:hidden;">${ code }</div>` : '' }
</div>`;
}

/// Wrap card markup for rasterization. The XHTML namespace on the
/// foreignObject's content is REQUIRED — without it Chrome parses the
/// HTML as unknown XML elements and renders nothing (verified: toDataURL
/// succeeds but the image is blank). Child nodes inherit the namespace.
export function wrapCardSvg(inner) {
	// The wrapper div must carry EXPLICIT PIXEL dimensions: Chrome does
	// not resolve percentage heights of foreignObject children against
	// the foreignObject box, so 100% collapses to content height and the
	// layout crams into the top of the square (verified on-device:
	// content painted rows 0-236 of 512).
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${ CARD_SIZE }" height="${ CARD_SIZE }">
		<foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"
		style="width:${ CARD_SIZE }px;height:${ CARD_SIZE }px">${ inner }</div></foreignObject>
	</svg>`;
}

/// Browser-only: rasterize the card to a 512×512 PNG data URL. Any
/// failure (missing APIs, bad markup, security errors) → null.
///
// Data URL, NOT blob URL: Chrome taints canvases that drew a
// foreignObject image loaded from a blob URL — toDataURL throws
// SecurityError and the feature dies silently (verified empirically,
// headless Chrome 158). Data-URL foreignObject exports fine; it's the
// same technique dom-to-image/html-to-image use.
export async function renderTrackCard(track, opts = {}) {
	try {
		const c = opts.colors || {};
		const bg = c.bg || '#1a1d22';
		const svg = wrapCardSvg(buildTrackCardMarkup(track, opts));
		const url = `data:image/svg+xml;charset=utf-8,${ encodeURIComponent(svg) }`;
		const img = new Image();
		await new Promise((resolve, reject) => {
			img.onload = resolve;
			img.onerror = reject;
			img.src = url;
		});
		const canvas = document.createElement('canvas');
		canvas.width = CARD_SIZE;
		canvas.height = CARD_SIZE;
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = bg;
		ctx.fillRect(0, 0, CARD_SIZE, CARD_SIZE);
		ctx.drawImage(img, 0, 0, CARD_SIZE, CARD_SIZE);
		return canvas.toDataURL('image/png');
	} catch(e) {
		console.warn('[track-card] render failed:', e);
		return null;
	}
}
