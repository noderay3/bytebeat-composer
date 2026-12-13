// Cat-lab example library — bytebeats with expected-beat metadata.
//
// `expected.beats` is the primary pulse the cat should dance to;
// `expected.subBeats` are finer intervals (hats, ghost notes) that indicate
// how the dance should articulate. Intervals are in samples at the
// example's `sampleRate`; `level` (0..1) is the perceptual weight.

export const LAB_EXAMPLES = [
	{
		name: 'Kick 117',
		code: 't % 4096 < 64 ? 200 : 0',
		mode: 'Bytebeat',
		sampleRate: 8000,
		expected: { beats: { every: 4096, phase: 0, level: 1 }, subBeats: [] }
	}
];
