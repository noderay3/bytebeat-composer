// Live code highlighter — mirrors Strudel's active-code pattern for bytebeat.
// Uses the Explorer's Lezer parser to find branch points (ternaries) in the
// current expression, then at each tick evaluates which branch is active and
// returns source ranges for the editor's activeRangesField to paint.
//
// Wire: call updateCode(src) on editor change, tick(t) from the play loop.

import { Explorer } from './explorer.mjs';
import { serialize } from './serializer.mjs';

export class Highlighter {
	constructor() {
		this.explorer = new Explorer();
		this.branches = [];    // {condCode, trueFrom, trueTo, falseFrom, falseTo}
		this._evalFn = null;   // (t) => bitmask of active branch indices
		this._lastMask = -1;
		this._params = null;
	}

	/// Parse `code` and collect every ternary branch point. Called on editor
	/// change (debounced). Returns true if any branch points were found.
	updateCode(code) {
		this.branches = [];
		this._evalFn = null;
		this._params = null;
		if (!code || code.length < 3) return false;

		let tree;
		try { tree = this.explorer.parse(code); }
		catch (_) { return false; }
		if (!tree || !tree.children) return false;

		this._collect(tree);
		if (this.branches.length === 0) return false;

		// Build a single eval function that tests all conditions at once.
		// Returns a bitmask: bit i = 1 → branch i's true side is active.
		this._buildEvalFn();
		return true;
	}

	/// Evaluate all branch conditions at sample `t` and return active source
	/// ranges for the editor. Returns null when nothing changed.
	tick(t) {
		if (!this._evalFn || this.branches.length === 0) return null;
		let mask;
		try { mask = this._evalFn(t) | 0; }
		catch (_) { return null; }
		if (mask === this._lastMask) return null;
		this._lastMask = mask;

		const ranges = [];
		for (let i = 0; i < this.branches.length; i++) {
			const b = this.branches[i];
			if (mask & (1 << i)) {
				ranges.push({ from: b.trueFrom, to: b.trueTo, color: '#4ec05a' });
			} else {
				ranges.push({ from: b.falseFrom, to: b.falseTo, color: '#6fb0ff' });
			}
		}
		return ranges.length ? ranges : null;
	}

	/// Force a re-evaluation on the next tick.
	reset() { this._lastMask = -1; }

	// ── Internals ─────────────────────────────────────────────────────

	_collect(node) {
		if (!node) return;
		if (node.kind === 'ConditionalExpression' && node.children
			&& node.children.length === 3) {
			const [cond, trueBr, falseBr] = node.children;
			const condCode = this._serializeSafe(cond);
			if (condCode) {
				this.branches.push({
					condCode,
					trueFrom:  this._leftmost(trueBr),
					trueTo:    this._rightmost(trueBr),
					falseFrom: this._leftmost(falseBr),
					falseTo:   this._rightmost(falseBr),
				});
			}
		}
		if (node.children) {
			for (const child of node.children) this._collect(child);
		}
	}

	/// Walk down to the leftmost leaf to get the real start offset.
	_leftmost(node) {
		while (node && node.children && node.children.length) {
			// Skip transparent wrapper nodes
			const first = node.children[0];
			if (first && first._from != null) return first._from;
			node = first;
		}
		return node ? node._from : 0;
	}

	/// Walk down to the rightmost leaf for the real end offset.
	_rightmost(node) {
		while (node && node.children && node.children.length) {
			const last = node.children[node.children.length - 1];
			if (last && last._to != null) return last._to;
			node = last;
		}
		return node ? node._to : 0;
	}

	_serializeSafe(node) {
		try { return serialize(node); }
		catch (_) { return null; }
	}

	_buildEvalFn() {
		const params = Object.getOwnPropertyNames(Math);
		const values = params.map(k => Math[k]);
		params.push('int');
		values.push(Math.floor);

		// Build: return ((cond0) ? 1 : 0) | ((cond1) ? 2 : 0) | ...
		const parts = this.branches.map((b, i) =>
			`((${b.condCode}) ? ${1 << i} : 0)`);
		const body = `return ${parts.join(' | ') || '0'};`;

		try {
			this._evalFn = new Function(...params, 't', body)
				.bind(globalThis, ...values);
			// Pre-build params for tick() efficiency
			this._params = { params, values };
		} catch (_) {
			this._evalFn = null;
		}
	}
}
