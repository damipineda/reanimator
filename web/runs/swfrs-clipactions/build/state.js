/**
 * Immutable state shape for the simulation.
 * The original spec has no persistent variables, but we keep a trace log for display.
 */
export const initialState = {
  traces: [] // array of { letter: string, time: number }
};
