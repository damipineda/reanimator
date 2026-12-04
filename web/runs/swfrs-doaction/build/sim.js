/**
 * Pure simulation logic for the "frame 1" action.
 * Implements: "On frame 1, execute a trace statement that outputs the literal string 'Testing!'"
 * Citation: frame_1/DoAction.as:1-1 (BehaviorSpec.rules[0])
 *
 * @param {object} state - Current simulation state (empty in this spec)
 * @param {string} traceMessage - The message to trace (from strings.json)
 * @returns {{ state: object, traceOutput: string }} New state (unchanged) and trace output
 */
export function runFrame1Action(state, traceMessage) {
  // No state mutations described in BehaviorSpec; state remains empty.
  // The only effect is the trace output.
  return {
    state: state, // unchanged
    traceOutput: traceMessage
  };
}
