// Deterministic randomness and math.
//
// Only basic IEEE arithmetic, Math.imul, Math.floor/round/sqrt and bit operations are used:
// those are exactly specified, so results are identical across browsers.
// Math.log / Math.exp / Math.pow are implementation-approximated, so we ship our own.

export type RngState = [number, number, number, number];

export function seedFrom(str: string): RngState {
  // cyrb128
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

/** sfc32: advances the state array in place, returns a float in [0, 1). */
export function next(s: RngState): number {
  let a = s[0], b = s[1], c = s[2], d = s[3];
  a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
  let t = (a + b) | 0;
  a = b ^ (b >>> 9);
  b = (c + (c << 3)) | 0;
  c = (c << 21) | (c >>> 11);
  d = (d + 1) | 0;
  t = (t + d) | 0;
  c = (c + t) | 0;
  s[0] = a >>> 0; s[1] = b >>> 0; s[2] = c >>> 0; s[3] = d >>> 0;
  return (t >>> 0) / 4294967296;
}

const LN2 = 0.6931471805599453;

export function ln(x: number): number {
  if (!(x > 0)) return x === 0 ? -Infinity : NaN;
  if (x === Infinity) return Infinity;
  let e = 0;
  let m = x;
  while (m >= 2) { m /= 2; e++; }
  while (m < 1) { m *= 2; e--; }
  // ln(m) = 2 * atanh(z), z = (m-1)/(m+1) in [0, 1/3)
  const z = (m - 1) / (m + 1);
  const z2 = z * z;
  let term = z;
  let sum = 0;
  for (let k = 1; k < 60; k += 2) {
    const add = term / k;
    sum += add;
    if (add < 1e-18) break;
    term *= z2;
  }
  return 2 * sum + e * LN2;
}

export function exp(x: number): number {
  if (x !== x) return NaN;
  if (x > 709) return Infinity;
  if (x < -745) return 0;
  const k = Math.round(x / LN2);
  const r = x - k * LN2;
  let term = 1;
  let sum = 1;
  for (let n = 1; n < 40; n++) {
    term *= r / n;
    sum += term;
    if (Math.abs(term) < 1e-18) break;
  }
  let scale = 1;
  if (k > 0) for (let i = 0; i < k; i++) scale *= 2;
  else for (let i = 0; i < -k; i++) scale /= 2;
  return sum * scale;
}

export function pow(base: number, e: number): number {
  if (base === 0) return e === 0 ? 1 : 0;
  return exp(e * ln(base));
}

export function exponential(s: RngState, mean: number): number {
  return -mean * ln(1 - next(s));
}

export function normal(s: RngState): number {
  // Marsaglia polar method: needs ln and sqrt only.
  for (;;) {
    const u = 2 * next(s) - 1;
    const v = 2 * next(s) - 1;
    const q = u * u + v * v;
    if (q > 0 && q < 1) return u * Math.sqrt((-2 * ln(q)) / q);
  }
}

const Z99 = 2.3263478740408408;

/** Log-normal sample described by its median (p50) and p99. */
export function lognormal(s: RngState, p50: number, p99: number): number {
  if (p50 <= 0) return 0;
  if (!(p99 > p50)) return p50;
  const sigma = (ln(p99) - ln(p50)) / Z99;
  return p50 * exp(sigma * normal(s));
}

/** Cumulative distribution of a Zipf law over n keys. */
export function zipfCdf(n: number, s: number): number[] {
  const w: number[] = [];
  let total = 0;
  for (let i = 1; i <= n; i++) {
    const v = pow(i, -s);
    total += v;
    w.push(total);
  }
  return w.map((v) => v / total);
}

export function pickCdf(cdf: number[], u: number): number {
  let lo = 0, hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < u) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** cyrb53-style string hash, returned as 13-14 hex digits. */
export function hashString(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
