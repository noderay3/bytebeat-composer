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
		// Attach as a sibling of the editor container (not inside scrollDOM)
		// so we never touch CodeMirror's internal DOM structure.
		const editorDom = this.view.dom;
		if (!editorDom || !editorDom.parentElement) return;

		this._canvas = document.createElement('canvas');
		this._canvas.id = 'coderadio-code-canvas';
		this._canvas.style.cssText =
			'position:absolute;top:0;left:0;pointer-events:none;opacity:0.85;';
		this._canvas.setAttribute('aria-hidden', 'true');

		editorDom.style.position = 'relative';
		editorDom.insertBefore(this._canvas, editorDom.firstChild);

		this._ctx = this._canvas.getContext('2d');
		this._syncSize();
	}

	_syncSize() {
		if (!this._canvas || !this._ctx) return;
		const dpr = window.devicePixelRatio || 1;
		const dom = this.view.dom;
		const rect = dom.getBoundingClientRect();

		const w = rect.width;
		const h = rect.height;
		this._canvas.style.width = w + 'px';
		this._canvas.style.height = h + 'px';
		this._canvas.width = Math.round(w * dpr);
		this._canvas.height = Math.round(h * dpr);
		this._ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

		this._editorRect = rect;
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
		if (!ctx || !this._editorRect) return;
		const cw = this._canvas.width / (window.devicePixelRatio || 1);
		const ch = this._canvas.height / (window.devicePixelRatio || 1);
		ctx.clearRect(0, 0, cw, ch);

		const edLeft = this._editorRect.left;

		for (const r of this._ranges) {
			const start = this.view.coordsAtPos(r.from);
			const end = this.view.coordsAtPos(r.to);
			if (!start || !end) continue;

			// coordsAtPos returns viewport-relative; make canvas-relative
			const x = start.left - edLeft;
			const y = start.top - this._editorRect.top;
			const w = end.right - start.left;
			const h = Math.max(end.bottom - start.top, start.bottom - start.top);

			ctx.fillStyle = colorToRGBA(r.color || '#4ec05a', r.alpha != null ? r.alpha : 0.25);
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
