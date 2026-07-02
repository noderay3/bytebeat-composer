// Shared structural period analysis for bytebeat expression trees.
// computeMaxBit(tree) → highest t-bit the expression depends on.
// The exact mathematical period is 2^(maxBit+1) samples.
//
// Used by: scripts/analyze-periods.mjs, scripts/compute-loop-samples.mjs,
//          scripts/compute-library-loop-samples.mjs

/// Walk a simplified expression tree and return the highest t-bit index
/// that influences the output, or -1 if the expression is constant.
/// For pure bitwise bytebeats, the loop period is 2^(maxBit+1).
export function computeMaxBit(node) {
	if (!node) return -1;
	switch (node.kind) {
	case 'Variable':          return node.op === 't' ? 31 : -1;
	case 'Number': case 'String': case 'RegExp':
	case 'ArrayExpression': case 'ObjectExpression':
	case 'ParseError':        return -1;
	case 'UnaryExpression':   return node.children.length ? computeMaxBit(node.children[0]) : -1;
	case 'ConditionalExpression': return maxBitOfChildren(node);
	case 'CallExpression':    return maxBitOfChildren(node);
	case 'SequenceExpression': {
		const last = node.children[node.children.length - 1];
		return last ? computeMaxBit(last) : -1;
	}
	case 'AssignmentExpression':
		return node.children.length >= 2 ? computeMaxBit(node.children[1]) : -1;
	case 'FunctionExpression':
		return node.children.length ? computeMaxBit(node.children[0]) : -1;
	case 'MemberExpression':  return maxBitOfChildren(node);
	case 'MulConstExpression': return node.children.length ? computeMaxBit(node.children[0]) : -1;
	case 'BinaryExpression':  return computeMaxBitBinary(node);
	default: return 31;
	}
}

function maxBitOfChildren(node) {
	if (!node.children || !node.children.length) return -1;
	const bits = node.children.map(computeMaxBit).filter(b => b >= 0);
	return bits.length ? Math.max(...bits) : -1;
}

function computeMaxBitBinary(node) {
	if (!node.children || node.children.length < 2) return maxBitOfChildren(node);
	const op = node.op;

	// & with literal power-of-2-minus-1 mask: constrains bits to [0, k-1].
	if (op === '&') {
		const left = computeMaxBit(node.children[0]);
		const mask = effectiveMask(node.children[1]);
		if (mask !== null) return left < 0 ? mask.bits - 1 : Math.min(left, mask.bits - 1);
		return Math.max(left, computeMaxBit(node.children[1]));
	}
	// % constrains the output range. For constant modulus N: bits ≤ ceil(log2(N)).
	// For variable modulus f(t): the rhythmic period comes from f(t)'s bits.
	if (op === '%') {
		const left = computeMaxBit(node.children[0]);
		const mod = literalValue(node.children[1]);
		if (mod > 0) {
			const k = Math.ceil(Math.log2(mod + 1));
			return left < 0 ? k - 1 : Math.min(left, k - 1);
		}
		// Variable modulus — use the divisor's max bit (e.g. t % f(t))
		const rightMax = computeMaxBit(node.children[1]);
		return Math.max(left, rightMax);
	}
	// Shifts: << doesn't constrain, >> reduces the highest output bit.
	if (op === '<<') return computeMaxBit(node.children[0]);
	if (op === '>>' || op === '>>>') {
		const left = computeMaxBit(node.children[0]);
		if (left < 0) return left;
		const shift = literalValue(node.children[1]);
		return shift > 0 ? Math.max(0, left - shift) : left;
	}
	// All other binary ops: union of child bit sets.
	return Math.max(computeMaxBit(node.children[0]), computeMaxBit(node.children[1]));
}

function effectiveMask(node) {
	if (!node) return null;
	let v;
	if (node.kind === 'Number') v = parseLiteral(node.op);
	else if (node.kind === 'UnaryExpression' && node.op === '-'
		&& node.children[0] && node.children[0].kind === 'Number')
		v = -parseLiteral(node.children[0].op);
	else return null;
	if (v < 0 || !Number.isInteger(v)) return null;
	const bits = Math.floor(Math.log2(v + 1));
	return (1 << bits) - 1 === v ? { bits } : null;
}

function literalValue(node) {
	if (!node) return NaN;
	if (node.kind === 'Number') return parseLiteral(node.op);
	return NaN;
}

function parseLiteral(s) {
	if (/^0x/i.test(s)) return parseInt(s, 16);
	if (/^0b/i.test(s)) return parseInt(s.slice(2), 2);
	return Number(s);
}

/// Scan for Math.* calls, this.*, or `new` — these indicate non-bitwise
/// tracks where the structural period doesn't apply.
export function hasMathOrState(tree) {
	let found = false;
	(function walk(n) {
		if (!n || found) return;
		if (n.kind === 'CallExpression' && /^Math\./.test(n.op)) found = true;
		if (n.text && n.text.includes('this.')) found = true;
		if (n.text && /\bnew\b/.test(n.text)) found = true;
		if (n.children) for (const c of n.children) walk(c);
	})(tree);
	return found;
}
