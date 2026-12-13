// Cat-lab — dedicated test bench for the vibing cat's beat detection and
// dance engines against bytebeat's known rhythmic structure.
//
// Real audio path (AudioContext + the app's audio-processor worklet), code
// input, expected-beat markers (from the example library or the computed
// grid), manual markers, and per-detector onset scoring — the iterative
// workbench for tuning the general detectors.

import { BeatDetector } from './dance/beat-detector.mjs';
import { HybridDetector } from './dance/hybrid-detector.mjs';
import { DanceEngineV3 } from './dance/engine-v3.mjs';
import { SPRITE_URL, drawSpriteFrame } from './dance/sprite.mjs';
import { compileFormula } from './analysis/eval.mjs';
import { computeOnsetEnvelope, computeBeatGridFromSamples } from './dance/beat-grid.mjs';
import { createTimeline, scoreOnsets } from './cat-lab-timeline.mjs';
import { LAB_EXAMPLES } from './cat-lab-examples.mjs';

const $ = id => document.getElementById(id);
const RENDER_SECONDS = 30;
const SCORE_INTERVAL_S = 0.25;

class CatLab {
	constructor() {
		this.audioCtx = null;
		this.workletNode = null;
		this.analyser = null;
		this.byteSample = 0;
		this.playing = false;

		this.detector = null;    // hybrid — drives the cat
		this.spectralDet = null;    // spectral — scored alongside
		this.engine = null;

		this.grid = null;    // computeBeatGridFromSamples result
		this.exampleIdx = -1;    // selected LAB_EXAMPLES index, -1 = none

		this.sprite = new Image();
		this.spriteReady = false;
		this.sprite.onload = () => {
			this.spriteReady = true;
		};
		this.sprite.onerror = e => console.warn('[lab] sprite load failed', e);

		this.rafId = 0;
		this.lastTick = 0;
		this.lastScore = 0;
	}

	async init() {
		this.canvas = $('lab-cat');
		this.ctx = this.canvas.getContext('2d');
		this.status = $('lab-status');
		const rate = parseFloat($('lab-rate').value);
		this.timeline = createTimeline($('lab-timeline-canvas'), { sampleRate: rate });
		$('lab-timeline-canvas').addEventListener('click', e => this._onTimelineClick(e));
		const exSel = $('lab-example');
		LAB_EXAMPLES.forEach((ex, i) => {
			const opt = document.createElement('option');
			opt.value = String(i);
			opt.textContent = ex.name;
			exSel.appendChild(opt);
		});
		exSel.addEventListener('change', () => this._onExamplePick());
		$('lab-play').addEventListener('click', () => this.play());
		$('lab-stop').addEventListener('click', () => this.stop());
		this.sprite.src = SPRITE_URL;
		this._loop();
	}

	setStatus(text) {
		this.status.textContent = text;
	}

	_onExamplePick() {
		this.exampleIdx = parseInt($('lab-example').value, 10);
		if(Number.isNaN(this.exampleIdx)) {
			this.exampleIdx = -1; return;
		}
		const ex = LAB_EXAMPLES[this.exampleIdx];
		$('lab-code').value = ex.code;
		$('lab-mode').value = ex.mode;
		$('lab-rate').value = String(ex.sampleRate);
		this.timeline.setExpected(this._expandExpected(ex.expected, ex.sampleRate));
		this._updateScore();
	}

	/// Expand { beats: { every, phase, level }, subBeats } into marker list.
	_expandExpected(expected, sampleRate) {
		if(!expected) return [];
		const markers = [];
		const duration = RENDER_SECONDS * sampleRate;
		const add = ({ every, phase, level }) => {
			for(let s = phase; s < duration; s += every) {
				markers.push({ sample: s, level });
			}
		};
		if(expected.beats) add(expected.beats);
		for(const sb of expected.subBeats || []) add(sb);
		return markers;
	}

	_onTimelineClick(e) {
		const rect = e.target.getBoundingClientRect();
		const row = this.timeline.rowAt((e.clientY - rect.top) / rect.height);
		if(row !== 'expected') return;
		const sample = this.timeline.sampleAt(e.clientX - rect.left);
		this.timeline.toggleManual(sample);
		this._updateScore();
	}

	async play() {
		try {
			if(!this.audioCtx) await this._initAudio();
			if(this.audioCtx.state === 'suspended') await this.audioCtx.resume();
			const code = $('lab-code').value;
			const mode = $('lab-mode').value;
			const sampleRate = parseFloat($('lab-rate').value);
			this.timeline.setSampleRate(sampleRate);

			// Render once for the envelope + grid (also validates the code).
			const grid = this._analyze(code, mode, sampleRate);
			this.grid = grid;

			// Expected: example metadata when it has any, else the grid.
			const ex = this.exampleIdx >= 0 ? LAB_EXAMPLES[this.exampleIdx] : null;
			if(ex && ex.expected) {
				this.timeline.setExpected(this._expandExpected(ex.expected, ex.sampleRate));
			} else if(grid) {
				this.timeline.setExpected(
					this._expandExpected(
						{ beats: { every: grid.periodSamples, phase: grid.phaseSamples, level: 1 } },
						sampleRate));
			} else {
				this.timeline.setExpected([]);
			}

			const { port } = this.workletNode;
			port.postMessage({ mode, setFunction: code });
			port.postMessage({
				sampleRate,
				sampleRatio: sampleRate / this.audioCtx.sampleRate
			});
			port.postMessage({ isPlaying: true, playbackSpeed: 1, resetTime: true });
			this.playing = true;
			this.timeline.clearDynamic();
			const conf = grid
				? ` · grid ${ grid.bpm.toFixed(1) } BPM (conf ${ grid.confidence.toFixed(2) })`
				: ' · no grid';
			this.setStatus(`playing · ${ mode } @ ${ sampleRate } Hz${ conf }`);
		} catch(e) {
			this.setStatus(`play failed: ${ e.message }`);
			console.error('[lab]', e);
		}
	}

	stop() {
		if(!this.workletNode) return;
		this.workletNode.port.postMessage({ isPlaying: false, resetTime: true });
		this.playing = false;
		this.timeline.clearDynamic();
		this.setStatus('stopped');
	}

	/// Render + envelope + grid — one pass, shared by play and scoring.
	_analyze(code, mode, sampleRate) {
		const fn = compileFormula(code, mode, sampleRate);
		const count = Math.floor(RENDER_SECONDS * sampleRate);
		const samples = new Float32Array(count);
		for(let base = 0; base < count; base += 4096) {
			const end = Math.min(count, base + 4096);
			try {
				for(let t = base; t < end; t++) samples[t] = fn(t);
			} catch(_) {
				for(let t = base; t < end; t++) {
					let v;
					try {
						v = fn(t);
					} catch(_) {
						v = -1;
					}
					samples[t] = v;
				}
			}
		}
		for(let t = 0; t < count; t++) {
			samples[t] = samples[t] < 0 ? 0 : samples[t] / 127.5 - 1;
		}
		const { envelope } = computeOnsetEnvelope(samples, sampleRate);
		this.timeline.setEnvelope(envelope, sampleRate);
		return computeBeatGridFromSamples(samples, sampleRate);
	}

	_updateScore() {
		const el = $('lab-score');
		if(!el) return;
		const sr = parseFloat($('lab-rate').value);
		const tol = sr * 0.05;    // ±50 ms
		const manual = this.timeline.manualSamples();
		const expected = manual.length ? manual : this.timeline.expectedSamples();
		const rows = [];
		for(const row of ['spectral', 'hybrid']) {
			const detected = this.timeline.rowSamples(row);
			const s = expected.length ? scoreOnsets(expected, detected, tol) : null;
			const fmt = v => v == null ? '—' : `${ (v * 100).toFixed(0) }%`;
			rows.push(`${ row }: P ${ fmt(s?.precision) } R ${ fmt(s?.recall) } F ${ fmt(s?.f) }`);
		}
		const gridTxt = this.grid ? `grid conf ${ this.grid.confidence.toFixed(2) }` : 'no grid';
		el.textContent = `${ rows.join('   ·   ') }   ·   ${ gridTxt }` +
			(manual.length ? `   ·   manual markers (${ manual.length }) override` : '');
	}

	async _initAudio() {
		this.audioCtx = new AudioContext();
		await this.audioCtx.audioWorklet.addModule('./build/audio-processor.mjs');
		this.workletNode = new AudioWorkletNode(this.audioCtx, 'audioProcessor',
			{ outputChannelCount: [2] });
		this.workletNode.port.addEventListener('message', e => {
			if(typeof e.data.byteSample === 'number') this.byteSample = e.data.byteSample;
		});
		this.workletNode.port.start();
		this.workletNode.connect(this.audioCtx.destination);
		this.analyser = this.audioCtx.createAnalyser();
		this.analyser.fftSize = 1024;
		// Detectors need raw per-frame magnitudes.
		this.analyser.smoothingTimeConstant = 0;
		this.workletNode.connect(this.analyser);
		const sr = this.audioCtx.sampleRate;
		this.detector = new HybridDetector(sr);
		this.spectralDet = new BeatDetector(sr);
		this.engine = new DanceEngineV3();
	}

	_loop() {
		this.rafId = requestAnimationFrame(() => this._loop());
		if(!this.spriteReady) return;

		const now = performance.now() / 1000;
		const rawDt = now - this.lastTick;
		this.lastTick = now;
		// Clamp dt — long stalls shouldn't flush engine state.
		const dt = Math.max(0.001, Math.min(0.05, rawDt));

		if(this.analyser && this.detector && this.playing) {
			this.detector.update(this.analyser, dt, now);
			this.spectralDet.update(this.analyser, dt, now);
			if(this.detector.isBeat) {
				this.timeline.addMarker('hybrid', this.byteSample, 1);
			}
			if(this.spectralDet.isBeat) {
				this.timeline.addMarker('spectral', this.byteSample, 1);
			}
			this.engine.tick(dt, this.detector, now);
			drawSpriteFrame(this.ctx, this.sprite,
				this.engine.displayedFrame | 0, this.engine.currentScale || 1,
				this.canvas);
			if(now - this.lastScore > SCORE_INTERVAL_S) {
				this.lastScore = now;
				this._updateScore();
			}
		}

		this.timeline.render(this.byteSample);
		if(!this.playing) {
			// Idle — rest pose.
			drawSpriteFrame(this.ctx, this.sprite, 0, 1, this.canvas);
		}
	}
}

new CatLab().init();
