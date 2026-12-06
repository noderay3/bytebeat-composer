// Symbolic period pre-pass — wraps Explorer.parse + computeMaxBit.
//
// Two SOUND proof rules; anything else returns null (never guess):
//   (a) pure bitwise (no `%` anywhere): period = 2^(maxBit+1) — output
//       bits above maxBit don't depend on t, so the stream repeats.
//   (b) every `t` reference is directly the left child of `% N` with a
//       constant positive-integer modulus: period = lcm of the moduli.
// computeMaxBit's own `%` rule (bits ≤ ceil(log2(N+1))) is a VALUE
// bound, not a period bound — t % 100 has period 100, not 128 — so a
// tree containing `%` is only provable via rule (b).

import { Explorer } from '../explorer.mjs';
import { computeMaxBit, hasMathOrState } from '../period-analysis.mjs';

const T_MAX = 2 ** 32;

function literalValue(node) {
	if(node && node.kind === 'Number') {
		const v = /^0x/i.test(node.op) ? parseInt(node.op, 16) : Number(node.op);
		return Number.isInteger(v) && v > 0 ? v : NaN;
	}
	return NaN;
}

/// Walk the tree. Returns the lcm of all constant moduli directly
/// wrapping `t` — or null when any t reference is unwrapped, any %
/// modulus is not a positive integer constant, or the lcm overflows
/// 2^32 (unprovable below the 32-bit wrap, honestly).
function moduliLcm(node) {
	if(!node) return null;
	if(node.kind === 'Variable' && node.op === 't') return null; // unwrapped t
	if(node.kind === 'BinaryExpression' && node.op === '%') {
		const mod = literalValue(node.children[1]);
		if(!Number.isInteger(mod)) return null;
		const leftLcm = node.children[0].kind === 'Variable' && node.children[0].op === 't'
			? 1 : moduliLcm(node.children[0]);
		if(leftLcm === null) return null;
		const rightLcm = moduliLcm(node.children[1]);
		if(rightLcm === null) return null;
		const lcm = leftLcm / gcd(leftLcm, mod) * mod;
		return lcm <= T_MAX ? lcm : null;
	}
	if(node.children) {
		let lcm = 1;
		for(const c of node.children) {
			const l = moduliLcm(c);
			if(l === null) return null;
			lcm = lcm / gcd(lcm, l) * l;
			if(lcm > T_MAX) return null;
		}
		return lcm;
	}
	return 1;
}

function gcd(a, b) {
	while(b) {
		[a, b] = [b, a % b];
	}
	return a;
}

/// Any `%` node at all? (Its presence makes computeMaxBit unsound.)
function hasModulo(node) {
	if(!node) return false;
	if(node.kind === 'BinaryExpression' && node.op === '%') return true;
	return node.children ? node.children.some(hasModulo) : false;
}

/// Any function call or unparsed fragment? Calls are Math.* or user
/// functions (unprovable); ParseError means the tree isn't the formula.
/// hasMathOrState only catches `Math.`-prefixed call ops — bare `sin(t)`
/// parses as a CallExpression with a Variable callee.
function hasCallOrParseError(node) {
	if(!node) return false;
	if(node.kind === 'CallExpression' || node.kind === 'ParseError') return true;
	return node.children ? node.children.some(hasCallOrParseError) : false;
}

/// Prove a period for pure-bitwise / constant-modulus bytebeats.
/// Returns { period, maxBit } or null. Never throws.
export function provePeriod(code) {
	try {
		const tree = new Explorer().parse(code);
		if(!tree || hasMathOrState(tree) || hasCallOrParseError(tree)) return null;
		if(hasModulo(tree)) {
			const period = moduliLcm(tree);
			return period ? { period, maxBit: computeMaxBit(tree) } : null;
		}
		const maxBit = computeMaxBit(tree);
		return { period: 2 ** (maxBit + 1), maxBit };
	} catch(_) {
		return null;
	}
}
