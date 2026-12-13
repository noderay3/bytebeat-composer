// Cat-lab timeline — scrolling envelope + marker rows comparing expected
// vs detected beats. Canvas-based; the scoring math is exported pure so
// audits can import it.

const ROWS = ['expected', 'manual', 'spectral', 'hybrid', 'pulse', 'bytebeat', 'anim'];
const ROW_COLORS = {
	expected: '#4f8',
	manual: '#ff0',
	spectral: '#f66',
	hybrid: '#66f',
	pulse: '#fa0',
	bytebeat: '#f7f',
	anim: '#0ff'
};
// Hit/miss overlay colors — expected markers turn red when no detector
// fired near them; detector firings turn orange when nothing expected
// is near (extra firing). Hits stay green.
const HIT_COLOR = '#4f4';
const MISS_COLOR = '#f33';
const EXTRA_COLOR = '#f90';
const ENV_COLOR = '#888';
const PLAYHEAD_COLOR = '#fff';
const VISIBLE_S = 10;    // seconds visible
const PLAYHEAD_FRAC = 0.3;    // playhead at 30% from the left

/// Precision/recall/F-measure between expected and detected onset sample
/// positions, greedy nearest matching within `toleranceSamples`.
export function scoreOnsets(expected, detected, toleranceSamples) {
	if(!expected.length) return null;
	const unmatched = new Set(expected);
	let hits = 0;
	for(const d of detected) {
		let best = -1; let bestDist = toleranceSamples + 1;
		for(const e of unmatched) {
			const dist = Math.abs(e - d);
			if(dist <= toleranceSamples && dist < bestDist) {
				best = e;
				bestDist = dist;
			}
		}
		if(best >= 0) {
			unmatched.delete(best);
			hits++;
		}
	}
	const precision = detected.length ? hits / detected.length : 0;
	const recall = hits / expected.length;
	const f = precision + recall > 0 ? 2 * precision * recall / (precision + recall) : 0;
	return { precision, recall, f, hits, expected: expected.length, detected: detected.length };
}

/// Create the timeline renderer bound to a canvas.
export function createTimeline(canvas, { sampleRate: initialRate, envRate = 250 }) {
	const ctx = canvas.getContext('2d');
	let sampleRate = initialRate;
	let envelope = null;
	let envMax = 1;
	let binSize = sampleRate / envRate;
	let expected = [];    // [{ sample, level }]
	const markers = { manual: [], spectral: [], hybrid: [], pulse: [], bytebeat: [] };
	const anim = [];    // [{ sample, frame: bobPosition }] — engine trace

	function sampleToX(sample, windowStart, windowSamples, width) {
		return (sample - windowStart) / windowSamples * width;
	}

	function drawRowMarker(row, yTop, rowH, x, level, color) {
		ctx.fillStyle = color || ROW_COLORS[row];
		const h = Math.max(3, rowH * Math.min(1, level ?? 1));
		if(row === 'manual') {
			ctx.beginPath();
			ctx.arc(x, yTop + rowH / 2, 3.5, 0, Math.PI * 2);
			ctx.fill();
		} else if(row === 'spectral') {
			ctx.beginPath();
			ctx.moveTo(x, yTop + rowH);
			ctx.lineTo(x - 4, yTop + rowH - h);
			ctx.lineTo(x + 4, yTop + rowH - h);
			ctx.fill();
		} else if(row === 'hybrid') {
			ctx.fillRect(x - 3, yTop + rowH - h, 6, h);
		} else if(row === 'pulse') {
			// diamond
			ctx.beginPath();
			ctx.moveTo(x, yTop + rowH - h);
			ctx.lineTo(x + 4, yTop + rowH - h / 2);
			ctx.lineTo(x, yTop + rowH);
			ctx.lineTo(x - 4, yTop + rowH - h / 2);
			ctx.fill();
		} else {
			// expected — downward tick from the row top
			ctx.beginPath();
			ctx.moveTo(x, yTop);
			ctx.lineTo(x - 4, yTop + h);
			ctx.lineTo(x + 4, yTop + h);
			ctx.fill();
		}
	}

	return {
		/// Envelope over the full render; bin k covers binSize samples.
		setEnvelope(env, rate, rate250 = envRate) {
			envelope = env;
			binSize = rate / rate250;
			envMax = 1;
			for(let i = 0; i < env.length; i++) {
				if(env[i] > envMax) envMax = env[i];
			}
		},
		/// Update the sample rate (window + click mapping follow).
		setSampleRate(rate) {
			sampleRate = rate;
		},
		/// Recorded marker samples for a row ('manual'|'spectral'|'hybrid'|'bytebeat').
		rowSamples(row) {
			return (markers[row] || []).map(m => m.sample);
		},
		/// Record the engine's bob position (-1..1) at the playhead sample.
		addAnimPoint(sample, bob) {
			anim.push({ sample, frame: bob });
			// Bound memory: ~60 points/s, keep ~60 s.
			if(anim.length > 4000) anim.splice(0, anim.length - 4000);
		},
		clearAnim() {
			anim.length = 0;
		},
		/// Expected beat markers [{ sample, level }] (grid- or example-derived).
		setExpected(list) {
			expected = list;
		},
		/// Record a detector/manual firing. row: 'manual' | 'spectral' | 'hybrid'.
		addMarker(row, sample, level) {
			if(markers[row]) markers[row].push({ sample, level });
		},
		clearRow(row) {
			if(markers[row]) markers[row] = [];
		},
		clearDynamic() {
			this.clearRow('spectral');
			this.clearRow('hybrid');
			this.clearRow('pulse');
			this.clearRow('bytebeat');
			// stale manual markers would silently override scoring after a
			// track/example switch
			this.clearRow('manual');
		},
		/// Manual markers as plain sample positions (scoring input).
		manualSamples() {
			return markers.manual.map(m => m.sample);
		},
		expectedSamples() {
			return expected.map(m => m.sample);
		},
		/// Map a click x (CSS px) to a sample position in the current window.
		sampleAt(x) {
			const rect = canvas.getBoundingClientRect();
			const { width } = rect;
			const windowSamples = VISIBLE_S * sampleRate;
			const playhead = this._lastPlayhead ?? 0;
			const windowStart = Math.max(0, playhead - PLAYHEAD_FRAC * windowSamples);
			return windowStart + x / width * windowSamples;
		},
		/// Toggle a manual marker near `sample` (±0.25 s): add if none is
		/// close, remove the closest one otherwise.
		toggleManual(sample) {
			const tol = sampleRate * 0.25;
			let bestIdx = -1; let bestDist = tol;
			markers.manual.forEach((m, i) => {
				const d = Math.abs(m.sample - sample);
				if(d < bestDist) {
					bestDist = d; bestIdx = i;
				}
			});
			if(bestIdx >= 0) markers.manual.splice(bestIdx, 1);
			else markers.manual.push({ sample, level: 1 });
		},
		/// Map a click y fraction (0..1 of canvas height) to a row name, or
		/// null when the click is in the envelope area.
		rowAt(yFrac) {
			const envFrac = 0.55;
			if(yFrac < envFrac) return null;
			const idx = Math.min(ROWS.length - 1,
				Math.floor((yFrac - envFrac) / ((1 - envFrac) / ROWS.length)));
			return ROWS[idx];
		},
		render(playheadSample) {
			this._lastPlayhead = playheadSample;
			const rect = canvas.getBoundingClientRect();
			const dpr = window.devicePixelRatio || 1;
			const width = Math.max(1, Math.round(rect.width * dpr));
			const height = Math.max(1, Math.round(rect.height * dpr));
			if(canvas.width !== width || canvas.height !== height) {
				canvas.width = width;
				canvas.height = height;
			}
			ctx.clearRect(0, 0, width, height);

			const windowSamples = VISIBLE_S * sampleRate;
			const windowStart = Math.max(0, playheadSample - PLAYHEAD_FRAC * windowSamples);
			const envH = height * 0.55;
			const rowH = (height - envH) / ROWS.length;
			const envMid = envH * 0.75;

			// Envelope — filled waveform, max-abs per pixel column.
			if(envelope && envelope.length) {
				ctx.fillStyle = ENV_COLOR;
				ctx.beginPath();
				ctx.moveTo(0, envMid);
				for(let x = 0; x < width; x++) {
					const s0 = windowStart + x / width * windowSamples;
					const s1 = s0 + windowSamples / width;
					const b0 = Math.max(0, Math.floor(s0 / binSize));
					const b1 = Math.min(envelope.length, Math.ceil(s1 / binSize));
					let peak = 0;
					for(let b = b0; b < b1; b++) {
						const v = Math.abs(envelope[b]);
						if(v > peak) peak = v;
					}
					ctx.lineTo(x, envMid - peak / envMax * envH * 0.7);
				}
				ctx.lineTo(width, envMid);
				ctx.fill();
			}

			// Row separators + labels.
			ctx.font = `${ Math.round(10 * dpr) }px monospace`;
			ROWS.forEach((row, i) => {
				const yTop = envH + i * rowH;
				ctx.strokeStyle = '#333';
				ctx.beginPath();
				ctx.moveTo(0, yTop);
				ctx.lineTo(width, yTop);
				ctx.stroke();
				ctx.fillStyle = '#777';
				ctx.fillText(row, 4 * dpr, yTop + rowH - 4 * dpr);
			});

			// Markers, with hit/miss coloring: a marker is a hit when a
			// marker from the complementary set sits within ±50 ms.
			const inWindow = m => m.sample >= windowStart && m.sample <= windowStart + windowSamples;
			const tol = sampleRate * 0.05;
			const nearAny = (sample, list) =>
				list.some(m => Math.abs(m.sample - sample) <= tol);
			const detectedRows = ['spectral', 'hybrid', 'pulse', 'bytebeat'];
			const allDetected = detectedRows.flatMap(r => markers[r]);
			ROWS.forEach((row, i) => {
				const yTop = envH + i * rowH;
				if(row === 'anim') {
					// Engine bob trace: bobPosition(phase) ∈ [-1, 1] over
					// time — a cosine wave whose extremes ARE the keyframe
					// hits (left/right beats). Beat markers should align
					// with the wave's peaks and valleys.
					ctx.strokeStyle = '#333';
					ctx.beginPath();
					ctx.moveTo(0, yTop);
					ctx.lineTo(width, yTop);
					ctx.moveTo(0, yTop + rowH);
					ctx.lineTo(width, yTop + rowH);
					ctx.stroke();
					ctx.strokeStyle = ROW_COLORS.anim;
					ctx.beginPath();
					let started = false;
					for(const p of anim) {
						if(p.sample < windowStart) continue;
						if(p.sample > windowStart + windowSamples) break;
						const x = sampleToX(p.sample, windowStart, windowSamples, width);
						const y = yTop + (1 - (p.frame + 1) / 2) * rowH;
						if(!started) {
							ctx.moveTo(x, y);
							started = true;
						} else ctx.lineTo(x, y);
					}
					ctx.stroke();
					return;
				}
				const list = row === 'expected' ? expected : markers[row];
				for(const m of list) {
					if(!inWindow(m)) continue;
					const x = sampleToX(m.sample, windowStart, windowSamples, width);
					let color;
					if(row === 'expected') {
						color = nearAny(m.sample, allDetected) ? HIT_COLOR : MISS_COLOR;
					} else if(detectedRows.includes(row)) {
						color = nearAny(m.sample, expected) ? HIT_COLOR : EXTRA_COLOR;
					}
					drawRowMarker(row, yTop, rowH, x, m.level, color);
				}
			});

			// Playhead.
			const px = PLAYHEAD_FRAC * width;
			ctx.strokeStyle = PLAYHEAD_COLOR;
			ctx.beginPath();
			ctx.moveTo(px, 0);
			ctx.lineTo(px, height);
			ctx.stroke();
		}
	};
}
