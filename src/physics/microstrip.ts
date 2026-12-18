import { ETA0 } from './constants';
import type { LineResult, PairResult } from './types';

const HJ_SOURCE =
  'E. Hammerstad, Ø. Jensen, "Accurate Models for Microstrip Computer-Aided Design", IEEE MTT-S Int. Microwave Symp. Digest, 1980, pp. 407–409.';

/** Zero-thickness impedance in air, Z01(u), u = w/h. */
function z01(u: number): number {
  const f = 6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / u, 0.7528));
  return (ETA0 / (2 * Math.PI)) * Math.log(f / u + Math.sqrt(1 + 4 / (u * u)));
}

/** Static effective permittivity, zero thickness. */
function eeff0(u: number, er: number): number {
  const a =
    1 +
    (1 / 49) * Math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) +
    (1 / 18.7) * Math.log(1 + (u / 18.1) ** 3);
  const b = 0.564 * Math.pow((er - 0.9) / (er + 3), 0.053);
  return (er + 1) / 2 + ((er - 1) / 2) * Math.pow(1 + 10 / u, -a * b);
}

/**
 * Surface microstrip, static (quasi-TEM) characteristic impedance.
 * @param w trace width (m)  @param h dielectric height to plane (m)
 * @param t copper thickness (m), 0 allowed  @param er substrate relative permittivity
 */
export function microstrip(w: number, h: number, t: number, er: number): LineResult {
  const notes: string[] = [];
  const u = w / h;
  let u1 = u;
  let ur = u;
  if (t > 0) {
    const tn = t / h;
    const coth = 1 / Math.tanh(Math.sqrt(6.517 * u));
    const du1 = (tn / Math.PI) * Math.log(1 + (4 * Math.E) / (tn * coth * coth));
    const dur = 0.5 * (1 + 1 / Math.cosh(Math.sqrt(er - 1))) * du1;
    u1 = u + du1;
    ur = u + dur;
  }
  const eer = eeff0(ur, er);
  const z0 = z01(ur) / Math.sqrt(eer);
  const eeff = eer * (z01(u1) / z01(ur)) ** 2;

  if (u < 0.01 || u > 100) notes.push(`w/h = ${u.toFixed(3)} is outside 0.01–100, the range the model was fitted to.`);
  if (er > 128) notes.push('εr above 128 is outside the fitted range.');
  if (t / h > 0.2) notes.push('Copper thickness above 0.2·h: thickness correction becomes approximate.');
  notes.push('Static result: ignores solder mask (lowers Z by a few Ω), trapezoidal etch, dispersion and Dk vs frequency.');
  return { z0, eeff, method: 'Hammerstad-Jensen (1980)', source: HJ_SOURCE, notes };
}

/**
 * Edge-coupled surface microstrip, IPC-2141 coupling approximation on top of the
 * Hammerstad-Jensen single-ended impedance. Flagged as approximate in the UI.
 */
export function coupledMicrostripIPC(w: number, s: number, h: number, t: number, er: number): PairResult {
  const se = microstrip(w, h, t, er);
  const zdiff = 2 * se.z0 * (1 - 0.48 * Math.exp((-0.96 * s) / h));
  return {
    zdiff,
    zodd: zdiff / 2,
    z0: se.z0,
    eeff: se.eeff,
    method: 'Hammerstad-Jensen Z₀ + IPC-2141 coupling factor',
    source: 'IPC-2141A, Design Guide for High-Speed Controlled Impedance Circuit Boards (2004). Single-ended Z₀ from ' + HJ_SOURCE,
    notes: [
      'Empirical coupling factor: expect several % error, more for tight coupling (s < h).',
      ...se.notes,
    ],
  };
}
