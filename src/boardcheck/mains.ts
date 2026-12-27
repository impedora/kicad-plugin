// Mains spacing: the gap on the board between mains copper (L, N) and the other side of the line, and
// between mains and the low-voltage copper someone can touch. On a hobby board with an HLK-PM01 or a relay,
// a ground pour flooded up to the AC pins is the first thing a reviewer circles.
//
// Measured straight across the surface on each copper layer (clearance); a slot cut between the two
// lengthens the path along the board (creepage), so a gap with a slot across it is left alone. Only
// boards that show they are on mains (a fuse, varistor, transformer or AC-DC module on a mains-named net)
// are checked, and the low-voltage side only when something isolates it.
import type { Board, Part, Pt } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { railVolts } from './ratings';

const MAINS = /^~?(L|N|L[123]|LINE|LIVE|NEUTRAL|PHASE|MAINS|AC[-_]?(L|N|1|2|IN|LINE|NEUTRAL|LIVE)|AC|VAC|[LN][-_](IN|OUT|FUSED|LOAD|RELAY|SW)|LINE[-_]?(IN|OUT)|(230|220|240|120|110|115)V?_?AC|AC_?(230|220|120)V?)$/i;
const LINE = /^~?(L|L[123]|LINE\w*|LIVE\w*|PHASE|AC[-_]?(L|LINE|LIVE)|L[-_]\w+|AC1)$/i;
const NEUTRAL = /^~?(N|NEUTRAL\w*|AC[-_]?(N|NEUTRAL)|N[-_]\w+|AC2)$/i;
/** A part that only a mains board has on its mains nets. */
const MAINS_PART = /HLK-?\w|IRM-?\d|RAC\d|AC.?DC|VARISTOR|MOV|VDR|S\d{2}K\d|FUSE|TRANSFORMER|\bX[12]\b|LNK\d|VIPER|TNY\d|TOP\d{3}|\bTRIAC|BT1\d{2}|MOC30|RELAY/i;
/** Parts that isolate the low-voltage side from mains: a module, transformer, optocoupler or relay. */
const ISOLATOR = /HLK-?\w|IRM-?\d|RAC\d|AC.?DC|TRANSFORMER|TRAFO|OPTO|PC817|EL817|LTV|TLP\d|MOC30|H11|RELAY|SRD-|HF\d|G5[LV]|G3MB|SSR|AQ[HGWZ]|CPC1|ZMPT|ACS7\d\d|HCPL|ISO\d{4}|ADUM|SI8[67]|\bY[12]\b/i;
/** Protective earth: insulated from mains by basic insulation only. */
const EARTH = /^(EARTH|PE|PROTECTIVE_?EARTH|CHASSIS|FG|GNDCHASSIS|SHIELD)$/i;

type Seg = { a: Pt; b: Pt; r: number };
type Shape = { net: string; ref?: string; layers: string[] | '*'; segs: Seg[]; box: { x0: number; y0: number; x1: number; y1: number } };

function segDist(p: Pt, q: Pt, a: Pt, b: Pt): number {
  const pt = (c: Pt, s: Pt, e: Pt) => {
    const dx = e.x - s.x, dy = e.y - s.y, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((c.x - s.x) * dx + (c.y - s.y) * dy) / l)) : 0;
    return Math.hypot(c.x - s.x - t * dx, c.y - s.y - t * dy);
  };
  const cross = (o: Pt, u: Pt, v: Pt) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  const d1 = cross(a, b, p), d2 = cross(a, b, q), d3 = cross(p, q, a), d4 = cross(p, q, b);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(pt(p, a, b), pt(q, a, b), pt(a, p, q), pt(b, p, q));
}
const crosses = (p: Pt, q: Pt, a: Pt, b: Pt) => {
  const cross = (o: Pt, u: Pt, v: Pt) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  return cross(a, b, p) * cross(a, b, q) < 0 && cross(p, q, a) * cross(p, q, b) < 0;
};

function shapes(b: Board, keep: (net: string) => boolean): Shape[] {
  const out: Shape[] = [];
  const add = (net: string, layers: string[] | '*', segs: Seg[], ref?: string) => {
    // A loop, not Math.min(...xs): a zone outline with 100 000 points overflows the call stack as arguments.
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const s of segs) for (const p of [s.a, s.b]) { box.x0 = Math.min(box.x0, p.x - s.r); box.y0 = Math.min(box.y0, p.y - s.r); box.x1 = Math.max(box.x1, p.x + s.r); box.y1 = Math.max(box.y1, p.y + s.r); }
    out.push({ net, ref, layers, segs, box });
  };
  for (const t of b.tracks) if (keep(t.net)) add(t.net, [t.layer], t.mid ? [{ a: t.a, b: t.mid, r: t.w / 2 }, { a: t.mid, b: t.b, r: t.w / 2 }] : [{ a: t.a, b: t.b, r: t.w / 2 }]);
  for (const v of b.vias) if (keep(v.net)) add(v.net, '*', [{ a: v.at, b: v.at, r: v.size / 2 }]);
  for (const p of b.parts) for (const q of p.pads) {
    if (!keep(q.net)) continue;
    // A pad as a capsule along its long side: exact for ovals and circles, within a corner's rounding for rectangles.
    const rot = ((q.rot ?? 0) * Math.PI) / 180, long = Math.max(q.w, q.h), short = Math.min(q.w, q.h);
    const ax = q.w >= q.h ? rot : rot + Math.PI / 2, h = (long - short) / 2;
    const d = { x: Math.cos(ax) * h, y: -Math.sin(ax) * h };
    add(q.net, q.layers.includes('*.Cu') ? '*' : q.layers, [{ a: { x: q.at.x - d.x, y: q.at.y - d.y }, b: { x: q.at.x + d.x, y: q.at.y + d.y }, r: short / 2 }], p.ref);
  }
  for (const z of b.zones) if (keep(z.net)) for (const poly of z.polys) add(z.net, [z.layer], poly.map((p, i) => ({ a: p, b: poly[(i + 1) % poly.length], r: 0 })));
  return out;
}

/** The closest approach of two copper shapes on a shared layer, edge to edge, with where it is. */
function gap(s: Shape, t: Shape, copper: string[]): { d: number; p: Pt; q: Pt; layer: string } | null {
  const ls = (x: Shape) => (x.layers === '*' ? copper : x.layers);
  const shared = ls(s).filter((l) => ls(t).includes(l));
  if (!shared.length) return null;
  let best: { d: number; p: Pt; q: Pt; layer: string } | null = null;
  for (const u of s.segs) for (const v of t.segs) {
    const d = segDist(u.a, u.b, v.a, v.b) - u.r - v.r;
    if (!best || d < best.d) best = { d, p: { x: (u.a.x + u.b.x) / 2, y: (u.a.y + u.b.y) / 2 }, q: { x: (v.a.x + v.b.x) / 2, y: (v.a.y + v.b.y) / 2 }, layer: shared[0] };
  }
  return best;
}

export function mainsSpacing(b: Board): Finding[] {
  const mains = new Set(b.nets.filter((n) => MAINS.test(base(n))));
  if (!mains.size) return [];
  const on = (p: Part) => p.pads.some((q) => mains.has(q.net));
  const evidence = b.parts.filter((p) => on(p) && (MAINS_PART.test(`${p.value} ${p.lib}`) || /^(F|RV|VDR|MOV|T|PS)\d/i.test(p.ref)));
  if (!evidence.length) return [];
  // 230 V unless the board says 120 V; IPC-2221B, external and uncoated, for the peak (325 V: 2.5 mm; 170 V: 1.25 mm).
  const us = [...mains].some((n) => /1[12][05]V/i.test(n)) || b.parts.some((p) => /1[12][05]\s?V\s?AC/i.test(p.value));
  const vrms = us ? 120 : 230, ln = us ? 1.25 : 2.5;
  // Reinforced insulation to the touchable side: IEC 62368-1 at 250 V, pollution degree 2, FR-4 (group IIIb): 5 mm along the surface.
  const reinforced = 5;
  // The low-voltage side is safe to touch only if nothing but an isolator (module, transformer, opto, relay,
  // Y capacitor) joins it to mains. A net mains reaches through resistors, diodes, a dropper capacitor or a
  // non-isolated converter is live itself, and is left out.
  const live = new Set(mains), queue = [...mains];
  const byNet = new Map<string, Part[]>();
  for (const p of b.parts) for (const q of p.pads) if (q.net) byNet.set(q.net, [...(byNet.get(q.net) ?? []), p]);
  while (queue.length) {
    for (const p of byNet.get(queue.pop()!) ?? []) {
      if (ISOLATOR.test(`${p.value} ${p.lib}`) || /^(T|K|TR)\d/.test(p.ref)) continue;
      for (const q of p.pads) if (q.net && !live.has(q.net)) { live.add(q.net); queue.push(q.net); }
    }
  }
  const earth = (n: string) => EARTH.test(base(n));
  const low = (n: string) => !!n && !live.has(n) && !earth(n) && (GND.test(base(n)) || ((railVolts(n) ?? 99) > 0 && (railVolts(n) ?? 99) <= 60));
  const all = shapes(b, (n) => mains.has(n) || low(n) || earth(n));
  const ms = all.filter((s) => mains.has(s.net)), lvs = all.filter((s) => low(s.net)), pes = all.filter((s) => earth(s.net));
  const near = (s: Shape, t: Shape, m: number) => s.box.x0 - m < t.box.x1 && t.box.x0 - m < s.box.x1 && s.box.y0 - m < t.box.y1 && t.box.y0 - m < s.box.y1;
  const slotted = (p: Pt, q: Pt) => (b.edges ?? []).some(([a, c]) => crosses(p, q, a, c));
  const worst = new Map<string, { d: number; p: Pt; q: Pt; layer: string; a: string; z: string }>();
  const look = (s: Shape, t: Shape, kind: string, m: number) => {
    // Two pads of one part (a terminal block, an AC-DC module, a relay) are spaced by its maker.
    if (s.ref && s.ref === t.ref) return;
    if (!near(s, t, m)) return;
    const g = gap(s, t, b.copper);
    if (!g || g.d >= m || g.d < 0 || slotted(g.p, g.q)) return;
    const key = `${kind}|${s.net}|${t.net}`;
    if (!worst.has(key) || g.d < worst.get(key)!.d) worst.set(key, { ...g, a: s.net, z: t.net });
  };
  const side = (n: string) => (LINE.test(base(n)) ? 'L' : NEUTRAL.test(base(n)) ? 'N' : '');
  for (const s of ms) for (const t of ms) if (side(s.net) === 'L' && side(t.net) === 'N') look(s, t, 'ln', ln);
  for (const s of ms) for (const t of lvs) look(s, t, 'lv', reinforced);
  for (const s of ms) for (const t of pes) look(s, t, 'pe', 2.5);
  const out: Finding[] = [];
  const said = new Set<string>();
  for (const [key, g] of [...worst].sort((x, y) => x[1].d - y[1].d)) {
    // One finding per pair of net names: a sheet used twice has its own copy of each net.
    const name = `${key.slice(0, 2)}|${base(g.a)}|${base(g.z)}`;
    if (said.has(name)) continue;
    said.add(name);
    const at = { x: (g.p.x + g.q.x) / 2, y: (g.p.y + g.q.y) / 2 };
    const mm = g.d.toFixed(2);
    if (key.startsWith('ln')) out.push({
      rule: 'mains', severity: 'warn', title: `${base(g.a)} to ${base(g.z)}: ${mm} mm on ${g.layer}`,
      detail: `Mains line and neutral come within ${mm} mm of each other on ${g.layer}. For ${vrms} V AC (${Math.round(vrms * Math.SQRT2)} V peak) IPC-2221B asks at least ${ln} mm between external, uncoated conductors, and a surge or dirt closes a smaller gap. Widen it, or cut a slot between them.`,
      nets: [g.a, g.z], at,
    });
    else if (key.startsWith('pe')) out.push({
      rule: 'mains', severity: 'warn', title: `${base(g.a)} to ${base(g.z)}: ${mm} mm on ${g.layer}`,
      detail: `Mains (${base(g.a)}) comes within ${mm} mm of protective earth (${base(g.z)}) on ${g.layer}. That gap is basic insulation, which at 250 V asks about 2.5 mm along the board (IEC 62368-1, pollution degree 2, FR-4). Widen it, or cut a slot.`,
      nets: [g.a, g.z], at,
    });
    else out.push({
      rule: 'mains', severity: g.d < 2.5 ? 'fail' : 'warn', title: `${base(g.a)} to ${base(g.z)}: ${mm} mm on ${g.layer}`,
      detail: `Mains (${base(g.a)}) comes within ${mm} mm of low-voltage copper (${base(g.z)}) on ${g.layer}. The low-voltage side is meant to be safe to touch, so the gap is the insulation: reinforced insulation at 250 V asks about ${reinforced} mm along the board (IEC 62368-1, pollution degree 2, FR-4)${g.d < 2.5 ? `, and ${mm} mm is under even basic insulation's 2.5 mm` : ''}. Pull the pour or trace back, or cut a slot under the gap. The exact figure is the one your product's standard sets.`,
      nets: [g.a, g.z], at,
    });
  }
  return out;
}
