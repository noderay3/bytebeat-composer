// Cat-lab — dedicated test bench for the vibing cat's beat detection and
// dance engines against bytebeat's known rhythmic structure.
//
// Task 2 skeleton: real audio path (AudioContext + the app's audio-processor
// worklet), code input, and a cat animated by HybridDetector + DanceEngineV3
// — the same rAF loop shape as vibing-cat.mjs. Timeline/scoring arrive in
// Task 3.

import { HybridDetector } from './dance/hybrid-detector.mjs';
import { DanceEngineV3 } from './dance/engine-v3.mjs';
import { SPRITE_URL, drawSpriteFrame } from './dance/sprite.mjs';

const $ = id => document.getElementById(id);

class CatLab {
	constructor() {
		this.audioCtx = null;
		this.workletNode = null;
		this.analyser = null;
		this.byteSample = 0;
		this.playing = false;

		this.detector = null;
		this.engine = null;

		this.sprite = new Image();
		this.spriteReady = false;
		this.sprite.onload = () => {
			this.spriteReady = true;
		};
		this.sprite.onerror = e => console.warn('[lab] sprite load failed', e);

		this.rafId = 0;
		this.lastTick = 0;
	}

	async init() {
		this.canvas = $('lab-cat');
		this.ctx = this.canvas.getContext('2d');
		this.status = $('lab-status');
		$('lab-play').addEventListener('click', () => this.play());
		$('lab-stop').addEventListener('click', () => this.stop());
		this.sprite.src = SPRITE_URL;
		this._loop();
	}

	setStatus(text) {
		this.status.textContent = text;
	}

	async play() {
		try {
			if(!this.audioCtx) await this._initAudio();
			if(this.audioCtx.state === 'suspended') await this.audioCtx.resume();
			const code = $('lab-code').value;
			const mode = $('lab-mode').value;
			const sampleRate = parseFloat($('lab-rate').value);
			const { port } = this.workletNode;
			port.postMessage({ mode, setFunction: code });
			port.postMessage({
				sampleRate,
				sampleRatio: sampleRate / this.audioCtx.sampleRate
			});
			port.postMessage({ isPlaying: true, playbackSpeed: 1, resetTime: true });
			this.playing = true;
			this.setStatus(`playing · ${ mode } @ ${ sampleRate } Hz`);
		} catch(e) {
			this.setStatus(`play failed: ${ e.message }`);
			console.error('[lab]', e);
		}
	}

	stop() {
		if(!this.workletNode) return;
		this.workletNode.port.postMessage({ isPlaying: false, resetTime: true });
		this.playing = false;
		this.setStatus('stopped');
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
		this.detector = new HybridDetector(this.audioCtx.sampleRate);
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
			this.engine.tick(dt, this.detector, now);
			drawSpriteFrame(this.ctx, this.sprite,
				this.engine.displayedFrame | 0, this.engine.currentScale || 1,
				this.canvas);
		} else {
			// Idle — rest pose.
			drawSpriteFrame(this.ctx, this.sprite, 0, 1, this.canvas);
		}
	}
}

new CatLab().init();
