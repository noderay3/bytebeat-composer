// Cat-lab — dedicated test bench for the vibing cat's beat detection and
// dance engines against bytebeat's known rhythmic structure.
//
// Real audio path (AudioContext + the app's audio-processor worklet), code
// input, expected-beat markers (from the example library or the computed
// grid), manual markers, and per-detector onset scoring — the iterative
// workbench for tuning the general detectors.

import { BeatDetector } from './dance/beat-detector.mjs';
import { HybridDetector } from './dance/hybrid-detector.mjs';
import { PulseDetector } from './dance/pulse-detector.mjs';
import { BytebeatDetector } from './dance/bytebeat-detector.mjs';
import { DanceEngineV1 } from './dance/engine-v1.mjs';
import { DanceEngineV2 } from './dance/engine-v2.mjs';
import { DanceEngineV3, bobPosition } from './dance/engine-v3.mjs';
import { SPRITE_URL, drawSpriteFrame } from './dance/sprite.mjs';
import { compileFormula } from './analysis/eval.mjs';
import { computeOnsetEnvelope, computeBeatGridFromSamples } from './dance/beat-grid.mjs';
import { createTimeline, scoreOnsets } from './cat-lab-timeline.mjs';
import { LAB_EXAMPLES } from './cat-lab-examples.mjs';
import { LAB_TRACKS } from './lab-tracks.mjs';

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

		this.hybridDet = null;    // drives markers; fallback for bytebeat
		this.spectralDet = null;
		this.pulseDet = null;
		this.byteDet = null;
		this.engV1 = null;
		this.engV2 = null;
		this.engV3 = null;

		this.grid = null;    // computeBeatGridFromSamples result
		this.exampleIdx = -1;    // selected LAB_EXAMPLES index, -1 = none
		// Selected corpus track { name, sampleRate, grid } — its stored
		// grid overrides the live-computed one at play time.
		this.corpusTrack = null;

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
		$('lab-det').addEventListener('change', () => this._updateComboStatus());
		$('lab-eng').addEventListener('change', () => this._updateComboStatus());
		const exSel = $('lab-example');
		LAB_EXAMPLES.forEach((ex, i) => {
			const opt = document.createElement('option');
			opt.value = String(i);
			opt.textContent = ex.name;
			exSel.appendChild(opt);
		});
		exSel.addEventListener('change', () => this._onExamplePick());
		const trackSel = $('lab-track');
		LAB_TRACKS.forEach((t, i) => {
			const opt = document.createElement('option');
			opt.value = String(i);
			opt.textContent = `${ t[1] } (${ t[2] } @ ${ t[3] })`;
			trackSel.appendChild(opt);
		});
		trackSel.addEventListener('change', () => this._onTrackPick());
		$('lab-play').addEventListener('click', () => this.play());
		$('lab-stop').addEventListener('click', () => this.stop());
		this.sprite.src = SPRITE_URL;
		this._loop();
		return this;
	}

	setStatus(text) {
		this.status.textContent = text;
	}

	_onExamplePick() {
		this.exampleIdx = parseInt($('lab-example').value, 10);
		if(Number.isNaN(this.exampleIdx)) {
			this.exampleIdx = -1; return;
		}
		this.corpusTrack = null;
		const ex = LAB_EXAMPLES[this.exampleIdx];
		$('lab-code').value = ex.code;
		$('lab-mode').value = ex.mode;
		$('lab-rate').value = String(ex.sampleRate);
		this.timeline.setExpected(this._expandExpected(ex.expected, ex.sampleRate));
		this._updateScore();
	}

	/// Corpus track pick: fetch its code (data/songs/original/<hash>.js,
	/// minified fallback) and load it with the track's stored grid.
	async _onTrackPick() {
		const idx = parseInt($('lab-track').value, 10);
		if(Number.isNaN(idx) || idx < 0) return;
		const [hash, name, mode, rate, period, phase, conf] = LAB_TRACKS[idx];
		let code = null;
		for(const dir of ['original', 'minified']) {
			try {
				const res = await fetch(`./data/songs/${ dir }/${ hash }.js`);
				if(res.ok) {
					code = await res.text();
					break;
				}
			} catch(_) { /* try next */ }
		}
		if(code == null) {
			this.setStatus(`code not found for ${ name }`);
			return;
		}
		this.exampleIdx = -1;
		$('lab-example').value = '-1';
		this.corpusTrack = {
			name,
			sampleRate: rate,
			grid: { periodSamples: period, phaseSamples: phase, confidence: conf }
		};
		$('lab-code').value = code;
		$('lab-mode').value = mode;
		$('lab-rate').value = String(rate);
		this.timeline.setExpected([]);
		this._updateScore();
		this.setStatus(`loaded ${ name } — press play`);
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
			if(!this.workletNode) await this._initAudio();
			if(this.audioCtx.state === 'suspended') await this.audioCtx.resume();
			const code = $('lab-code').value;
			const mode = $('lab-mode').value;
			const sampleRate = parseFloat($('lab-rate').value);
			this.timeline.setSampleRate(sampleRate);

			// Render once for the envelope + grid (also validates the code).
			let grid = this._analyze(code, mode, sampleRate);
			// Corpus tracks play against their STORED grid — the detector
			// data under test — scaled to the play rate if it differs.
			if(this.corpusTrack) {
				const k = sampleRate / this.corpusTrack.sampleRate;
				const g = this.corpusTrack.grid;
				grid = {
					periodSamples: g.periodSamples * k,
					phaseSamples: g.phaseSamples * k,
					confidence: g.confidence,
					bpm: 60 * sampleRate / (g.periodSamples * k)
				};
			}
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
			this.timeline.clearAnim();
			const conf = grid
				? ` · grid ${ grid.bpm.toFixed(1) } BPM (conf ${ grid.confidence.toFixed(2) })`
				: ' · no grid';
			const trackName = this.corpusTrack ? ` · ${ this.corpusTrack.name }` : '';
			this.setStatus(`playing · ${ mode } @ ${ sampleRate } Hz${ conf }${ trackName }`);
		} catch(e) {
			// Init failed — drop partial state so the next click retries
			// from scratch and surfaces the real error.
			this.audioCtx = null;
			this.workletNode = null;
			this.setStatus(`play failed: ${ e.message }`);
			console.error('[lab]', e);
		}
	}

	stop() {
		if(!this.workletNode) return;
		this.workletNode.port.postMessage({ isPlaying: false, resetTime: true });
		this.playing = false;
		this.timeline.clearDynamic();
		this.timeline.clearAnim();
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
		for(const row of ['spectral', 'hybrid', 'pulse', 'bytebeat']) {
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
		// Build everything against locals first — only a fully working
		// audio graph gets assigned, so a failure leaves nothing behind.
		const ctx = new AudioContext();
		await ctx.audioWorklet.addModule('./build/audio-processor.mjs');
		const worklet = new AudioWorkletNode(ctx, 'audioProcessor',
			{ outputChannelCount: [2] });
		worklet.port.addEventListener('message', e => {
			if(typeof e.data.byteSample === 'number') this.byteSample = e.data.byteSample;
		});
		worklet.port.start();
		worklet.connect(ctx.destination);
		const analyser = ctx.createAnalyser();
		analyser.fftSize = 1024;
		// Detectors need raw per-frame magnitudes.
		analyser.smoothingTimeConstant = 0;
		worklet.connect(analyser);
		const sr = ctx.sampleRate;
		this.hybridDet = new HybridDetector(sr);
		this.spectralDet = new BeatDetector(sr);
		this.pulseDet = new PulseDetector(sr);
		// The lab updates the hybrid detector itself every frame, so the
		// bytebeat detector's fallback is a read-only proxy — delegation
		// must not double-update hybrid.
		const hybridProxy = {
			update() {},
			get isBeat() {
				return this.hybridDet.isBeat;
			},
			get estimatedBPM() {
				return this.hybridDet.estimatedBPM;
			},
			get bassEnergy() {
				return this.hybridDet.bassEnergy;
			},
			get midEnergy() {
				return this.hybridDet.midEnergy;
			},
			get trebEnergy() {
				return this.hybridDet.trebEnergy;
			},
			get isDownbeat() {
				return this.hybridDet.isDownbeat;
			},
			get beatInBar() {
				return this.hybridDet.beatInBar;
			},
			get kickDensity() {
				return this.hybridDet.kickDensity;
			},
			get snareProminence() {
				return this.hybridDet.snareProminence;
			},
			get beatPredictionConfidence() {
				return this.hybridDet.beatPredictionConfidence;
			},
			get vibeIntensity() {
				return this.hybridDet.vibeIntensity;
			}
		};
		this.byteDet = new BytebeatDetector(sr, {
			getSampleCount: () => this.byteSample,
			getGrid: () => this.grid,
			fallback: hybridProxy
		});
		this.engV1 = new DanceEngineV1();
		this.engV2 = new DanceEngineV2();
		this.engV3 = new DanceEngineV3();
		this.audioCtx = ctx;
		this.workletNode = worklet;
		this.analyser = analyser;
	}

	/// Selected detector (drives the cat) and engine, from the dropdowns.
	_selectedDetector() {
		const det = $('lab-det').value;
		return det === 'spectral' ? this.spectralDet
			: det === 'pulse' ? this.pulseDet
			: det === 'bytebeat' ? this.byteDet : this.hybridDet;
	}
	_selectedEngine() {
		const eng = $('lab-eng').value;
		return eng === 'v2' ? this.engV2 : eng === 'v1' ? this.engV1 : this.engV3;
	}
	_updateComboStatus() {
		if(!this.playing) return;
		this.setStatus(`playing · ${ $('lab-det').value } + ${ $('lab-eng').value }`);
	}

	_loop() {
		this.rafId = requestAnimationFrame(() => this._loop());
		if(!this.spriteReady) return;

		const now = performance.now() / 1000;
		const rawDt = now - this.lastTick;
		this.lastTick = now;
		// Clamp dt — long stalls shouldn't flush engine state.
		const dt = Math.max(0.001, Math.min(0.05, rawDt));

		if(this.analyser && this.hybridDet && this.playing) {
			// All detectors run in parallel on the same analyser so their
			// firings can be compared; the selected one drives the cat.
			this.hybridDet.update(this.analyser, dt, now);
			this.spectralDet.update(this.analyser, dt, now);
			this.pulseDet.update(this.analyser, dt, now);
			this.byteDet.update(this.analyser, dt, now);
			// Feed the pulse estimate to the bytebeat detector so its
			// dance tempo octave-matches when pulse is locked.
			if($('lab-det').value === 'bytebeat'
					&& this.pulseDet.beatPredictionConfidence >= 0.5
					&& this.pulseDet.estimatedBPM > 0) {
				this.byteDet.setTempoHint(this.pulseDet.estimatedBPM, now);
			}
			if(this.hybridDet.isBeat) {
				this.timeline.addMarker('hybrid', this.byteSample, 1);
			}
			if(this.spectralDet.isBeat) {
				this.timeline.addMarker('spectral', this.byteSample, 1);
			}
			if(this.pulseDet.isBeat) {
				this.timeline.addMarker('pulse', this.byteSample, 1);
			}
			// Only record bytebeat firings when its grid is actually
			// active — when delegating it mirrors hybrid (duplicate rows).
			if(this.byteDet.gridActive && this.byteDet.isBeat) {
				this.timeline.addMarker('bytebeat', this.byteSample, 1);
			}
			const det = this._selectedDetector();
			const eng = this._selectedEngine();
			eng.tick(dt, det, now);
			// Bob wave: cosine-interpolated -1..1 between keyframes; the
			// extremes are the keyframe (beat) hits.
			const phase = typeof eng.phase === 'number' ? eng.phase : eng.displayedFrame;
			this.timeline.addAnimPoint(this.byteSample, bobPosition(phase));
			drawSpriteFrame(this.ctx, this.sprite,
				eng.displayedFrame | 0, eng.currentScale || 1,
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

// Expose for stubbed-browser verification and console debugging.
window.catLab = await new CatLab().init();
