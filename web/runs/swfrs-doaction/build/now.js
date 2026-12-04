/**
 * Clock abstraction - single source of time for the simulation.
 * Allows tests to fix the clock by replacing this module.
 * @returns {number} Current time in milliseconds since epoch.
 */
export function now() {
  return performance.now();
}
