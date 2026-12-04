import { initialState } from './state.js';
import { handleKeyPress, handleMouseEvent, handleEnterFrame } from './logic.js';
import { createRenderer } from './renderer.js';
import { now } from './now.js';

// --- Assumptions implemented (see ASSUMPTIONS block) ---
// 1. Clip visual: 120x80px blue rectangle centered in a 300px tall area.
// 2. Mouse events only on the clip rectangle (not whole stage).
// 3. enterFrame runs at requestAnimationFrame rate (~60fps), not Flash's 12fps.
// 4. Key 'c' listened globally (window), not requiring clip focus.
// 5. Trace output shown as space-separated letters in an on-screen log.

let state = initialState;
const renderer = createRenderer(document.body);

// Mouse events on clip instance only
renderer.clipEl.addEventListener('mousedown', (e) => {
  e.stopPropagation();
  state = handleMouseEvent(state, 'mousedown');
  renderer.render(state);
});
renderer.clipEl.addEventListener('mouseup', (e) => {
  e.stopPropagation();
  state = handleMouseEvent(state, 'mouseup');
  renderer.render(state);
});

// Global key listener for 'c'
window.addEventListener('keydown', (e) => {
  if (e.key === 'c' || e.key === 'C') {
    state = handleKeyPress(state, e.key);
    renderer.render(state);
  }
});

// enterFrame loop - separate from render loop (though here they coincide)
let lastFrameTime = now();
function frameLoop() {
  const currentTime = now();
  // In Flash, enterFrame fires at the movie's frame rate (default 12fps).
  // We fire every rAF tick (~60fps) per Assumption #3.
  state = handleEnterFrame(state);
  renderer.render(state);
  lastFrameTime = currentTime;
  requestAnimationFrame(frameLoop);
}

requestAnimationFrame(frameLoop);

// Initial render
renderer.render(state);
