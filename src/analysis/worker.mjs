// Worker isolation for batch analysis — one fresh worker_threads Worker
// per track: compile state and globalThis pollution can't leak between
// tracks, and a hanging formula is terminated at config.timeoutMs.
//
// This file is dual-role: imported by the parent (exports runInWorker)
// and spawned as the worker itself (registers the message handler).

import { Worker, isMainThread, parentPort } from 'node:worker_threads';

if(!isMainThread) {
	const { analyzeTrack } = await import('./analyze.mjs');
	parentPort.on('message', async ({ track, config }) => {
		try {
			const result = await analyzeTrack(track, config);
			parentPort.postMessage({ ok: true, result });
		} catch(e) {
			parentPort.postMessage({ ok: false, message: String(e && e.message || e) });
		}
	});
}

function skeleton(track, verdict, wallClockMs = 0) {
	return {
		trackId: track.hash || track.code,
		track: {
			hash: track.hash,
			name: track.name,
			author: track.author,
			code: track.code,
			mode: track.mode,
			sampleRate: track.sampleRate
		},
		verdict,
		symbolicPeriod: null,
		hashHits: 0,
		autocorrPeaks: [],
		sampleCount: 0,
		distinctBytesSeen: 0,
		longestConstantRun: 0,
		silenceGap: null,
		note: null,
		wallClockMs
	};
}

/// Analyze one track in a fresh worker. Resolves an AnalysisResult —
/// ERROR 'timeout' when the worker is terminated at config.timeoutMs.
export function runInWorker(track, config) {
	return new Promise(resolve => {
		const worker = new Worker(new URL('./worker.mjs', import.meta.url));
		let done = false;
		const finish = result => {
			if(done) return;
			done = true;
			worker.terminate();
			resolve(result);
		};
		const timer = setTimeout(() => {
			finish(skeleton(track, { kind: 'ERROR', message: 'timeout' }, config.timeoutMs));
		}, config.timeoutMs);
		worker.on('message', m => {
			clearTimeout(timer);
			finish(m.ok ? m.result
				: skeleton(track, { kind: 'ERROR', message: String(m.message || 'worker error') }));
		});
		worker.on('error', e => {
			clearTimeout(timer);
			finish(skeleton(track, { kind: 'ERROR', message: String(e && e.message || 'worker error') }));
		});
		worker.postMessage({ track, config });
	});
}
