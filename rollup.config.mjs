import { nodeResolve } from '@rollup/plugin-node-resolve';
import terser from '@rollup/plugin-terser';

export default [{
	input: './src/theme.js',
	output: {
		dir: './build/',
		format: 'es',
		sourcemap: true
	},
	plugins: [terser()]
}, {
	input: './src/audio-processor.mjs',
	output: {
		file: './build/audio-processor.mjs',
		format: 'es',
		sourcemap: true
	},
	plugins: [terser()]
}, {
	input: './src/index.mjs',
	output: {
		dir: './build/',
		format: 'es',
		sourcemap: true
	},
	plugins: [nodeResolve(), terser()]
}, {
	// Analysis page bundle — the deploy excludes src/, so the review UI
	// must ship from build/ like everything else.
	input: './src/analysis-ui.mjs',
	output: {
		file: './build/analysis-ui.js',
		format: 'es',
		sourcemap: true
	},
	plugins: [terser()]
}, {
	// Cat-lab dev page — vibing-cat test bench (cat-lab.html).
	input: './src/cat-lab.mjs',
	output: {
		file: './build/cat-lab.js',
		format: 'es',
		sourcemap: true
	},
	plugins: [terser()]
}];
