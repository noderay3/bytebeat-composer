// Live code highlighter — mirrors Strudel's active-code pattern for bytebeat.
// Parses the expression with Lezer (JavaScript CST) to find branch points
// (ternaries), then at each tick evaluates which branch is active and returns
// source ranges for the editor's activeRangesField to paint.
//
// Wire: call updateCode(src) on editor change, tick(t) from the play loop.

import { javascriptLanguage } from '@codemirror/lang-javascript';

export class Highlighter {
	constructor() {
		this.branches = [];    // {condCode, trueFrom, trueTo, falseFrom, falseTo}
		this._evalFn = null;
		this._lastMask = -1;
	}

	/// Parse `code` and collect every ternary branch point. Called on editor
	/// change. Returns true if any branch points were found.
	updateCode(code) {
		this.branches = [];
		this._evalFn = null;
		if (!code || code.length < 3) return false;

		let topNode;
		try {
			const tree = javascriptLanguage.parser.parse(code);
			topNode = tree.topNode;
		} catch (_) { return false; }

		this._collectCST(topNode, code);
		if (this.branches.length === 0) return false;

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

	/// Walk the Lezer CST to find ConditionalExpression nodes.
	/// Lezer preserves accurate from/to positions on every node.
	_collectCST(node, code) {
		// Lezer's ConditionalExpression has children:
		//   <test> "?" <consequent> ":" <alternate>
		if (node.name === 'ConditionalExpression') {
			// Lezer marks ? and : as LogicOp — filter by text content.
			// ConditionalExpression children are: <test> "?" <consequent> ":" <alternate>
			const exprs = [];
			for (let c = node.firstChild; c; c = c.nextSibling) {
				const txt = code.slice(c.from, c.to);
				if (txt === '?' || txt === ':') continue;
				exprs.push(c);
			}
			if (exprs.length >= 3) {
				const condNode  = exprs[0];
				const trueNode  = exprs[1];
				const falseNode = exprs[2];
				const condCode = code.slice(condNode.from, condNode.to);
				if (condCode) {
					this.branches.push({
						condCode,
						trueFrom:  trueNode.from,
						trueTo:    trueNode.to,
						falseFrom: falseNode.from,
						falseTo:   falseNode.to,
					});
				}
			}
		}
		// Recurse into children
		for (let c = node.firstChild; c; c = c.nextSibling) {
			this._collectCST(c, code);
		}
	}

	_buildEvalFn() {
		const params = Object.getOwnPropertyNames(Math);
		const values = params.map(k => Math[k]);
		params.push('int', 'window');
		values.push(Math.floor, globalThis);

		// Build: return ((cond0) ? 1 : 0) | ((cond1) ? 2 : 0) | ...
		const parts = this.branches.map((b, i) =>
			`((${b.condCode}) ? ${1 << i} : 0)`);
		const body = `return ${parts.join(' | ') || '0'};`;

		try {
			this._evalFn = new Function(...params, 't', body)
				.bind(globalThis, ...values);
		} catch (_) {
			this._evalFn = null;
		}
	}
}
