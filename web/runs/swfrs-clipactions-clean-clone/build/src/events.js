/**
 * Event handlers for keyboard and mouse.
 * These are the "input" side - they call pure logic functions and pass results
 * to the trace output sink.
 * 
 * BehaviorSpec inputs:
 * - keyPressC: pressing 'c' key
 * - mousePressRelease: mouse press/release over the clip
 */

import { handleKeyPressC, handleMousePressRelease } from './logic.js';
import { hitTest } from './clip.js';

/**
 * Attach keyboard listener for 'c' key.
 * Calls onKeyPressC(traceString) when triggered.
 */
export function attachKeyListener(onKeyPressC) {
  function onKeyDown(e) {
    if (e.key === 'c' || e.key === 'C') {
      const newState = handleKeyPressC({});
      if (newState.traceOutput) {
        onKeyPressC(newState.traceOutput);
      }
    }
  }
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}

/**
 * Attach mouse listeners for press/release on the clip.
 * Calls onMousePressRelease(traceString) when triggered.
 * 
 * Assumption: mouse events are tracked on the canvas, and we hit-test against
 * the clip bounds. The original Flash behavior was "over the clip" - we replicate
 * that by checking hitTest on mousedown and mouseup.
 * 
 * ASSUMPTION recorded: mouse event target scope (canvas vs window), and that
 * both press AND release over the clip trigger the trace (not drag-off-release).
 */
export function attachMouseListeners(canvas, clip, onMousePressRelease) {
  let mouseDownOnClip = false;

  function getCanvasPoint(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    };
  }

  function onMouseDown(e) {
    const pt = getCanvasPoint(e);
    if (hitTest(clip, pt.x, pt.y)) {
      mouseDownOnClip = true;
      const newState = handleMousePressRelease({});
      if (newState.traceOutput) {
        onMousePressRelease(newState.traceOutput);
      }
    }
  }

  function onMouseUp(e) {
    const pt = getCanvasPoint(e);
    // Original: on(release, press) - both press and release over clip trigger
    // We trigger on release if the press started on the clip AND release is on the clip
    if (mouseDownOnClip && hitTest(clip, pt.x, pt.y)) {
      const newState = handleMousePressRelease({});
      if (newState.traceOutput) {
        onMousePressRelease(newState.traceOutput);
      }
    }
    mouseDownOnClip = false;
  }

  canvas.addEventListener('mousedown', onMouseDown);
  canvas.addEventListener('mouseup', onMouseUp);
  // If mouse leaves canvas while down, cancel
  canvas.addEventListener('mouseleave', () => { mouseDownOnClip = false; });

  return () => {
    canvas.removeEventListener('mousedown', onMouseDown);
    canvas.removeEventListener('mouseup', onMouseUp);
    canvas.removeEventListener('mouseleave', () => {});
  };
}
