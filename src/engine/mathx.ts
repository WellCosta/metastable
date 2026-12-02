// Deterministic cosine using range reduction and a Taylor series (basic arithmetic only).
const TWO_PI = 6.283185307179586;

export function cosDet(x: number): number {
  let r = x - TWO_PI * Math.floor(x / TWO_PI); // [0, 2pi)
  if (r > Math.PI) r = TWO_PI - r; // cos is symmetric
  const r2 = r * r;
  let term = 1;
  let sum = 1;
  for (let n = 1; n < 30; n++) {
    term *= -r2 / ((2 * n - 1) * (2 * n));
    sum += term;
    if (Math.abs(term) < 1e-17) break;
  }
  return sum;
}
