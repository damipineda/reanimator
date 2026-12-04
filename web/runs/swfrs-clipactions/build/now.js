/**
 * Single time source for the simulation.
 * All elapsed-time consumers must call this instead of Date.now() or performance.now() directly.
 * Returns milliseconds since page load (monotonic).
 */
let _start = performance.now();
export function now() {
  return performance.now() - _start;
}
