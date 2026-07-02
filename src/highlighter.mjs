// Live code highlighter — mirrors Strudel's active-code pattern for bytebeat.
// Parses the expression with Lezer (JavaScript CST) to find branch points
// (ternaries, short-circuit logic) and bit-level features (shift amounts,
// mask literals), then at each tick evaluates which parts are active and
// returns source ranges for the editor's activeRangesField to paint.
//
// Wire: call updateCode(src) on editor change, tick(t) from the play loop.
// Gate:  check this.enabled before calling tick().

import { javascriptLanguage } from '@codemirror/lang-javascript';

export class Highlighter {
	constructor() {
		// Per-mode toggles — all default on, set by consumer from settings.
		this.ternary = true;
		this.shortCircuit = true;
		this.bitShift = true;
		this.branches = [];    // {condCode, trueFrom, trueTo, falseFrom, falseTo, kind}
		this._evalFn = null;
		this._lastMask = -1;
	}

	/// True when ANY mode is enabled (for the master early-out).
	get enabled() {
		return this.ternary || this.shortCircuit || this.bitShift;
	}

	updateCode(code) {
		this.branches = [];
		this._evalFn = null;
		this._lastMask = -1;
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

	tick(t) {
		if (!this.enabled || !this._evalFn || this.branches.length === 0) return null;
		let mask;
		try { mask = this._evalFn(t) | 0; }
		catch (_) { return null; }
		if (mask === this._lastMask) return null;
		this._lastMask = mask;

		const ranges = [];
		for (let i = 0; i < this.branches.length; i++) {
			const b = this.branches[i];
			const active = !!(mask & (1 << i));
			if (b.kind === 'ternary' && this.ternary) {
				ranges.push({
					from: active ? b.trueFrom : b.falseFrom,
					to:   active ? b.trueTo   : b.falseTo,
					color: active ? '#4ec05a' : '#6fb0ff',
				});
			} else if (b.kind === 'and' && this.shortCircuit) {
				if (active) ranges.push({ from: b.trueFrom, to: b.trueTo, color: '#4ec05a' });
			} else if (b.kind === 'or' && this.shortCircuit) {
				if (!active) ranges.push({ from: b.trueFrom, to: b.trueTo, color: '#6fb0ff' });
			} else if (b.kind === 'shift' && this.bitShift) {
				ranges.push({
					from: b.bitFrom, to: b.bitTo,
					color: active ? '#ffd28a' : '#3a414d',
				});
			}
		}
		return ranges.length ? ranges : null;
	}

	reset() { this._lastMask = -1; }

	// ── CST walk ───────────────────────────────────────────────────────

	_collectCST(node, code) {
		if (node.name === 'ConditionalExpression') {
			this._collectTernary(node, code);
		}
		if (node.name === 'BinaryExpression') {
			this._collectBinary(node, code);
		}
		for (let c = node.firstChild; c; c = c.nextSibling) {
			this._collectCST(c, code);
		}
	}

	_collectTernary(node, code) {
		const exprs = [];
		for (let c = node.firstChild; c; c = c.nextSibling) {
			const txt = code.slice(c.from, c.to);
			if (txt === '?' || txt === ':') continue;
			exprs.push(c);
		}
		if (exprs.length < 3) return;
		const condCode = code.slice(exprs[0].from, exprs[0].to);
		if (!condCode) return;
		this.branches.push({
			kind: 'ternary',
			condCode,
			trueFrom:  exprs[1].from,
			trueTo:    exprs[1].to,
			falseFrom: exprs[2].from,
			falseTo:   exprs[2].to,
		});
	}

	_collectBinary(node, code) {
		// Identify the operator token — LogicOp for &&/||, BitOp for &/|/^/>>/<<
		let left = null, op = null, right = null, opText = '';
		for (let c = node.firstChild; c; c = c.nextSibling) {
			const txt = code.slice(c.from, c.to);
			if (c.name === 'LogicOp' || c.name === 'BitOp' || c.name === 'ArithOp') {
				op = c; opText = txt;
			} else if (!left) {
				left = c;
			} else {
				right = c;
			}
		}
		if (!left || !right) return;

		// Short-circuit logic: a && b / a || b
		if (opText === '&&' || opText === '||') {
			const condCode = code.slice(left.from, left.to);
			if (!condCode) return;
			this.branches.push({
				kind: opText === '&&' ? 'and' : 'or',
				condCode,
				trueFrom:  right.from,  // the "second argument" whose liveness we track
				trueTo:    right.to,
				falseFrom: 0, falseTo: 0, // unused
			});
		}

		// Bit shift: t>>N — pulse the shift amount when the shifted bit toggles
		if ((opText === '>>' || opText === '>>>') && left.name === 'VariableName'
			&& code.slice(left.from, left.to) === 't') {
			const Ncode = code.slice(right.from, right.to);
			const N = parseInt(Ncode, 10);
			if (!isNaN(N) && N >= 0 && N < 32) {
				this.branches.push({
					kind: 'shift',
					condCode: `(t>>${N})&1`,  // eval: toggles with the shifted bit
					bitFrom: right.from,
					bitTo:   right.to,
					trueFrom: 0, trueTo: 0, falseFrom: 0, falseTo: 0,
				});
			}
		}
	}

	// ── Eval ───────────────────────────────────────────────────────────

	_buildEvalFn() {
		const params = Object.getOwnPropertyNames(Math);
		const values = params.map(k => Math[k]);
		params.push('int', 'window');
		values.push(Math.floor, globalThis);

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
