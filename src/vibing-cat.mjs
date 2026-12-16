// Vibing-cat overlay — beat-reactive 264-frame sprite-sheet animation.
//
// Renders into a <canvas> inside #editor-container, layered above the
// Butterchurn viz canvas (z-index -1) but underneath the CodeMirror code
// text. The cat is bonafide cat-jam — bobs left/right on detected beats,
// uses one of Ray's projectM iOS dance engines + beat detectors.
//
// Pipeline per rAF:
//   AnalyserNode → detector.update() → engine.tick() → engine.displayedFrame
//   → drawImage from sprite atlas at (frame % 12, frame / 12) cell.
//
// Toolbar UX:
//   click 🐱 → toggle cat on/off
//   long-press 🐱 (while on) → cycle through 12 detector × engine combos
//     ("Hybrid + Expressive v3" → "Hybrid + Groove v2" → ... → back)
//   short toast top-center shows the active combo on each cycle.

import { BeatDetector } from './dance/beat-detector.mjs';
import { HybridDetector } from './dance/hybrid-detector.mjs';
import { PulseDetector } from './dance/pulse-detector.mjs';
import { GridDetector } from './dance/grid-detector.mjs';
import { DanceEngineV1 } from './dance/engine-v1.mjs';
import { DanceEngineV2 } from './dance/engine-v2.mjs';
import { DanceEngineV3 } from './dance/engine-v3.mjs';
import { SPRITE_URL, drawSpriteFrame } from './dance/sprite.mjs';

const STORAGE_ENABLED = 'coderadio.cat.enabled';
const STORAGE_DET     = 'coderadio.cat.det';
const STORAGE_ENGINE  = 'coderadio.cat.engine';
const STORAGE_PULSE   = 'coderadio.cat.pulse.';
const LONG_PRESS_MS   = 550;
const TOAST_DURATION  = 1900;

// Pulse detector user-tweakable parameters — persisted individually and
// applied via configure() whenever the detector (re)creates or a setting
// changes.
const PULSE_PARAMS = [
	{ key: 'sensitivity', type: 'float', def: 1.0 },
	{ key: 'minFlux', type: 'float', def: 0.005 },
	{ key: 'cooldown', type: 'float', def: 0.15 },
	{ key: 'minBPM', type: 'int', def: 40 },
	{ key: 'maxBPM', type: 'int', def: 220 },
	{ key: 'subdivision', type: 'str', def: 'auto' },
	{ key: 'predictive', type: 'float', def: 1.0 }
];

// Long-press toggles between the two detectors worth a gesture: pulse
// (hears the beat as it arrives) and grid (phase-locks to the track's
// pre-computed beat map). Hybrid/spectral remain in the code — hybrid is
// the grid detector's internal fallback, spectral stays in cat-lab.
const DETECTORS = ['pulse', 'grid'];
const DETECTOR_LABEL = { pulse: 'Pulse detector', grid: 'Grid detector' };
// Pre-rename value of the grid detector — migrated on init.
const LEGACY_DET = 'bytebeat';
const ENGINES = ['v1', 'v2', 'v3'];

export class VibingCat {
	constructor() {
		this.canvas = null;
		this.ctx = null;
		this.button = null;
		this.toast = null;
		this.enabled = false;
		this.det = 'grid';
		this.engine = 'v3';

		this.audioContext = null;
		this.audioNode = null;
		this._analyser = null;

		// Detectors and engines created lazily once audio is up.
		this._spectralDet = null;
		this._hybridDet = null;
		this._pulseDet = null;
		this._gridDet = null;
		this._engV1 = null;
		this._engV2 = null;
		this._engV3 = null;

		// Sample clock + grid provider for the grid detector's phase-lock.
		this._byteSample = 0;
		this._gridProvider = null;

		this._sprite = new Image();
		this._spriteReady = false;
		this._sprite.onload = () => { this._spriteReady = true; };
		this._sprite.onerror = (e) => console.warn('[cat] sprite load failed', e);
		// Loading the sprite is delayed until first toggle-on to avoid
		// burning 1MB on visitors who never enable the cat.

		this._rafId = 0;
		this._lastTick = 0;

		// Long-press state
		this._pressTimer = 0;
		this._longPressFired = false;

		// Toast state
		this._toastTimer = 0;
	}

	initElements() {
		this.canvas = document.getElementById('coderadio-cat');
		this.button = document.getElementById('control-cat');
		this.toast = document.getElementById('coderadio-cat-toast');
		if(!this.canvas) {
			console.warn('[cat] #coderadio-cat canvas missing');
			return;
		}
		this.ctx = this.canvas.getContext('2d');
		try {
			this.enabled = localStorage.getItem(STORAGE_ENABLED) === '1';
			const storedDet = localStorage.getItem(STORAGE_DET);
			if(storedDet === LEGACY_DET) {
				// old name of the grid detector — migrate in place
				this.det = 'grid';
				localStorage.setItem(STORAGE_DET, 'grid');
			} else if(DETECTORS.includes(storedDet)) this.det = storedDet;
			const storedEng = localStorage.getItem(STORAGE_ENGINE);
			if(ENGINES.includes(storedEng)) this.engine = storedEng;
			// retired key generations (combo cycle, pre-toggle era)
			localStorage.removeItem('coderadio.cat.combo.v2');
			localStorage.removeItem('coderadio.cat.combo.v3');
			localStorage.removeItem('coderadio.cat.combo.v4');
		} catch(_) {}
		this._wireLongPress();
		this._sync();
		if(this.enabled) this._activate();
	}

	attachAudio(audioContext, audioNode) {
		this.audioContext = audioContext;
		this.audioNode = audioNode;
		// Track the worklet's sample clock — the grid detector phase-locks
		// to it (posts every 128-sample quantum).
		if(audioNode && audioNode.port) {
			audioNode.port.addEventListener('message', e => {
				if(typeof e.data.byteSample === 'number') this._byteSample = e.data.byteSample;
			});
		}
		if(this.enabled) this._initDanceSystem();
	}

	/// Installed by index.mjs: returns the current track's beat grid
	/// ({ bpm, periodSamples, phaseSamples, confidence }) or null.
	setGridProvider(fn) {
		this._gridProvider = fn;
	}

	toggle() {
		// If a long-press just fired, suppress this toggle — the press was
		// the cycle action, not an on/off click.
		if(this._longPressFired) {
			this._longPressFired = false;
			return;
		}
		this.enabled = !this.enabled;
		console.log('[cat] toggle →', this.enabled ? 'ON' : 'OFF');
		try { localStorage.setItem(STORAGE_ENABLED, this.enabled ? '1' : '0'); }
		catch(_) {}
		this._sync();
		if(this.enabled) this._activate();
		else this._deactivate();
	}

	toggleDetector() {
		this.det = this.det === 'pulse' ? 'grid' : 'pulse';
		try { localStorage.setItem(STORAGE_DET, this.det); }
		catch(_) {}
		console.log('[cat] detector →', this.det);
		this._showToast(DETECTOR_LABEL[this.det]);
	}

	/// Dance engine selection (settings UI). v1 Classic / v2 Groove / v3 Expressive.
	setEngine(v) {
		if(!ENGINES.includes(v)) return;
		this.engine = v;
		try { localStorage.setItem(STORAGE_ENGINE, v); }
		catch(_) {}
		console.log('[cat] engine →', v);
	}

	getEngine() {
		return this.engine;
	}

	// --- internals ----------------------------------------------------

	_sync() {
		if(this.button) this.button.classList.toggle('is-active', this.enabled);
		document.documentElement.classList.toggle('cat-active', this.enabled);
		if(this.canvas) this.canvas.classList.toggle('is-active', this.enabled);
	}

	_activate() {
		if(!this._spriteReady && !this._sprite.src) this._sprite.src = SPRITE_URL;
		if(this.audioContext && this.audioNode) this._initDanceSystem();
		if(!this._rafId) {
			this._lastTick = performance.now() / 1000;
			this._loop();
		}
	}

	_deactivate() {
		cancelAnimationFrame(this._rafId);
		this._rafId = 0;
		if(this.ctx && this.canvas.width > 0) {
			this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
		}
	}

	_initDanceSystem() {
		if(this._analyser) return;
		const a = this.audioContext.createAnalyser();
		a.fftSize = 1024;
		// smoothingTimeConstant 0 — detectors do their own smoothing and
		// need raw per-frame magnitudes.
		a.smoothingTimeConstant = 0;
		try { this.audioNode.connect(a); }
		catch(e) { console.warn('[cat] analyser connect failed', e); return; }
		this._analyser = a;
		const sr = this.audioContext.sampleRate;
		this._spectralDet = new BeatDetector(sr);
		this._hybridDet = new HybridDetector(sr);
		this._pulseDet = new PulseDetector(sr);
		this._applyPulseSettings(this._pulseDet);
		this._gridDet = new GridDetector(sr, {
			getSampleCount: () => this._byteSample,
			getGrid: () => this._gridProvider ? this._gridProvider() : null,
			fallback: this._hybridDet
		});
		this._engV1 = new DanceEngineV1();
		this._engV2 = new DanceEngineV2();
		this._engV3 = new DanceEngineV3();
	}

	// Read persisted pulse params from localStorage and configure the
	// detector. Missing keys keep detector defaults.
	_applyPulseSettings(det) {
		if(!det) return;
		const opts = {};
		for(const p of PULSE_PARAMS) {
			let raw = null;
			try { raw = localStorage.getItem(STORAGE_PULSE + p.key); } catch(_) {}
			if(raw == null) continue;
			const v = p.type === 'int' ? parseInt(raw, 10) : p.type === 'float'
				? parseFloat(raw) : raw;
			if(Number.isFinite(v) || p.type === 'str') opts[p.key] = v;
		}
		if(Object.keys(opts).length) det.configure(opts);
	}

	/// Persist + apply pulse settings (called by the settings UI).
	configurePulse(opts) {
		for(const p of PULSE_PARAMS) {
			if(!(p.key in opts)) continue;
			try { localStorage.setItem(STORAGE_PULSE + p.key, String(opts[p.key])); }
			catch(_) {}
		}
		this._applyPulseSettings(this._pulseDet);
	}

	_currentDetector() {
		return this.det === 'pulse' ? this._pulseDet : this._gridDet;
	}

	_currentEngine() {
		return this.engine === 'v3' ? this._engV3
			: this.engine === 'v2' ? this._engV2 : this._engV1;
	}

	_loop() {
		if(!this.enabled) return;
		this._rafId = requestAnimationFrame(() => this._loop());

		if(!this._spriteReady) return;	// wait for atlas

		const now = performance.now() / 1000;
		const rawDt = now - this._lastTick;
		this._lastTick = now;
		// Clamp dt — long stalls (tab backgrounded) shouldn't flush engine
		// state with huge phase advances.
		const dt = Math.max(0.001, Math.min(0.05, rawDt));

		if(this._analyser && this._spectralDet) {
			const det = this._currentDetector();
			const eng = this._currentEngine();
			// Pulse always runs: it feeds the grid detector's tempo
			// hint (octave match) even when grid is the active det.
			this._pulseDet.update(this._analyser, dt, now);
			if(det !== this._pulseDet) det.update(this._analyser, dt, now);
			if(det === this._gridDet && this._pulseDet.beatPredictionConfidence >= 0.5
					&& this._pulseDet.estimatedBPM > 0) {
				this._gridDet.setTempoHint(this._pulseDet.estimatedBPM, now);
			}
			eng.tick(dt, det, now);
			this._drawFrame(eng.displayedFrame | 0, eng.currentScale || 1);
		} else if(this._spriteReady) {
			// No audio yet — show frame 0 (rest pose).
			this._drawFrame(0, 1);
		}
	}

	_drawFrame(frameIdx, scale) {
		if(!this.ctx) return;
		drawSpriteFrame(this.ctx, this._sprite, frameIdx, scale, this.canvas);
	}

	// --- long-press detection -----------------------------------------

	_wireLongPress() {
		if(!this.button) return;
		const start = (e) => {
			if(!this.enabled) return;	// only cycle when cat is ON
			clearTimeout(this._pressTimer);
			this._longPressFired = false;
			this._pressTimer = setTimeout(() => {
				this.toggleDetector();
				this._longPressFired = true;
			}, LONG_PRESS_MS);
		};
		const cancel = () => clearTimeout(this._pressTimer);
		this.button.addEventListener('mousedown', start);
		this.button.addEventListener('touchstart', start, { passive: true });
		this.button.addEventListener('mouseup', cancel);
		this.button.addEventListener('mouseleave', cancel);
		this.button.addEventListener('touchend', cancel);
		this.button.addEventListener('touchcancel', cancel);
	}

	// --- toast --------------------------------------------------------

	_showToast(text) {
		if(!this.toast) return;
		this.toast.textContent = text;
		this.toast.classList.add('is-visible');
		clearTimeout(this._toastTimer);
		this._toastTimer = setTimeout(() => {
			this.toast.classList.remove('is-visible');
		}, TOAST_DURATION);
	}
}
