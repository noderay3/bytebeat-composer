// Sprite atlas access for the vibing cat — shared by the app overlay and
// the cat-lab page. Constants match CatMeta.swift / vibing_cat.json exactly.

export const FRAME_COUNT = 264;
export const FRAME_W = 400;
export const FRAME_H = 360;
export const COLS = 12;
export const SPRITE_URL = './vendor/cat-sprite.webp';

/// Draw one atlas frame fitted into `canvas`, bottom-left anchored (matches
/// iOS VibingCatOverlay.updateLayout — cat hugs the left edge). `scale`
/// lets dance engines pump the size on strong beats.
export function drawSpriteFrame(ctx, sprite, frameIdx, scale, canvas) {
	const idx = ((frameIdx % FRAME_COUNT) + FRAME_COUNT) % FRAME_COUNT;
	const col = idx % COLS;
	const row = (idx / COLS) | 0;

	// Resize backing store on layout change.
	const rect = canvas.getBoundingClientRect();
	const dpr = window.devicePixelRatio || 1;
	const cw = Math.max(1, Math.round(rect.width * dpr));
	const ch = Math.max(1, Math.round(rect.height * dpr));
	if(canvas.width !== cw || canvas.height !== ch) {
		canvas.width = cw;
		canvas.height = ch;
	}

	ctx.clearRect(0, 0, canvas.width, canvas.height);

	// Fit the cat into the canvas preserving aspect ratio.
	const catAR = FRAME_W / FRAME_H;
	const canvAR = canvas.width / canvas.height;
	let dw, dh;
	if(canvAR > catAR) {
		dh = canvas.height * scale;
		dw = dh * catAR;
	} else {
		dw = canvas.width * scale;
		dh = dw / catAR;
	}
	const dx = 0;
	const dy = canvas.height - dh;
	ctx.drawImage(
		sprite,
		col * FRAME_W, row * FRAME_H, FRAME_W, FRAME_H,
		dx, dy, dw, dh
	);
}
