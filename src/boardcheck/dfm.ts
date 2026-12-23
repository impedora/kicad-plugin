// Will the fab make it? The board's thinnest traces, smallest vias and holes, and copper nearest the edge,
// against JLCPCB's published standard process (most hobby boards are ordered there, and KiCad's default
// rules let a board through that JLCPCB rejects or charges extra for). One finding per kind, with the count
// and the worst. Boards that name another fab, and blind and micro vias (HDI, priced apart), are left alone.
import type { Board, Pt } from './board';
import { base } from './intent';
import type { Finding } from './rules';

/** JLCPCB standard capabilities (jlcpcb.com/capabilities/pcb-capabilities), 1 oz copper. */
const JLC = {
  track: (layers: number) => (layers <= 2 ? 0.127 : 0.0889), // 5 mil, 3.5 mil
  viaDrill: (layers: number) => (layers <= 2 ? 0.3 : 0.2),
  viaPad: (layers: number) => (layers <= 2 ? 0.5 : 0.4), // 0.45 preferred, 0.4 the limit
  edge: 0.2, // trace to outline (routed)
};

function segDist(p: Pt, q: Pt, a: Pt, c: Pt): number {
  const pt = (x: Pt, s: Pt, e: Pt) => {
    const dx = e.x - s.x, dy = e.y - s.y, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((x.x - s.x) * dx + (x.y - s.y) * dy) / l)) : 0;
    return Math.hypot(x.x - s.x - t * dx, x.y - s.y - t * dy);
  };
  const cross = (o: Pt, u: Pt, v: Pt) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  if (cross(a, c, p) * cross(a, c, q) < 0 && cross(p, q, a) * cross(p, q, c) < 0) return 0;
  return Math.min(pt(p, a, c), pt(q, a, c), pt(a, p, q), pt(c, p, q));
}

/** The point of track a–c nearest the edge segment: where the finding is marked. */
function closestOn(a: Pt, c: Pt, [e0, e1]: [Pt, Pt]): Pt {
  const on = (x: Pt, s: Pt, e: Pt) => {
    const dx = e.x - s.x, dy = e.y - s.y, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((x.x - s.x) * dx + (x.y - s.y) * dy) / l)) : 0;
    return { x: s.x + t * dx, y: s.y + t * dy };
  };
  const cands = [a, c, on(e0, a, c), on(e1, a, c)];
  const dist = (p: Pt) => { const q = on(p, e0, e1); return Math.hypot(p.x - q.x, p.y - q.y); };
  return cands.reduce((m, p) => (dist(p) < dist(m) ? p : m));
}

export function fabLimits(b: Board): Finding[] {
  const out: Finding[] = [];
  if (b.unplaced || (b.stackupName && !/JLC/i.test(b.stackupName))) return out;
  const n = b.copper.length;
  const where = `JLCPCB's standard ${n <= 2 ? '1-2' : 'multilayer'} process`;
  // Dense boards (8 layers and up) are ordered on advanced processes: notes there.
  const sev = n >= 8 ? 'info' as const : 'warn' as const;
  const plural = (k: number, one: string, many: string) => (k === 1 ? one : many);

  const minW = JLC.track(n);
  // A few under the limit is a slip; most of the board under it is a design for a finer process: a note to check the fab offers it.
  const sevOf = (k: number, of: number) => (n >= 8 || k > 0.3 * of ? 'info' as const : sev);
  const thin = b.tracks.filter((t) => t.w > 0 && t.w < minW - 1e-3);
  if (thin.length) {
    const w = Math.min(...thin.map((t) => t.w)), t = thin.find((x) => x.w === w)!;
    const nets = [...new Set(thin.map((x) => x.net).filter(Boolean))];
    out.push({ rule: 'fab', severity: sevOf(thin.length, b.tracks.length), title: `${thin.length} ${plural(thin.length, 'trace', 'traces')} under ${minW} mm, the thinnest ${w} mm`, detail: `${where} makes traces down to ${minW} mm (${n <= 2 ? '5 mil' : '3.5 mil'}); ${nets.slice(0, 4).map(base).join(', ')}${nets.length > 4 ? ` and ${nets.length - 4} more nets` : ''} run thinner. They are outside the standard process: JLCPCB may ask to change them or quote them apart. Set the netclass and Board Setup minimums to ${minW} mm and widen them.`, nets: nets.slice(0, 8), at: { x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 } });
  }

  const through = b.vias.filter((v) => v.kind === 'through');
  const dMin = JLC.viaDrill(n), pMin = JLC.viaPad(n);
  const small = through.filter((v) => v.drill > 0 && (v.drill < dMin - 1e-4 || v.size < pMin - 1e-4));
  if (small.length) {
    const v = small.reduce((m, x) => (x.drill < m.drill || (x.drill === m.drill && x.size < m.size) ? x : m));
    out.push({ rule: 'fab', severity: sevOf(small.length, through.length), title: `${small.length} ${plural(small.length, 'via', 'vias')} under ${dMin}/${pMin} mm, the smallest ${v.drill}/${v.size} mm`, detail: `${where} drills vias down to ${dMin} mm with a ${pMin} mm pad${n <= 2 ? '' : ' (0.45 mm preferred)'}. ${small.length} ${plural(small.length, 'via is', 'vias are')} smaller, down to a ${v.drill} mm hole in a ${v.size} mm pad: ${n <= 2 ? 'smaller ones are outside its standard two-layer process' : 'smaller ones cost extra'}. Set Board Setup → Constraints and the netclass via size to ${dMin}/${pMin} mm.`, nets: [...new Set(small.map((x) => x.net).filter(Boolean))].slice(0, 8), at: v.at });
  }

  const edges = b.edges ?? [];
  if (edges.length) {
    const close: { d: number; net: string; at: Pt }[] = [];
    for (const t of b.tracks) {
      let d = Infinity, near: [Pt, Pt] | undefined;
      for (const [a, c] of edges) { const e = segDist(t.a, t.b, a, c) - t.w / 2; if (e < d) { d = e; near = [a, c]; } }
      if (d < JLC.edge - 1e-4) close.push({ d, net: t.net, at: closestOn(t.a, t.b, near!) });
    }
    if (close.length) {
      const c = close.reduce((m, x) => (x.d < m.d ? x : m));
      const nets = [...new Set(close.map((x) => x.net).filter(Boolean))];
      out.push({ rule: 'fab', severity: sev, title: `${close.length} ${plural(close.length, 'trace', 'traces')} within ${JLC.edge} mm of the board edge`, detail: `JLCPCB routes the outline with a tolerance of about ±0.2 mm and asks for ${JLC.edge} mm between copper and the edge. ${nets.slice(0, 4).map(base).join(', ')}${nets.length > 4 ? ' and more' : ''} come closer, down to ${Math.max(0, c.d).toFixed(2)} mm: the router can cut them or leave them exposed. Pull them back (or set Board Setup → Constraints → Copper to edge clearance).`, nets: nets.slice(0, 8), at: c.at });
    }
  }
  return out;
}
