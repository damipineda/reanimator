/**
 * Pure logic functions implementing BehaviorSpec rules.
 * Each takes (state, ...args) and returns newState.
 * No DOM access, no timers, no randomness.
 */

import { traceKeyPress, traceMousePressRelease, traceEnterFrame } from './strings.js';

/**
 * Rule: "When the 'c' key is pressed, trace the string 'B' to the output console"
 * Citation: frame_1/PlaceObject2_2_1/CLIPACTIONRECORD on(keyPress c).as:1-3
 */
export function handleKeyPressC(state) {
  // In the original, trace() writes to Flash debug console.
  // Here we return the string to be logged by the caller.
  return { ...state, traceOutput: traceKeyPress };
}

/**
 * Rule: "When the mouse is pressed or released over the clip, trace the string 'A'"
 * Citation: frame_1/PlaceObject2_2_1/CLIPACTIONRECORD on(release,press).as:1-3
 */
export function handleMousePressRelease(state) {
  return { ...state, traceOutput: traceMousePressRelease };
}

/**
 * Rule: "On every frame enterFrame event, trace the string 'C'"
 * Citation: frame_1/PlaceObject2_2_1/CLIPACTIONRECORD onClipEvent(enterFrame).as:1-3
 * 
 * This is called once per frame from the render/frame loop.
 */
export function handleEnterFrame(state) {
  return { ...state, traceOutput: traceEnterFrame };
}
