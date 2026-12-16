// One-off diagnostic: why do %ral / 347 BEATSTEP INC. dance at half speed?
// Renders each track, runs the real PulseDetector, and shows what the
// bytebeat detector's octave-match would report given the pulse hint.
//
// Usage: node scripts/diag-tempo.mjs

import { readFileSync } from 'node:fs';
import { loadAllTracks } from '../src/analysis/corpus.mjs';
import { compileFormula, snapshotGlobals, cleanupGlobals } from '../src/analysis/eval.mjs';
import { blackmanWindow, spectrumDb } from '../src/analysis/fft.mjs';
import { PulseDetector } from '../src/dance/pulse-detector.mjs';
import { pickTempoScale } from '../src/dance/bytebeat-detector.mjs';

const RATE = 48000;
const FPS = 60;
const SECONDS = 30;
const FFT_SIZE = 1024;
const { stdout } = process;

const NAMES = process.argv.slice(2).length
	? process.argv.slice(2)
	: ['%ral', '347 BEATSTEP INC.', 'polytropon (astral mix)'];

function renderTrack(code, mode, sr) {
	let fn;
	try { fn = compileFormula(code, mode, sr); } catch(_) { return null; }
	const count = Math.min(Math.floor(SECONDS * sr), 3e6);
	const samples = new Float32Array(count);
	for(let base = 0; base < count; base += 4096) {
		const end = Math.min(count, base + 4096);
		try {
			for(let t = base; t < end; t++) samples[t] = fn(t);
		} catch(_) { return null; }
	}
	for(let t = 0; t < count; t++) samples[t] = samples[t] < 0 ? 0 : samples[t] / 127.5 - 1;
	return samples;
}

function resample(samples, fromRate, toRate) {
	if(fromRate === toRate) return samples;
	const count = Math.floor(samples.length * toRate / fromRate);
	const out = new Float32Array(count);
	const step = fromRate / toRate;
	for(let i = 0; i < count; i++) {
		const pos = i * step;
		const i0 = Math.floor(pos);
		const frac = pos - i0;
		const a = samples[i0] || 0;
		const b = samples[i0 + 1] || a;
		out[i] = a + (b - a) * frac;
	}
	return out;
}

function computeFrames(samples) {
	const hop = Math.round(RATE / FPS);
	const nFrames = Math.max(0, Math.floor((samples.length - FFT_SIZE) / hop));
	const frames = new Array(nFrames);
	const win = blackmanWindow(FFT_SIZE);
	const re = new Float32Array(FFT_SIZE);
	const im = new Float32Array(FFT_SIZE);
	const frame = new Float32Array(FFT_SIZE);
	for(let f = 0; f < nFrames; f++) {
		const start = f * hop;
		for(let i = 0; i < FFT_SIZE; i++) frame[i] = (samples[start + i] || 0) * win[i];
		frames[f] = spectrumDb(frame, win, re, im, new Float32Array(FFT_SIZE / 2));
	}
	return frames;
}

function makeAnalyser(frames) {
	let frameIdx = -1;
	const cur = new Float32Array(FFT_SIZE / 2);
	return {
		frequencyBinCount: FFT_SIZE / 2,
		minDecibels: -100,
		setFrame(i) { frameIdx = i; },
		getFloatFrequencyData(buf) {
			const f = frames[Math.min(frameIdx, frames.length - 1)];
			if(!f) { buf.fill(-Infinity); return; }
			cur.set(f);
			buf.set(cur);
		}
	};
}

const tracks = await loadAllTracks();
const doc = JSON.parse(readFileSync('analysis-results.json', 'utf8'));
const byHash = new Map(tracks.map(t => [t.hash, t]));
for(const name of NAMES) {
	const track = tracks.find(t => t.name === name);
	if(!track) { stdout.write(`${ name }: NOT FOUND\n`); continue; }
	const entry = Object.values(doc.tracks).find(e => e.track && e.track.hash === track.hash);
	const g = entry && entry.beatGrid;
	const gridBpm = g ? 60 * RATE / (g.periodSamples * RATE / track.sampleRate) : 0;
	const snap = snapshotGlobals();
	const samples = renderTrack(track.code, track.mode, track.sampleRate);
	cleanupGlobals(snap);
	if(!samples) { stdout.write(`${ name }: render failed\n`); continue; }
	const up = resample(samples, track.sampleRate, RATE);
	const frames = computeFrames(up);
	const analyser = makeAnalyser(frames);
	const det = new PulseDetector(RATE);
	let lastBpm = 0; let lastConf = 0;
	for(let f = 0; f < frames.length; f++) {
		const t = f / FPS;
		analyser.setFrame(f);
		det.update(analyser, 1 / FPS, t);
		lastBpm = det.estimatedBPM;
		lastConf = det.beatPredictionConfidence;
	}
	const scale = pickTempoScale(gridBpm, lastConf >= 0.5 ? lastBpm : null, 1);
	stdout.write(
		`${ name }\n` +
		`  grid: ${ gridBpm.toFixed(1) } BPM (conf ${ g ? g.confidence.toFixed(2) : '—' })\n` +
		`  pulse: ${ lastBpm.toFixed(1) } BPM (conf ${ lastConf.toFixed(2) })\n` +
		`  octave-match → ×${ scale } → dances at ${ (scale * gridBpm).toFixed(1) } BPM\n` +
		`  (threshold-only would give: ×${ gridBpm < 100 ? 2 : 1 } → ${ (gridBpm < 100 ? 2 : 1) * gridBpm.toFixed(1) * 1 } BPM)\n`);
}
