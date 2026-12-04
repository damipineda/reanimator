import { trace_A, trace_B, trace_C } from './strings.js';

/**
 * Pure function: handle 'c' key press.
 * Implements rule: "When the 'c' key is pressed, the string \"B\" is written to the trace output."
 * Citation: frame_1/PlaceObject2_2_1/CLIPACTIONRECORD on(keyPress c).as:1-3
 */
export function handleKeyPress(state, key) {
  if (key === 'c' || key === 'C') {
    return {
      ...state,
      traces: [...state.traces, { letter: trace_B, time: Date.now() }]
    };
  }
  return state;
}

/**
 * Pure function: handle mouse press or release on the clip instance.
 * Implements rule: "When the mouse is pressed or released over the clip instance, the string \"A\" is written to the trace output."
 * Citation: frame_1/PlaceObject2_2_1/CLIPACTIONRECORD on(release,press).as:1-3
 */
export function handleMouseEvent(state, eventType) {
  // eventType: 'mousedown' or 'mouseup'
  if (eventType === 'mousedown' || eventType === 'mouseup') {
    return {
      ...state,
      traces: [...state.traces, { letter: trace_A, time: Date.now() }]
    };
  }
  return state;
}

/**
 * Pure function: handle enterFrame (per-frame tick).
 * Implements rule: "On every frame (enterFrame event), the string \"C\" is written to the trace output."
 * Citation: frame_1/PlaceObject2_2_1/CLIPACTIONRECORD onClipEvent(enterFrame).as:1-3
 */
export function handleEnterFrame(state) {
  return {
    ...state,
    traces: [...state.traces, { letter: trace_C, time: Date.now() }]
  };
}
