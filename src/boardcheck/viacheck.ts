/**
 * A via on the board, as the Via page's model sees it: its stackup, the layers it connects, its drill
 * and pad from the file, its antipad measured from the plane pours around it, its partner via when it
 * carries a pair, and the ground vias near it. Then the same 3D-checked via model the Via page runs.
 */
import type { Board, Pt, Via, Zone } from './board';
import { inPolyFast, polyBox } from './board';
import { DEFAULT_TAND, type Layer } from '../state/stack';
import { physicsVia, type PhysViaInput } from '../physics/viaModel';

export interface ViaCheck {
  /** Insertion loss at the check frequency (dB, positive). */
  loss: number;
  /** Return loss at the check frequency (dB, positive). */
  rl: number;
  /** The stub notch: the deepest dip of S21 in the sweep, when it is a real dip (below −10 dB). */
  notch: number | null;
  /** Up to this frequency the model is checked against 3D for a via like this one (Hz). */
  fValid: number;
  /** What was read from the board, for the finding's text. */
  antipad: number; // mm
  ground: number; // ground vias within GROUND_R
  diff: boolean;
  pitch: number; // mm
  /** A pair whose two antipads merge into one hole, modelled one via at a time. */
  merged: boolean;
}

const GROUND_R = 2.5; // mm: ground vias farther than this carry little of the return current
const MAX_GROUND = 6;

/** Diameter of the hole cut around a via in a plane pour (mm), or null when no pour surrounds it. */
export function antipadAt(zones: Zone[], at: Pt, pad: number): number | null {
  const polys = zones.flatMap((z) => z.polys).filter((p) => {
    const { x0, x1, y0, y1 } = polyBox(p);
    return at.x > x0 - 3 && at.x < x1 + 3 && at.y > y0 - 3 && at.y < y1 + 3;
  });
  if (!polys.length) return null;
  const N = 16, inCopper = (r: number) => {
    let hit = 0;
    for (let i = 0; i < N; i++) {
      const a = (2 * Math.PI * i) / N, q = { x: at.x + r * Math.cos(a), y: at.y + r * Math.sin(a) };
      if (polys.some((p) => inPolyFast(q, p))) hit++;
    }
    // Most directions in copper: the edge of the hole. A trace leaving through the antipad keeps a few out.
    return hit >= N * 0.6;
  };
  // Coarse steps to find the edge, then fine ones back from it.
  const r0 = Math.max(pad / 2, 0.05);
  for (let r = r0 + 0.1; r <= 2.05; r += 0.1) {
    if (!inCopper(r)) continue;
    let lo = Math.max(r0, r - 0.1);
    for (let f = lo + 0.02; f <= r + 1e-9; f += 0.02) if (inCopper(f)) return 2 * (f - 0.01);
    return 2 * (r - 0.01);
  }
  return null;
}

const cache = new Map<string, ViaCheck | null>();

/**
 * Run the via model on one via of a fast net. `partner`: the other half of its pair, if any.
 * `layersUsed`: the copper layers its tracks connect, top first. Null when the model cannot be set up
 * (no plane around the via, or it connects a plane layer).
 */
export function checkVia(b: Board, layers: Layer[], planeNet: Record<string, string>, v: Via, layersUsed: string[], partner: Via | null, zDiff: number, zSingle: number, f: number): ViaCheck | null {
  const idx = (name: string) => layers.findIndex((l) => l.kind === 'copper' && l.name === name);
  const from = idx(layersUsed[0]), to = idx(layersUsed[layersUsed.length - 1]);
  if (from < 0 || to < 0 || from === to || layers[from].plane || layers[to].plane) return null;

  // The antipad: the hole in each plane the barrel crosses, the median of them.
  const holes: number[] = [];
  for (const [name, net] of Object.entries(planeNet)) {
    const a = antipadAt(b.zones.filter((z) => z.layer === name && z.net === net), v.at, v.size);
    if (a !== null) holes.push(a);
  }
  if (!holes.length) return null;
  holes.sort((x, y) => x - y);
  // Rounded to 0.05 mm, finer than a fab holds it, so vias alike share the model's field solve.
  const antipad = Math.round(holes[Math.floor(holes.length / 2)] / 0.05) * 0.05;

  // A pair's two vias side by side: the model's x axis runs from one to the other. When their antipads
  // merge into one hole (common), the model has no shape for it: each via is then modelled on its own,
  // which keeps the stub's notch, the part that matters here.
  const near = !!partner && Math.hypot(partner.at.x - v.at.x, partner.at.y - v.at.y) < 2.5;
  const run = (diff: boolean): ViaCheck | null | 'overlap' => {
    const o = diff ? { x: (v.at.x + partner!.at.x) / 2, y: (v.at.y + partner!.at.y) / 2 } : v.at;
    const pitch = diff ? Math.hypot(partner!.at.x - v.at.x, partner!.at.y - v.at.y) : 0;
    if (diff && pitch < antipad) return 'overlap';
    const ang = diff ? Math.atan2(partner!.at.y - v.at.y, partner!.at.x - v.at.x) : 0;
    const rot = (q: Pt) => { const dx = q.x - o.x, dy = q.y - o.y; return { x: dx * Math.cos(-ang) - dy * Math.sin(-ang), y: dx * Math.sin(-ang) + dy * Math.cos(-ang) }; };
    // Ground vias: through vias of a plane's net near the signal via(s).
    const planeNets = new Set(Object.values(planeNet));
    const ground = b.vias
      .filter((g) => planeNets.has(g.net) && g.kind === 'through')
      .map((g) => ({ g, d: Math.hypot(g.at.x - o.x, g.at.y - o.y) }))
      .filter(({ d }) => d > (v.size + 0.1) / 2 + pitch / 2 && d <= GROUND_R + pitch / 2)
      .sort((x, y) => x.d - y.d).slice(0, MAX_GROUND)
      .map(({ g }) => rot(g.at));
    const key = JSON.stringify([layers.map((l) => [l.t, l.er, l.plane, l.tanD]), from, to, v.drill, v.size, antipad.toFixed(2), diff, pitch.toFixed(2), ground.map((g) => [g.x.toFixed(2), g.y.toFixed(2)]), zDiff, zSingle, Math.round(f / 1e8)]);
    if (cache.has(key)) return cache.get(key)!;
    const tanDs = layers.filter((l) => l.kind === 'dielectric').map((l) => l.tanD ?? DEFAULT_TAND);
    const input: PhysViaInput = {
      layers: layers.map((l) => ({ kind: l.kind, t: l.t, er: l.er, plane: !!l.plane })),
      from, to,
      drill: v.drill * 1e-3, pad: v.size * 1e-3, antipad: antipad * 1e-3,
      backdrill: false,
      tanD: tanDs.reduce((s, x) => s + x, 0) / Math.max(tanDs.length, 1),
      diff, pitch: pitch * 1e-3,
      ground: { n: 0, dist: 1e-3 },
      groundExtra: ground.map((g) => ({ x: g.x * 1e-3, y: g.y * 1e-3 })),
      z0: partner ? zDiff / 2 : zSingle,
    };
    // A notch matters up to about twice the check frequency; past that it only needs to be found as absent.
    const r = physicsVia(input, Math.min(Math.max(2.5 * f, 10e9), 50e9), 50);
    if (!r.ok) { cache.set(key, null); return null; }
    const at = (fq: number) => {
      const p = r.points;
      let i = p.findIndex((x) => x.f >= fq);
      if (i <= 0) i = i < 0 ? p.length - 1 : 1;
      const a = p[i - 1], c = p[i], t = (fq - a.f) / (c.f - a.f || 1);
      return { s11: a.s11 + t * (c.s11 - a.s11), s21: a.s21 + t * (c.s21 - a.s21) };
    };
    const min = r.points.reduce((m, x) => (x.s21 < m.s21 ? x : m), r.points[0]);
    const s = at(f);
    const out: ViaCheck = { loss: -s.s21, rl: -s.s11, notch: min.s21 < -10 ? min.f : null, fValid: r.fValid, antipad, ground: ground.length, diff, pitch, merged: near && !diff };
    if (cache.size > 200) cache.clear();
    cache.set(key, out);
    return out;
  };
  const first = near ? run(true) : run(false);
  const res = first === 'overlap' ? run(false) : first;
  return res === 'overlap' ? null : res;
}

