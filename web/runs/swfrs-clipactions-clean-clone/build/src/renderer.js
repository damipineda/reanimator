/**
 * Rendering loop (visual tick).
 * Separate from the enterFrame logic tick per BehaviorSpec requirement #5:
 * "If the BehaviorSpec describes two different update rates... implement them
 * as two separate, separately-named functions/loops".
 * 
 * Here the render loop draws the clip placeholder at ~60fps via requestAnimationFrame.
 * The enterFrame logic (trace 'C') runs in its own loop in main.js.
 */

import { drawClip } from './clip.js';
import { DEFAULT_CLIP } from './clip.js';

/**
 * Create a renderer bound to a canvas element.
 * Returns an object with a `render(state)` method.
 */
export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const clip = { ...DEFAULT_CLIP };

  function render(state) {
    // Clear
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Draw clip placeholder
    drawClip(ctx, clip);
  }

  return { render, clip };
}
