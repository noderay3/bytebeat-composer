// Canvas overlay for live code highlighting.
// Renders a transparent <canvas> on top of the CodeMirror editor and draws
// per-character visual effects — color tints, glows, heat maps — driven by
// the bytebeat instrumenter at ~20 fps. No CSS outlines, no boxes.
//
// Wire:  canvas = new CodeCanvas(editor.view)
//        canvas.tick(ranges, byteSample)  — called from the audio loop

export class CodeCanvas {
	constructor(view) {
		this.view = view;
		this._canvas = null;
		this._ctx = null;
		this._raf = 0;
		this._ranges = [];       // current frame's ranges [{from, to, color, alpha}]
		this._targets = [];      // smoothed target values
		this._enabled = true;

		this._create();
		this._onResize = () => this._syncSize();
		window.addEventListener('resize', this._onResize);
	}

	/// Enable/disable the overlay. Call from settings toggle.
	set enabled(v) {
		this._enabled = v;
		if (!v) { this._ctx && this._ctx.clearRect(0, 0, this._canvas.width, this._canvas.height); }
	}

	/// Push new highlight ranges. Called from the audio loop (~62 Hz).
	/// Ranges are {from, to, color, alpha?} where from/to are document offsets.
	tick(ranges, _byteSample) {
		if (!this._enabled || !this._ctx) return;
		this._ranges = ranges || [];
		if (!this._raf) this._startLoop();
	}

	destroy() {
		cancelAnimationFrame(this._raf);
		window.removeEventListener('resize', this._onResize);
		if (this._canvas) this._canvas.remove();
		this._canvas = null;
		this._ctx = null;
	}

	// ── Internals ─────────────────────────────────────────────────────

	_create() {
		const dom = this.view.contentDOM;
		const parent = dom.parentElement;
		if (!parent) return;

		this._canvas = document.createElement('canvas');
		this._canvas.id = 'coderadio-code-canvas';
		this._canvas.style.cssText =
			'position:absolute;top:0;left:0;z-index:1;pointer-events:none;opacity:0.85;';
		this._canvas.setAttribute('aria-hidden', 'true');
		// Insert inside the editor scroll container, above the content
		const scroll = this.view.scrollDOM;
		scroll.style.position = 'relative';
		scroll.appendChild(this._canvas);
		this._ctx = this._canvas.getContext('2d');
		this._syncSize();
	}

	_syncSize() {
		if (!this._canvas || !this._ctx) return;
		const dpr = window.devicePixelRatio || 1;
		const content = this.view.contentDOM;
		const rect = content.getBoundingClientRect();
		const scrollRect = this.view.scrollDOM.getBoundingClientRect();

		// Canvas covers the full scrollable area
		const w = scrollRect.width;
		const h = scrollRect.height;
		this._canvas.style.width = w + 'px';
		this._canvas.style.height = h + 'px';
		this._canvas.width = Math.round(w * dpr);
		this._canvas.height = Math.round(h * dpr);
		this._ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

		// Store offset for coordinate translation
		this._contentLeft = content.offsetLeft;
		this._contentTop = content.offsetTop;
		this._scrollLeft = this.view.scrollDOM.scrollLeft;
		this._scrollTop = this.view.scrollDOM.scrollTop;
	}

	_startLoop() {
		const loop = () => {
			this._raf = 0;
			this._render();
			if (this._ranges.length) this._raf = requestAnimationFrame(loop);
		};
		this._raf = requestAnimationFrame(loop);
	}

	_render() {
		const ctx = this._ctx;
		if (!ctx) return;
		const cw = this._canvas.width / (window.devicePixelRatio || 1);
		const ch = this._canvas.height / (window.devicePixelRatio || 1);

		ctx.clearRect(0, 0, cw, ch);

		// Read scroll position each frame
		const sl = this.view.scrollDOM.scrollLeft;
		const st = this.view.scrollDOM.scrollTop;

		for (const r of this._ranges) {
			// Get pixel coords for document positions
			const start = this.view.coordsAtPos(r.from);
			const end = this.view.coordsAtPos(r.to);
			if (!start || !end) continue;

			// Convert viewport-relative coords to canvas-relative
			const x = start.left - this.view.scrollDOM.getBoundingClientRect().left + sl;
			const y = start.top - this.view.scrollDOM.getBoundingClientRect().top + st;
			const w = end.right - start.left;

			// Line height from coords
			const lineH = end.bottom - start.top;
			// Use bottom of start as line height fallback
			const h = Math.max(lineH, start.bottom - start.top);

			const color = r.color || '#4ec05a';
			const alpha = r.alpha != null ? r.alpha : 0.3;

			// Draw a filled rect with rounded corners
			ctx.fillStyle = colorToRGBA(color, alpha);
			roundRect(ctx, x - 1, y, w + 2, h, 3);
			ctx.fill();
		}
	}
}

// ── Helpers ─────────────────────────────────────────────────────────

function colorToRGBA(color, alpha) {
	if (color.startsWith('#')) {
		const r = parseInt(color.slice(1, 3), 16);
		const g = parseInt(color.slice(3, 5), 16);
		const b = parseInt(color.slice(5, 7), 16);
		return `rgba(${r},${g},${b},${alpha})`;
	}
	return color;
}

function roundRect(ctx, x, y, w, h, r) {
	ctx.beginPath();
	ctx.moveTo(x + r, y);
	ctx.lineTo(x + w - r, y);
	ctx.quadraticCurveTo(x + w, y, x + w, y + r);
	ctx.lineTo(x + w, y + h - r);
	ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
	ctx.lineTo(x + r, y + h);
	ctx.quadraticCurveTo(x, y + h, x, y + h - r);
	ctx.lineTo(x, y + r);
	ctx.quadraticCurveTo(x, y, x + r, y);
	ctx.closePath();
}
