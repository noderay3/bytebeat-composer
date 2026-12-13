// Cat-lab example library — bytebeats with expected-beat metadata.
//
// `expected.beats` is the primary pulse the cat should dance to;
// `expected.subBeats` are finer intervals (hats, ghost notes) that indicate
// how the dance should articulate. Intervals are in samples at the
// example's `sampleRate`; `level` (0..1) is the perceptual weight.
//
// Examples with `gridExpected: true` have no static metadata — their
// expected beats come from the computed beat grid at play time (the same
// grid the Bytebeat detector locks to).

export const LAB_EXAMPLES = [
	{
		name: 'Kick 117',
		code: 't % 4096 < 64 ? 200 : 0',
		mode: 'Bytebeat',
		sampleRate: 8000,
		expected: { beats: { every: 4096, phase: 0, level: 1 }, subBeats: [] }
	},
	{
		name: 'Half-time 58.6',
		code: 't % 8192 < 64 ? 200 : 0',
		mode: 'Bytebeat',
		sampleRate: 8000,
		expected: { beats: { every: 8192, phase: 0, level: 1 }, subBeats: [] }
	},
	{
		name: 'Kick + hats',
		code: 't % 4096 < 64 ? 200 : t % 2048 < 32 ? 80 : 0',
		mode: 'Bytebeat',
		sampleRate: 8000,
		expected: {
			beats: { every: 4096, phase: 0, level: 1 },
			subBeats: [{ every: 2048, phase: 0, level: 0.4 }]
		}
	},
	{
		name: 'Floatbeat pulse 117',
		code: 't % 4096 < 64 ? 0.8 : 0',
		mode: 'Floatbeat',
		sampleRate: 8000,
		expected: { beats: { every: 4096, phase: 0, level: 1 }, subBeats: [] }
	},
	{
		// Corpus: loop 8192 @ 8 kHz — expected derived from its grid.
		name: 'Explosions',
		code: '(t>>2)*(t>>5)|t>>5',
		mode: 'Bytebeat',
		sampleRate: 8000,
		gridExpected: true
	},
	{
		// Corpus: CUTOFF 129000 @ 8 kHz — the NaN-terminated idiom.
		name: '4) CAT-GIRL',
		// eslint-disable-next-line max-len
		code: 't<35000?((t*8)|(t>>2)+(t*13)|(t>>3)%t|t>>5):(t<67500?((t*9)|(t>>2)+(t*13)|(t>>3)%t|t>>5):(t<84000?((t*9)|(t>>2)+(t*12)|(t>>3)%t|t>>5):(t<98000?((t*8)|(t>>2)+(t*12)|(t>>3)%t|t>>5):(t<129000?((t*8)|(t>>2)+(t*13)|(t>>3)%t|t>>5):t%0))))',
		mode: 'Bytebeat',
		sampleRate: 8000,
		gridExpected: true
	}
];
