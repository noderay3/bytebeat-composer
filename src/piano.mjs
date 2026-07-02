// On-screen piano keyboard — pops up from the bottom of the code editor.
// Feeds the same MIDI transposition pipeline as external hardware.
// Toggle with a toolbar button.

const WHITE_KEYS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const BLACK_KEYS = ['C#', 'D#', 'F#', 'G#', 'A#'];
const BLACK_OFFSETS = [0, 1, 3, 4, 5]; // indices into white key positions

export class Piano {
	constructor() {
		this._container = null;
		this._visible = false;
		this._heldNotes = new Set();   // MIDI note numbers currently pressed
		this._onNoteChange = null;     // callback(activeNotes[])
		this._startOctave = 3;         // C3 = MIDI 48
		this._numOctaves = 2;          // C3–B4
	}

	/// Called when notes change — consumer wires this to the MIDI pipeline.
	set onNoteChange(fn) { this._onNoteChange = fn; }

	get heldNotes() { return [...this._heldNotes]; }

	toggle() {
		this._visible ? this._hide() : this._show();
	}

	// ── Build ─────────────────────────────────────────────────────────

	_create() {
		if (this._container) return;
		const container = document.createElement('div');
		container.id = 'coderadio-piano';
		container.className = 'coderadio-piano is-hidden';
		container.innerHTML = this._buildKeys();
		container.addEventListener('pointerdown', e => this._onPointerDown(e));
		container.addEventListener('pointerup',   e => this._onPointerUp(e));
		container.addEventListener('pointerleave',e => this._onPointerUp(e));
		// Prevent the editor from stealing focus on key press
		container.addEventListener('mousedown', e => e.preventDefault());

		const main = document.getElementById('content');
		if (main) main.appendChild(container);
		this._container = container;
	}

	_buildKeys() {
		const startNote = this._startOctave * 12 + 12; // C3 = 48? No, C4=60. C3=48.
		// Actually: octave 3 = C3 = MIDI 48 (C4 = 60)
		const baseNote = this._startOctave * 12; // C3 = 36... no. Octave numbering is messy.
		// Standard: C4 = middle C = MIDI 60. octave 3 = C3 = 48.
		// Let me just use MIDI numbers directly.
		const lowNote = 48;  // C3
		const highNote = 72; // C5  (2 octaves)

		let html = '';
		// White keys
		for (let n = lowNote; n < highNote; n++) {
			const semitone = n % 12;
			const isBlack = [1, 3, 6, 8, 10].includes(semitone);
			if (isBlack) continue;
			const name = WHITE_KEYS[semitoneToWhiteIndex(semitone)];
			const octave = Math.floor(n / 12) - 1; // MIDI octave convention
			html += `<div class="coderadio-key coderadio-key-white" data-note="${n}">
				<span class="coderadio-key-label">${name}${octave}</span>
			</div>`;
		}
		// Black keys (absolutely positioned over the white keys)
		for (let n = lowNote; n < highNote; n++) {
			const semitone = n % 12;
			if (![1, 3, 6, 8, 10].includes(semitone)) continue;
			const name = BLACK_KEYS[blackKeyIndex(semitone)];
			// Position: each white key is 1/14 of the width (C3–C5 = 14 white keys)
			// Black key sits between the previous and current white key
			const whiteIdx = semitoneToWhiteIndex(semitone); // index of the white key BEFORE this black key
			// Actually: for D♭(1), it's between C(0) and D(1). Position at white key 0 + offset.
			const pos = whiteIdx - 1 + 0.65; // sit between the two white keys
			html += `<div class="coderadio-key coderadio-key-black" data-note="${n}"
				style="left:${(pos / 14 * 100).toFixed(2)}%">
			</div>`;
		}
		return html;
	}

	// ── Show / Hide ───────────────────────────────────────────────────

	_show() {
		this._create();
		this._visible = true;
		this._container.classList.remove('is-hidden');
	}

	_hide() {
		this._visible = false;
		if (this._container) this._container.classList.add('is-hidden');
		this._heldNotes.clear();
		this._updateKeys();
		this._fire();
	}

	// ── Input ─────────────────────────────────────────────────────────

	_onPointerDown(e) {
		const key = e.target.closest('.coderadio-key');
		if (!key) return;
		const note = parseInt(key.dataset.note, 10);
		if (isNaN(note)) return;
		this._heldNotes.add(note);
		key.classList.add('is-active');
		this._fire();
	}

	_onPointerUp(e) {
		// Release all keys whose target is no longer pressed
		// (pointerup on a key releases just that key)
		const key = e.target.closest('.coderadio-key');
		if (key) {
			const note = parseInt(key.dataset.note, 10);
			this._heldNotes.delete(note);
			key.classList.remove('is-active');
		}
		this._fire();
	}

	_updateKeys() {
		if (!this._container) return;
		for (const el of this._container.querySelectorAll('.coderadio-key')) {
			const note = parseInt(el.dataset.note, 10);
			el.classList.toggle('is-active', this._heldNotes.has(note));
		}
	}

	_fire() {
		if (this._onNoteChange) this._onNoteChange([...this._heldNotes]);
	}
}

// ── Note name helpers ────────────────────────────────────────────────

function semitoneToWhiteIndex(s) {
	// 0=C, 2=D, 4=E, 5=F, 7=G, 9=A, 11=B
	return [0, null, 1, null, 2, 3, null, 4, null, 5, null, 6][s];
}

function blackKeyIndex(s) {
	// 1=C#, 3=D#, 6=F#, 8=G#, 10=A#
	return {1:0, 3:1, 6:2, 8:3, 10:4}[s] || 0;
}
