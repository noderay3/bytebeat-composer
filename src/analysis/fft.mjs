// Minimal radix-2 FFT + AnalyserNode-equivalent spectrum frames.
//
// Matches Chromium's AnalyserNode normalization so detectors fed these
// frames behave identically to the browser: Blackman-windowed FFT,
// magnitude divided by fftSize, converted to dB (20·log10). Calibrated
// against real Chrome at 48 kHz / fftSize 1024: a full-scale sine reads
// −14.0 dB at its peak bin (measured 2026-12-13, cat-lab session).
// Pure JS — no Node or browser deps, so audits and batch evals can
// import it anywhere.

export function blackmanWindow(n) {
	const w = new Float32Array(n);
	for(let i = 0; i < n; i++) {
		const x = 2 * Math.PI * i / n;
		w[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
	}
	return w;
}

// In-place iterative radix-2 FFT on re/im (length must be a power of 2).
export function fft(re, im) {
	const n = re.length;
	// bit-reversal permutation
	for(let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1;
		for(; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if(i < j) {
			let t = re[i]; re[i] = re[j]; re[j] = t;
			t = im[i]; im[i] = im[j]; im[j] = t;
		}
	}
	for(let len = 2; len <= n; len <<= 1) {
		const ang = -2 * Math.PI / len;
		const wRe = Math.cos(ang); const wIm = Math.sin(ang);
		for(let base = 0; base < n; base += len) {
			let curRe = 1; let curIm = 0;
			const half = len >> 1;
			for(let k = 0; k < half; k++) {
				const aRe = re[base + k]; const aIm = im[base + k];
				const bRe = re[base + k + half] * curRe - im[base + k + half] * curIm;
				const bIm = re[base + k + half] * curIm + im[base + k + half] * curRe;
				re[base + k] = aRe + bRe;
				im[base + k] = aIm + bIm;
				re[base + k + half] = aRe - bRe;
				im[base + k + half] = aIm - bIm;
				const nRe = curRe * wRe - curIm * wIm;
				curIm = curRe * wIm + curIm * wRe;
				curRe = nRe;
			}
		}
	}
}

/// Spectrum frame in dB, exactly what AnalyserNode.getFloatFrequencyData
/// returns: Blackman window, |X(k)| / fftSize, 20·log10. Silent frames
/// give -Infinity like the browser. `out` must be length n/2.
export function spectrumDb(frame, window, re, im, out) {
	const n = frame.length;
	for(let i = 0; i < n; i++) {
		re[i] = frame[i] * window[i];
		im[i] = 0;
	}
	fft(re, im);
	const invN = 1 / n;
	for(let i = 0; i < n / 2; i++) {
		const mag = Math.hypot(re[i], im[i]) * invN;
		out[i] = mag > 0 ? 20 * Math.log10(mag) : -Infinity;
	}
	return out;
}
