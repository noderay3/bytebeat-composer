// Environment-agnostic bytebeat formula compiler — extracted from the
// CodeRadio-era scripts/compute-library-loop-samples.mjs buildByteFn so
// both the batch CLI and (later) browser tooling share one implementation.
// Call convention matches the composer's audio-processor.mjs worklet.

/// Delete globalThis keys added since `preGlobals` was captured — a
/// formula that assigns globals must not leak into the next track.
export function cleanupGlobals(preGlobals) {
	for(const k of Object.getOwnPropertyNames(globalThis)) {
		if(!preGlobals.has(k)) {
			try {
				delete globalThis[k];
			} catch(_) {}
		}
	}
}

/// Compile `code` into fn(t) → byte 0–255 (-1 when the formula yields
/// NaN). Throws propagate to the caller (compile errors are the
/// caller's problem; per-sample throws are handled at render time).
export function compileFormula(code, mode, sampleRate) {
	const params = Object.getOwnPropertyNames(Math);
	const values = params.map(k => Math[k]);
	params.push('int', 'window');
	values.push(Math.floor, globalThis);
	const isFunc = mode === 'Funcbeat';

	let raw;
	if(isFunc) {
		// Funcbeat code is a factory body: it returns fn(t, sampleRate).
		const factory = new Function(...params, code).bind(globalThis, ...values);
		raw = factory();
	} else {
		// Unpack eval(unescape(escape`…`.replace(/u(..)/g,"$1%"))) packing.
		code = code.trim().replace(
			/^eval\(unescape\(escape(?:`|\('|\("|\(`)(.*?)(?:`|'\)|"\)|`\)).replace\(\/u\(\.\.\)\/g,["'`]\$1%["'`]\)\)\)$/,
			(_, m1) => unescape(escape(m1).replace(/u(..)/g, '$1%')));
		raw = new Function(...params, 't', `return 0,\n${ code || 0 };`)
			.bind(globalThis, ...values);
	}

	const toByte = v => {
		if(Array.isArray(v)) v = v[0];
		v = +v;
		if(Number.isNaN(v)) return -1;
		switch(mode) {
		case 'Signed Bytebeat': return (v + 128) & 255;
		case 'Floatbeat':
		case 'Funcbeat': {
			const o = Math.max(Math.min(v, 1), -1);
			return Math.round((o + 1) * 127.5);
		}
		default: return v & 255;
		}
	};

	if(isFunc) return t => toByte(raw(t / sampleRate, sampleRate));
	return t => toByte(raw(t));
}
