/** Utilisation above which work starts to slow down (services and databases). */
export const OVERLOAD_KNEE = 0.8;

/**
 * Service-time multiplier at a given utilisation (0..1): 1 up to the knee, then growing with the
 * square of the excess, scaled by the node's `slowK`.
 */
export function overloadSlowdown(utilization: number, slowK: number): number {
  const over = Math.max(0, utilization - OVERLOAD_KNEE);
  return 1 + slowK * over * over;
}
