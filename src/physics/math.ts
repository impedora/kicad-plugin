/** Complete elliptic integral of the first kind K(k), modulus k, via the AGM. */
export function ellipK(k: number): number {
  if (k < 0 || k >= 1) return k >= 1 ? Infinity : NaN;
  let a = 1;
  let b = Math.sqrt(1 - k * k);
  for (let i = 0; i < 50 && Math.abs(a - b) > 1e-15 * a; i++) {
    const an = (a + b) / 2;
    b = Math.sqrt(a * b);
    a = an;
  }
  return Math.PI / (2 * a);
}

/** K(k) / K(k'), where k' = √(1 − k²). */
export function kOverKp(k: number): number {
  return ellipK(k) / ellipK(Math.sqrt(1 - k * k));
}

/**
 * Find x in [lo, hi] where f(x) = target, for f monotonically DECREASING in x
 * (e.g. impedance vs trace width). Geometric bisection, suits values spanning decades.
 */
export function solveDecreasing(target: number, f: (x: number) => number, lo: number, hi: number): number {
  for (let i = 0; i < 100; i++) {
    const mid = Math.sqrt(lo * hi);
    if (f(mid) > target) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(lo * hi);
}

// ---- minimal complex numbers + ABCD two-port algebra ----
export type Cx = readonly [number, number];
export const cx = (re: number, im = 0): Cx => [re, im];
export const add = (a: Cx, b: Cx): Cx => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Cx, b: Cx): Cx => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: Cx, b: Cx): Cx => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
export const div = (a: Cx, b: Cx): Cx => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
export const abs = (a: Cx) => Math.hypot(a[0], a[1]);

/** ABCD matrix [A, B, C, D]. */
export type ABCD = readonly [Cx, Cx, Cx, Cx];
export const cascade = (x: ABCD, y: ABCD): ABCD => [
  add(mul(x[0], y[0]), mul(x[1], y[2])),
  add(mul(x[0], y[1]), mul(x[1], y[3])),
  add(mul(x[2], y[0]), mul(x[3], y[2])),
  add(mul(x[2], y[1]), mul(x[3], y[3])),
];
export const shunt = (y: Cx): ABCD => [cx(1), cx(0), y, cx(1)];
export const series = (z: Cx): ABCD => [cx(1), z, cx(0), cx(1)];

/** S11, S21 of a reciprocal 2-port from its ABCD matrix, both ports referenced to real z0. */
export function abcdToS(m: ABCD, z0: number): { s11: Cx; s21: Cx } {
  const [A, B, C, D] = m;
  const Bz = div(B, cx(z0));
  const Cz = mul(C, cx(z0));
  const den = add(add(A, Bz), add(Cz, D));
  return { s11: div(sub(add(A, Bz), add(Cz, D)), den), s21: div(cx(2), den) };
}

export const dB = (mag: number) => 20 * Math.log10(Math.max(mag, 1e-15));

// ---- more complex helpers (used by Bessel functions and the via network) ----
export const scale = (a: Cx, s: number): Cx => [a[0] * s, a[1] * s];
export const neg = (a: Cx): Cx => [-a[0], -a[1]];
export const cexp = (a: Cx): Cx => { const e = Math.exp(a[0]); return [e * Math.cos(a[1]), e * Math.sin(a[1])]; };
export const clog = (a: Cx): Cx => [Math.log(Math.hypot(a[0], a[1])), Math.atan2(a[1], a[0])];
export const csqrt = (a: Cx): Cx => { const r = Math.hypot(a[0], a[1]); const re = Math.sqrt((r + a[0]) / 2); const im = Math.sign(a[1] || 1) * Math.sqrt(Math.max(0, (r - a[0]) / 2)); return [re, im]; };
export const conj = (a: Cx): Cx => [a[0], -a[1]];
export const J = cx(0, 1); // imaginary unit (engineering j)

/** Solve A·x = b for complex dense A (n ≤ ~50) by Gaussian elimination with partial pivoting. */
export function csolve(A: Cx[][], b: Cx[]): Cx[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (abs(M[r][c]) > abs(M[p][c])) p = r;
    if (abs(M[p][c]) === 0) throw new Error('csolve: singular matrix');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = div(M[r][c], M[c][c]);
      if (f[0] === 0 && f[1] === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] = sub(M[r][k], mul(f, M[c][k]));
    }
  }
  const x: Cx[] = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s = sub(s, mul(M[r][k], x[k]));
    x[r] = div(s, M[r][r]);
  }
  return x;
}

/** Inverse of a small complex matrix. */
export function cinv(A: Cx[][]): Cx[][] {
  const n = A.length;
  const cols = Array.from({ length: n }, (_, j) => csolve(A, Array.from({ length: n }, (_, i) => cx(i === j ? 1 : 0))));
  return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => cols[j][i]));
}
