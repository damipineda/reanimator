/**
 * Simulation state.
 * BehaviorSpec.state is empty (no persistent variables), but we keep a minimal
 * object for extensibility and to satisfy the pure-function signature.
 */
export const initialState = {};

/**
 * Creates a fresh state object (clone).
 */
export function createState() {
  return { ...initialState };
}
