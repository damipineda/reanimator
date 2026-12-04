/**
 * Entry point - runs the frame 1 action on load.
 * Implements the single-frame execution described in the BehaviorSpec.
 */
import { now } from './now.js';
import { runFrame1Action } from './sim.js';

// Execute the frame 1 action once on initialization.
// BehaviorSpec: "On frame 1, execute a trace statement..."
async function init() {
  // Load strings.json via fetch for broad browser compatibility
  // (Import assertions 'assert { type: "json" }' are not universally supported)
  const response = await fetch('./strings.json');
  const strings = await response.json();

  const initialState = {}; // BehaviorSpec.state is empty array
  const { traceOutput } = runFrame1Action(initialState, strings.traceMessage);
  
  // Output to debug console (maps to Flash trace)
  // BehaviorSpec.outputs[0]: debugTrace outputs "Testing!" to Flash debug console
  console.log(traceOutput);
}

// Run on load
init();
