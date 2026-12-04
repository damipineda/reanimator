/**
 * Main entry point. Sets up canvas, loops, and event listeners.
 * 
 * Two separate loops per requirement #5:
 * 1. renderLoop - visual tick (requestAnimationFrame)
 * 2. enterFrameLoop - logic tick for onClipEvent(enterFrame) trace 'C'
 * 
 * The enterFrame loop runs at a fixed interval approximating Flash's frame rate.
 * Assumption: 24 fps (common Flash default), since not specified in BehaviorSpec.
 */

import { now } from './now.js';
import { createState } from './state.js';
import { handleEnterFrame } from './logic.js';
import { createRenderer } from './renderer.js';
import { attachKeyListener } from './events.js';
import { attachMouseListeners } from './events.js';
import { windowTitle } from './strings.js';

/**
 * Trace output sink - writes to browser console.
 * In original Flash, trace() wrote to debug output console.
 */
function traceOutput(str) {
  console.log(`[trace] ${str}`);
}

/**
 * EnterFrame logic loop.
 * Runs at fixed interval independent of render loop.
 * Citation: BehaviorSpec rule for onClipEvent(enterFrame)
 */
function startEnterFrameLoop(onEnterFrame) {
  // Assumption: 24 FPS (Flash default). Not specified in BehaviorSpec.
  const FRAME_MS = 1000 / 24;
  let lastFrameTime = now();

  function tick() {
    const currentTime = now();
    const elapsed = currentTime - lastFrameTime;
    
    if (elapsed >= FRAME_MS) {
      lastFrameTime = currentTime;
      const newState = handleEnterFrame({});
      if (newState.traceOutput) {
        onEnterFrame(newState.traceOutput);
      }
    }
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
}

/**
 * Render loop - visual updates.
 */
function startRenderLoop(renderer) {
  function tick() {
    renderer.render({});
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

/**
 * Initialize the application.
 */
export function init() {
  document.title = windowTitle;

  // Canvas setup
  const canvas = document.getElementById('sim-canvas');
  if (!canvas) {
    console.error('Canvas element #sim-canvas not found');
    return;
  }

  // Size canvas to window
  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  // Create renderer (holds clip reference)
  const renderer = createRenderer(canvas);

  // Attach event listeners
  const cleanupKey = attachKeyListener(traceOutput);
  const cleanupMouse = attachMouseListeners(canvas, renderer.clip, traceOutput);

  // Start loops
  startRenderLoop(renderer);
  startEnterFrameLoop(traceOutput);

  // Cleanup on unload (not strictly needed for single-page)
  window.addEventListener('beforeunload', () => {
    cleanupKey();
    cleanupMouse();
  });
}

// Auto-init on DOM ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
