import { ETA0 } from './constants';
import { kOverKp } from './math';
import type { LineResult, PairResult } from './types';

const COHN = 'S. B. Cohn, "Characteristic Impedance of the Shielded-Strip Transmission Line", IRE Trans. MTT, vol. 2, 1954, pp. 52–57.';
const WHEELER = 'H. A. Wheeler, "Transmission-Line Properties of a Strip Line Between Parallel Planes", IEEE Trans. MTT, vol. 26, no. 11, 1978, pp. 866–876.';
const COHN_COUPLED = 'S. B. Cohn, "Shielded Coupled-Strip Transmission Line", IRE Trans. MTT, vol. 3, 1955, pp. 29–38.';

/**
 * Centred stripline, zero-thickness strip. Exact (conformal mapping).
 * Z0 = η0/(4√εr) · K(k)/K(k'), k = sech(πw/2b). (η0/4 = 94.18 Ω; the textbook 30π rounds η0 to 120π.)
 * @param b plane-to-plane spacing (m)
 */
export function striplineExact(w: number, b: number, er: number): LineResult {
  const k = 1 / Math.cosh((Math.PI * w) / (2 * b));
  const z0 = (ETA0 / 4 / Math.sqrt(er)) * kOverKp(k);
  return { z0, eeff: er, method: 'Conformal mapping (exact, t = 0)', source: COHN, notes: ['Exact for a zero-thickness strip centred between planes in a uniform dielectric.'] };
}

/** Centred stripline with finite copper thickness (Wheeler 1978). */
export function stripline(w: number, b: number, t: number, er: number): LineResult {
  if (t <= 0) return striplineExact(w, b, er);
  const notes: string[] = [];
  const x = t / b;
  const m = 2 / (1 + ((2 / 3) * x) / (1 - x));
  const dW = (x / (Math.PI * (1 - x))) * (1 - 0.5 * Math.log((x / (2 - x)) ** 2 + Math.pow((0.0796 * x) / (w / b + 1.1 * x), m)));
  const wp = w / (b - t) + dW; // W'/(b − t)
  const A = 8 / Math.PI / wp;
  const z0 = (ETA0 / (4 * Math.PI) / Math.sqrt(er)) * Math.log(1 + (4 / Math.PI / wp) * (A + Math.sqrt(A * A + 6.27)));
  if (x > 0.25) notes.push(`t/b = ${x.toFixed(2)} > 0.25: thickness correction loses accuracy.`);
  if (w / (b - t) < 0.05) notes.push('Very narrow trace (w/(b−t) < 0.05): check against the exact t = 0 value.');
  notes.push('Assumes the trace is centred and the dielectric is uniform (εr above = below).');
  return { z0, eeff: er, method: 'Wheeler (1978), finite thickness', source: WHEELER, notes };
}

/**
 * Edge-coupled centred stripline, zero-thickness strips. Exact (Cohn 1955).
 * Z0e,o = η0/(4√εr) · K(k'e,o)/K(ke,o); ke = tanh(πw/2b)·tanh(π(w+s)/2b), ko = tanh(πw/2b)·coth(π(w+s)/2b).
 */
export function coupledStripline(w: number, s: number, b: number, er: number): PairResult {
  const a = Math.tanh((Math.PI * w) / (2 * b));
  const c = Math.tanh((Math.PI * (w + s)) / (2 * b));
  const k = ETA0 / 4 / Math.sqrt(er);
  const zeven = k / kOverKp(a * c);
  const zodd = k / kOverKp(a / c);
  return {
    zdiff: 2 * zodd,
    zodd,
    zeven,
    zcm: zeven / 2,
    eeff: er,
    method: 'Cohn (1955), exact for t = 0',
    source: COHN_COUPLED,
    notes: ['Exact for zero-thickness strips. Real copper lowers Z, often 5–15% in thin cores.'],
  };
}
