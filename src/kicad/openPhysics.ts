/**
 * Closed-form stand-ins for Impedora's field solver and via model, for the open-source KiCad plugin.
 *
 * The plugin build (scripts/kicad-panel.mjs) points Board check's imports of the solver modules
 * (physics/traceModel, physics/traceLoss, physics/fieldSolver2d, physics/viaModel) here, so the plugin
 * ships with published textbook formulas and no solver code. The website keeps the field solver.
 *
 * Formulas:
 *  - Microstrip: Hammerstad-Jensen (1980), through physics/microstrip.
 *  - Stripline: Wheeler (1978) with thickness, through physics/stripline; offset stripline as the
 *    parallel combination of two centred striplines (Wadell, Transmission Line Design Handbook, 3.5.2).
 *  - Edge-coupled microstrip: Garg and Bahl (1979) capacitance model on top of Hammerstad-Jensen, with
 *    the facing sidewalls' capacitance added to the odd mode for copper thickness.
 *  - Edge-coupled stripline: Cohn (1955), through physics/stripline.
 *  - Grounded coplanar waveguide: Wadell 3.4.3 (conformal mapping, zero thickness).
 *  - Solder mask and dielectric over a buried microstrip: a filling factor added to εeff (fitted).
 *  - Loss: conductor loss by Wheeler's incremental inductance rule (1942) applied to the formulas above,
 *    with Huray roughness; dielectric loss from the filling factors with the Djordjevic-Sarkar wideband
 *    Debye model.
 *  - Vias: the barrel as loaded coaxial sections, with the unused barrel as open stubs.
 *
 * Expect a few percent against a field solver on ordinary boards; Full report on impedora.com runs the
 * field solver.
 */
import { C0, EPS0, MU0, RHO_CU } from '../physics/constants';
import { ellipK, kOverKp } from '../physics/math';
import { microstrip } from '../physics/microstrip';
import { stripline, coupledStripline } from '../physics/stripline';

// ---- Types the Board check rules use (same shapes as the solver modules) ----

export interface Dielectric { h: number; er: number; tanD: number }
export interface TraceStack {
  below: Dielectric[];
  above: Dielectric[];
  topPlane: boolean;
  fill?: { er: number; tanD: number };
  crossed: boolean;
  names?: { below: string; above?: string };
}
export interface TraceInput {
  stack: TraceStack;
  w: number;
  t: number;
  s?: number;
  mask?: { t: number; er: number; tanD: number; tBase?: number };
  narrow?: number;
  wideFace?: 'below' | 'above';
  coplanarGap?: number;
}
/** What the loss model needs of a mode: impedance, εeff, width and the share of the field in each material. */
export interface ModeSolution {
  z0: number;
  eeff: number;
  /** Strip width (m). */
  w: number;
  kind: 'microstrip' | 'stripline';
  /** dZ0/dn in air (Ω/m) as every conductor wall recedes: Wheeler's incremental inductance rule. */
  dzdn: number;
  /** Share of the field in each material, in the order of er/tanD below: air, slabs, mask. Sums to 1. */
  q: number[];
}
export type TraceGeometry = TraceInput;
export interface TraceField { diff: boolean; z: number; eeff: number; mode: ModeSolution; er: number[]; tanD: number[]; method: string }
export interface PairOdd { z: number; eeff: number; mode: ModeSolution; er: number[]; tanD: number[] }

const METHOD = 'Closed-form (Hammerstad-Jensen, Wheeler, Garg-Bahl, Cohn)';

// ---- Cross-section ----

/** Layers in series between the trace and a plane: one height and one εr with the same capacitance. */
function series(ls: Dielectric[]): { h: number; er: number } {
  const h = ls.reduce((a, l) => a + l.h, 0);
  const d = ls.reduce((a, l) => a + l.h / l.er, 0);
  return { h, er: h > 0 && d > 0 ? h / d : 1 };
}

function check(i: TraceInput) {
  if (!i.stack.below.length || i.stack.below.some((l) => !(l.h > 0))) throw new Error('The trace needs a dielectric between it and its reference plane.');
  if (i.stack.above.some((l) => !(l.h > 0))) throw new Error('Every dielectric layer needs a thickness.');
}

/** Materials in the order the loss setup reads them: air, slabs below then above, mask (1 when none). */
function materials(i: TraceInput): { er: number[]; tanD: number[] } {
  const slabs = [...i.stack.below, ...i.stack.above];
  return { er: [1, ...slabs.map((l) => l.er), i.mask?.er ?? 1], tanD: [0, ...slabs.map((l) => l.tanD), i.mask?.tanD ?? 0] };
}

/**
 * εeff added by solder mask (or other dielectric) of thickness tc over an outer-layer line: (εr,c − 1)·q.
 * q fitted to the field solver for FR-4-like boards (w/h 0.5 to 3, mask 10 to 30 µm): within 1.5% for one
 * trace and 3% for a pair. Odd modes keep more
 * of their field near the surface, hence the larger factor.
 */
function coverFill(tc: number, h: number, w: number, odd: boolean): number {
  if (!(tc > 0)) return 0;
  const a = odd ? MASK_ODD : MASK_SINGLE;
  return a.k * (1 - Math.exp(-a.p * tc / Math.min(h, w)));
}
export const MASK_SINGLE = { k: 0.2, p: 4.7 };
export const MASK_ODD = { k: 0.325, p: 5.4 };

/** Grounded coplanar waveguide: Z0 and εeff, copper thickness through
 * half of Gupta's thickness spread on the width and the gap (fitted: within 1.5% of the field solver). */
export const CPW_T = { a: 0.5 };
function cpwg(w0: number, g0: number, h: number, er: number, t = 0): { z0: number; eeff: number } {
  const dt = t > 0 ? CPW_T.a * ((1.25 * t) / Math.PI) * (1 + Math.log((4 * Math.PI * w0) / t)) : 0;
  const w = w0 + dt, g = Math.max(g0 - dt, g0 * 0.2);
  const k = w / (w + 2 * g);
  const k1 = Math.tanh((Math.PI * w) / (4 * h)) / Math.tanh((Math.PI * (w + 2 * g)) / (4 * h));
  const r = kOverKp(k1) / kOverKp(k); // K'(k)K(k1) / (K(k)K'(k1))
  const eeff = (1 + er * r) / (1 + r);
  const z0 = (60 * Math.PI) / Math.sqrt(eeff) / (kOverKp(k) + kOverKp(k1));
  return { z0, eeff };
}

interface Line { z0: number; eeff: number; kind: ModeSolution['kind']; qDiel: number; qMask: number }

/** One trace: Z0, εeff and the dielectric and mask filling factors. */
function single(i: TraceInput): Line {
  check(i);
  const w = Math.max(i.w - (i.narrow ?? 0) / 2, 1e-7), t = i.t;
  const lo = series(i.stack.below);
  if (i.stack.topPlane) {
    const up = series(i.stack.above);
    const er = (lo.h + up.h) / (lo.h / lo.er + up.h / up.er);
    const z = (h: number) => stripline(w, 2 * h + t, t, er).z0;
    const z0 = Math.abs(lo.h - up.h) < 1e-9 ? stripline(w, lo.h + up.h + t, t, er).z0 : (2 * z(lo.h) * z(up.h)) / (z(lo.h) + z(up.h));
    return { z0, eeff: er, kind: 'stripline', qDiel: 1, qMask: 0 };
  }
  const base = i.coplanarGap && i.coplanarGap > 0 ? cpwg(w, i.coplanarGap, lo.h, lo.er, t) : microstrip(w, lo.h, t, lo.er);
  let eeff = base.eeff, z0 = base.z0;
  // Dielectric over a buried microstrip, then mask over an outer one.
  const cover = series(i.stack.above);
  if (cover.h > 0) {
    const e = Math.exp((-2 * cover.h) / lo.h);
    const e2 = eeff * e + cover.er * (1 - e);
    z0 *= Math.sqrt(eeff / e2); eeff = e2;
  }
  let qMask = 0;
  if (i.mask && !(cover.h > 0)) {
    qMask = coverFill(i.mask.t, lo.h, w, false);
    const e2 = eeff + (i.mask.er - 1) * qMask;
    z0 *= Math.sqrt(eeff / e2); eeff = e2;
  }
  const qDiel = Math.min(1, Math.max(0, (eeff - 1 - (i.mask ? (i.mask.er - 1) * qMask : 0)) / Math.max(lo.er - 1, 1e-9)));
  return { z0, eeff, kind: 'microstrip', qDiel, qMask };
}

/** Garg-Bahl even and odd modes of an edge-coupled surface microstrip. */
function coupledMs(w: number, s: number, h: number, t: number, er: number): { even: { z0: number; eeff: number }; odd: { z0: number; eeff: number } } {
  const caps = (e: number) => {
    const ms = microstrip(w, h, t, e);
    const Cp = (EPS0 * e * w) / h;
    const Cf = 0.5 * (Math.sqrt(ms.eeff) / (C0 * ms.z0) - Cp);
    const A = Math.exp(-0.1 * Math.exp(2.33 - 2.53 * (w / h)));
    const Cf2 = (Cf / (1 + A * (h / s) * Math.tanh((8 * s) / h))) * Math.sqrt(e / ms.eeff);
    const k = s / h / (s / h + (2 * w) / h), kp = Math.sqrt(1 - k * k);
    const Cga = EPS0 * (ellipK(kp) / ellipK(k));
    const Cgd = ((EPS0 * e) / Math.PI) * Math.log(1 / Math.tanh((Math.PI * s) / (4 * h))) + 0.65 * Cf * ((0.02 * Math.sqrt(e)) / (s / h) + 1 - 1 / (e * e));
    // Odd mode: the strips' facing sidewalls see the virtual wall between them (thickness term).
    return { even: Cp + Cf + Cf2, odd: Cp + Cf + Cga + Cgd + (2 * EPS0 * t) / s };
  };
  const c = caps(er), a = caps(1);
  const mode = (C: number, Ca: number) => ({ z0: 1 / (C0 * Math.sqrt(C * Ca)), eeff: C / Ca });
  return { even: mode(c.even, a.even), odd: mode(c.odd, a.odd) };
}

/** Even and odd modes of an edge-coupled pair. */
function pair(i: TraceInput, which: 'even' | 'odd'): Line {
  check(i);
  const w = Math.max(i.w - (i.narrow ?? 0) / 2, 1e-7), s = Math.max(i.s ?? 0, 1e-7), t = i.t;
  const lo = series(i.stack.below);
  if (i.stack.topPlane) {
    const up = series(i.stack.above);
    const er = (lo.h + up.h) / (lo.h / lo.er + up.h / up.er);
    // Cohn is for zero thickness: take the strip's thickness off the spacing, as the single-trace
    // thickness correction does to first order.
    const z = (h: number) => { const r = coupledStripline(w, s, 2 * h + t, er); return which === 'odd' ? r.zodd : (r.zeven ?? r.zodd); };
    const tf = stripline(w, lo.h + up.h + t, t, er).z0 / stripline(w, lo.h + up.h + t, 0, er).z0;
    const z0 = (Math.abs(lo.h - up.h) < 1e-9 ? z(lo.h) : (2 * z(lo.h) * z(up.h)) / (z(lo.h) + z(up.h))) * tf;
    return { z0, eeff: er, kind: 'stripline', qDiel: 1, qMask: 0 };
  }
  const m = coupledMs(w, s, lo.h, t, lo.er)[which];
  let { z0, eeff } = m;
  const cover = series(i.stack.above);
  if (cover.h > 0) {
    const e = Math.exp((-2 * cover.h) / lo.h);
    const e2 = eeff * e + cover.er * (1 - e);
    z0 *= Math.sqrt(eeff / e2); eeff = e2;
  }
  let qMask = 0;
  if (i.mask && !(cover.h > 0)) {
    qMask = coverFill(i.mask.t, lo.h, Math.min(w, s), which === 'odd');
    const e2 = eeff + (i.mask.er - 1) * qMask;
    z0 *= Math.sqrt(eeff / e2); eeff = e2;
  }
  const qDiel = Math.min(1, Math.max(0, (eeff - 1 - (i.mask ? (i.mask.er - 1) * qMask : 0)) / Math.max(lo.er - 1, 1e-9)));
  return { z0, eeff, kind: 'microstrip', qDiel, qMask };
}

/** The field shares per material, in materials() order. */
function shares(i: TraceInput, l: Line): number[] {
  const slabs = [...i.stack.below, ...i.stack.above];
  const hs = slabs.reduce((a, x) => a + x.h, 0) || 1;
  const q = [Math.max(0, 1 - l.qDiel - l.qMask), ...slabs.map((x) => (l.qDiel * x.h) / hs), l.qMask];
  const sum = q.reduce((a, x) => a + x, 0) || 1;
  return q.map((x) => x / sum);
}

/** The same cross-section with every dielectric replaced by air, its walls receded by d. */
function airCopy(i: TraceInput, d: number): TraceInput {
  const air = (ls: Dielectric[], grow: number) => ls.map((l, k) => ({ h: l.h + (k === 0 ? grow : 0), er: 1, tanD: 0 }));
  return {
    ...i,
    stack: { ...i.stack, below: air(i.stack.below, 2 * d), above: air(i.stack.above, i.stack.topPlane ? 2 * d : 0) },
    w: i.w - 2 * d,
    t: Math.max(i.t - 2 * d, 0),
    s: i.s === undefined ? undefined : i.s + 2 * d,
    coplanarGap: i.coplanarGap ? i.coplanarGap + 2 * d : i.coplanarGap,
    mask: undefined,
  };
}
function dzdn(i: TraceInput, z: (x: TraceInput) => number): number {
  const d = 1e-3 * Math.min(i.w, ...(i.t > 0 ? [i.t] : []), ...i.stack.below.map((l) => l.h));
  return (z(airCopy(i, d)) - z(airCopy(i, 0))) / d;
}

function modeOf(i: TraceInput, l: Line, which: 'single' | 'even' | 'odd'): ModeSolution {
  const z = (x: TraceInput) => (which === 'single' ? single(x) : pair(x, which)).z0;
  return { z0: l.z0, eeff: l.eeff, w: Math.max(i.w - (i.narrow ?? 0) / 2, 1e-7), kind: l.kind, q: shares(i, l), dzdn: dzdn(i, z) };
}

// ---- The functions Board check calls ----

export function traceGeometry(i: TraceInput): { g: TraceGeometry; tanD: number[] } {
  return { g: i, tanD: materials(i).tanD };
}

/** One mode of the cross-section: a pair's even or odd mode when it has a gap, else the single trace. */
export function solveTraceModeCoarse(g: TraceGeometry, which: 'even' | 'odd' = 'odd'): ModeSolution {
  const l = g.s !== undefined ? pair(g, which) : single(g);
  return modeOf(g, l, g.s !== undefined ? which : 'single');
}
export const solveTraceMode = solveTraceModeCoarse;

export function solveTraceStack(i: TraceInput): TraceField {
  const { er, tanD } = materials(i);
  if (i.s !== undefined) {
    const o = pair(i, 'odd');
    return { diff: true, z: 2 * o.z0, eeff: o.eeff, mode: modeOf(i, o, 'odd'), er, tanD, method: METHOD };
  }
  const l = single(i);
  return { diff: false, z: l.z0, eeff: l.eeff, mode: modeOf(i, l, 'single'), er, tanD, method: METHOD };
}

export function pairOdd(i: TraceInput): PairOdd {
  const { er, tanD } = materials(i);
  const o = pair(i, 'odd');
  return { z: 2 * o.z0, eeff: o.eeff, mode: modeOf(i, o, 'odd'), er, tanD };
}
export const pairOddCoarse = pairOdd;

/** Secant search on log Z against log w for the width that hits a target (same as the solver's). */
export function widthForTarget(
  target: number,
  field: (w: number) => number,
  start: { w: number; z: number },
  guess = NaN,
  limits: { min: number; max: number } = { min: 1e-6, max: 0.05 },
): { w: number; z: number; solves: number; converged: boolean } {
  const pts = [start];
  const done = () => Math.abs(pts[pts.length - 1].z / target - 1) <= 2e-4;
  for (let it = 0; it < 12 && !done(); it++) {
    const q = pts[pts.length - 1];
    let next = it === 0 ? guess : NaN;
    if (pts.length >= 2) {
      const p = pts[pts.length - 2], slope = Math.log(q.z / p.z) / Math.log(q.w / p.w);
      if (slope < 0 && isFinite(slope)) next = q.w * Math.exp(Math.log(target / q.z) / slope);
    }
    if (!isFinite(next) || next <= 0) next = q.w * Math.pow(q.z / target, 1 / 0.6);
    next = Math.min(Math.max(next, q.w / 5, limits.min), q.w * 5, limits.max);
    if (Math.abs(next / q.w - 1) < 1e-7) break;
    let z: number;
    try { z = field(next); } catch { break; }
    pts.push({ w: next, z });
  }
  const last = pts[pts.length - 1];
  return { ...last, solves: pts.length - 1, converged: done() };
}

// ---- Loss ----

export interface LossSetup {
  er: number[];
  tanD: number[];
  fRef: number;
  w: number;
  t: number;
  rho?: number;
  roughness?: { model: 'huray'; rz: number } | { model: 'hammerstad'; rq: number } | { model: 'none' };
}
export interface LinePoint { f: number; z0: number; loss: number; lossC: number; lossD: number; alpha: number; kRough: number }

const NP_TO_DB = 20 / Math.LN10;
const F_LO = 1e3, F_HI = 1e12;
/** Djordjevic-Sarkar wideband Debye permittivity equal to er·(1 − j·tanD) at fRef: [ε′, ε″]. */
function widebandDebye(er: number, tanD: number, fRef: number, f: number): [number, number] {
  if (!(tanD > 0)) return [er, 0];
  const F = (x: number): [number, number] => [0.5 * Math.log((F_HI * F_HI + x * x) / (F_LO * F_LO + x * x)), Math.atan2(x, F_HI) - Math.atan2(x, F_LO)];
  const [re0, im0] = F(fRef);
  const a = (-er * tanD) / im0;
  const eInf = er - a * re0;
  const [re, im] = F(f);
  return [eInf + a * re, -a * im];
}
/** Huray cannonball (14 spheres of 0.06·Rz on a 36·r² tile), or Hammerstad, multiplier on Rs. */
function roughnessFactor(r: LossSetup['roughness'], skin: number): number {
  if (!r || r.model === 'none') return 1;
  if (r.model === 'hammerstad') return r.rq > 0 ? 1 + (2 / Math.PI) * Math.atan(1.4 * (r.rq / skin) ** 2) : 1;
  if (!(r.rz > 0)) return 1;
  const x = skin / (0.06 * r.rz);
  return 1 + (7 * Math.PI) / 3 / (1 + x + (x * x) / 2);
}
const ETA0 = MU0 * C0;

/** Attenuation at one frequency (dB/m): conductor plus dielectric. For a pair pass the odd mode. */
export function lineAt(m: ModeSolution, s: LossSetup, f: number): LinePoint {
  const rho = s.rho ?? RHO_CU;
  const skin = Math.sqrt(rho / (Math.PI * f * MU0));
  const rs = Math.sqrt(Math.PI * f * MU0 * rho);
  const kRough = roughnessFactor(s.roughness, skin);
  // Wheeler: R' = (Rs/η0)·dZ0,air/dn.
  const rAc = s.t > 0 ? ((rs * kRough) / ETA0) * Math.max(m.dzdn, 0) : 0;
  const rDc = s.t > 0 ? rho / (s.w * s.t) : 0;
  const R = Math.hypot(rDc, rAc);
  const ac = R / (2 * m.z0);
  let e2 = 0;
  for (let k = 0; k < m.q.length; k++) e2 += m.q[k] * widebandDebye(s.er[k] ?? 1, s.tanD[k] ?? 0, s.fRef, f)[1];
  const ad = ((Math.PI * f) / C0 / Math.sqrt(m.eeff)) * e2;
  return { f, z0: m.z0, alpha: ac + ad, loss: (ac + ad) * NP_TO_DB, lossC: ac * NP_TO_DB, lossD: ad * NP_TO_DB, kRough };
}

// ---- Vias ----

type Cx = readonly [number, number];
const cadd = (a: Cx, b: Cx): Cx => [a[0] + b[0], a[1] + b[1]];
const cmul = (a: Cx, b: Cx): Cx => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a: Cx, b: Cx): Cx => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
type ABCD = [Cx, Cx, Cx, Cx];
const cascade = (x: ABCD, y: ABCD): ABCD => [
  cadd(cmul(x[0], y[0]), cmul(x[1], y[2])), cadd(cmul(x[0], y[1]), cmul(x[1], y[3])),
  cadd(cmul(x[2], y[0]), cmul(x[3], y[2])), cadd(cmul(x[2], y[1]), cmul(x[3], y[3])),
];
/** Lossless line of impedance z and electrical length θ. */
const line = (z: number, th: number): ABCD => [[Math.cos(th), 0], [0, z * Math.sin(th)], [0, Math.sin(th) / z], [Math.cos(th), 0]];

export interface StackLayer { kind: 'copper' | 'dielectric'; t: number; er?: number; plane?: boolean }
export interface PhysViaInput {
  layers: StackLayer[];
  from: number;
  to: number;
  drill: number;
  pad: number;
  padTo?: number;
  antipad: number;
  backdrill: boolean;
  stub?: number;
  tanD?: number;
  diff?: boolean;
  pitch?: number;
  ground?: { n: number; dist: number };
  groundExtra?: { x: number; y: number }[];
  z0?: number;
  [k: string]: unknown;
}
export interface PhysViaResult { ok: true; points: { f: number; s11: number; s21: number }[]; fValid: number; method: string }
export interface PhysViaError { ok: false; message: string }

/** Loading constants, fitted to Impedora's field-solved via model on 4 to 10 layer FR-4 stacks with ground vias. */
export const VIA_FIT = { pad: 0.25, plane: 1, ret: 1.5, cav: 0.5 };

/**
 * A via between two signal layers, as a chain of barrel sections, one per dielectric layer: each a coaxial
 * line to its return path (the antipad edge, scaled, or the nearest ground via; for a pair, the odd mode of
 * the two barrels if lower), with each copper layer adding shunt capacitance (a pad to the planes next to
 * it, or the barrel's fringe through a plane's antipad). The barrel above and below the two layers hangs
 * off them as open stubs. Where the signal passes between two planes it pays the plane pair's radial-line
 * impedance, R = μ0·ω·h/4 for a cavity of height h with no ground via near (Wheeler), shunted by the
 * ground vias around it. S11 and S21 in dB from 0 to fMax. Stub notches and loss land within a few GHz and
 * a few tenths of a dB of the field-solved model on ordinary stacks, erring toward flagging; Full report on
 * impedora.com has the field-solved numbers.
 */
export function physicsVia(p: PhysViaInput, fMax: number, n = 200): PhysViaResult | PhysViaError {
  const L = p.layers;
  if (!L[p.from] || !L[p.to] || p.from === p.to) return { ok: false, message: 'Pick two different layers.' };
  if (L[p.from].plane || L[p.to].plane) return { ok: false, message: 'One of the chosen layers is a reference plane.' };
  if (!(p.antipad > p.drill)) return { ok: false, message: 'The antipad must be larger than the drill.' };
  const r = p.drill / 2, Ra = p.antipad / 2;
  const gd = (p.groundExtra ?? []).map((g) => Math.hypot(g.x, g.y)).filter((d) => d > r * 1.05);
  const Rr = Math.min(Ra * VIA_FIT.ret, ...gd);
  const erAt = (i: number) => (L[i]?.kind === 'dielectric' ? L[i].er ?? 4.3 : 4.3);
  const zBarrel = (er: number) => {
    let z = (60 / Math.sqrt(er)) * Math.log(Rr / r);
    if (p.diff && p.pitch && p.pitch > p.drill) z = Math.min(z, (60 / Math.sqrt(er)) * Math.acosh(p.pitch / p.drill));
    return z;
  };
  const shuntC = (i: number) => {
    const l = L[i], e = (erAt(i - 1) + erAt(i + 1)) / 2;
    if (l.plane) return (VIA_FIT.plane * 2 * Math.PI * EPS0 * e * 2 * (Ra - r)) / Math.log(Ra / r);
    const area = Math.PI * ((p.pad / 2) ** 2 - r * r);
    return (VIA_FIT.pad * EPS0 * e * Math.max(area, 0)) / Math.min(L[i - 1]?.t ?? 1, L[i + 1]?.t ?? 1);
  };
  const [a, b] = p.from < p.to ? [p.from, p.to] : [p.to, p.from];
  // Backdrilled: the barrel ends p.stub below the lower layer.
  let end = L.length - 1;
  if (p.backdrill) {
    let left = Math.max(p.stub ?? 0, 0); end = b;
    for (let i = b + 1; i < L.length && left > 0; i++) { end = i; left -= L[i].t; }
  }
  // Plane pairs the signal crosses: both planes strictly between the two layers.
  const planes = L.map((l, i) => (l.kind === 'copper' && l.plane ? i : -1)).filter((i) => i > a && i < b);
  const cavities: number[] = [];
  for (let k = 1; k < planes.length; k++) cavities.push(L.slice(planes[k - 1] + 1, planes[k]).reduce((h, l) => h + l.t, 0));
  const gAvg = gd.length ? Math.exp(gd.reduce((x, d) => x + Math.log(d), 0) / gd.length) : 0;
  const cavity = (h: number, w: number): Cx => {
    const zpp: Cx = [(VIA_FIT.cav * MU0 * w * h) / 4, 0];
    if (!gd.length) return zpp;
    const zg: Cx = [0, ((w * MU0 * h) / (2 * Math.PI * gd.length)) * Math.log(gAvg / r)];
    return cdiv(cmul(zpp, zg), cadd(zpp, zg));
  };
  const z0 = p.z0 && p.z0 > 0 ? p.z0 : 50;
  const one: ABCD = [[1, 0], [0, 0], [0, 0], [1, 0]];
  const section = (i0: number, i1: number, w: number): ABCD => {
    let m = one;
    for (let i = i0; i <= i1; i++) {
      const l = L[i];
      if (l.kind === 'dielectric') { const er = l.er ?? 4.3; m = cascade(m, line(zBarrel(er), ((w * Math.sqrt(er)) / C0) * l.t)); }
      else m = cascade(m, [[1, 0], [0, 0], [0, (w * shuntC(i)) / (i === i0 || i === i1 ? 2 : 1)], [1, 0]]);
    }
    return m;
  };
  const points: { f: number; s11: number; s21: number }[] = [];
  const dB = (x: Cx) => 20 * Math.log10(Math.max(Math.hypot(x[0], x[1]), 1e-15));
  for (let k = 1; k <= n; k++) {
    const f = (fMax * k) / n, w = 2 * Math.PI * f;
    let m = section(a, b, w);
    for (const h of cavities) m = cascade(m, [[1, 0], cavity(h, w), [0, 0], [1, 0]]);
    if (end > b) { const s = section(b, end, w); m = cascade(m, [[1, 0], [0, 0], cdiv(s[2], s[0]), [1, 0]]); }
    if (a > 0) { const s = section(0, a, w); m = cascade([[1, 0], [0, 0], cdiv(s[2], s[3]), [1, 0]], m); }
    const [A, B, C, D] = m;
    const bz = cdiv(B, [z0, 0]), cz: Cx = [C[0] * z0, C[1] * z0];
    const den = cadd(cadd(A, bz), cadd(cz, D));
    const s21 = cdiv([2, 0], den);
    const s11 = cdiv([A[0] + bz[0] - cz[0] - D[0], A[1] + bz[1] - cz[1] - D[1]], den);
    points.push({ f, s11: dB(s11), s21: dB(s21) });
  }
  return { ok: true, points, fValid: fMax, method: 'Loaded barrel with open stubs (closed form)' };
}
