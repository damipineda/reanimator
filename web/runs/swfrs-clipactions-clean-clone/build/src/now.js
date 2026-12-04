/**
 * Time source for the simulation.
 * Exported as a single function so tests can replace the clock.
 * Implements: BehaviorSpec requires a single `now()` function for elapsed time.
 */
export function now() {
  return performance.now();
}
