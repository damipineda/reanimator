// Single source of time for the simulation, allows testability.
export function now() {
  return performance.now();
}
