// A connector at the board's edge, put there wrong: its pads hang over the edge, or its opening faces into the board.
import type { Board, Pad, Part, Pt } from './board';
import type { Finding } from './rules';

/** Straight up, in the middle of the board or let into its edge: no opening that must reach over an edge. */
const UPRIGHT = /vertical|upright|top.?entry|straight|180.?deg|plug|male|mid.?mount|sink/i;

const mean = (ps: Pt[]) => ({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length });

/** How far from a point the outline lies in a direction (mm), or null when the ray meets none. */
function toEdge(b: Board, p: Pt, d: Pt): number | null {
  let best: number | null = null;
  for (const [a, c] of b.edges ?? []) {
    const ex = c.x - a.x, ey = c.y - a.y, den = d.x * ey - d.y * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((a.x - p.x) * ey - (a.y - p.y) * ex) / den, u = ((a.x - p.x) * d.y - (a.y - p.y) * d.x) / den;
    if (t > 0 && u >= 0 && u <= 1 && (best === null || t < best)) best = t;
  }
  return best;
}

/** Which way a USB socket opens: from its contacts towards its shell's legs. Null when the pads do not say. */
export function opening(p: Part): { dir: Pt; contacts: Pt; legs: Pt } | null {
  const pins = p.pads.filter((q) => /^([AB]?\d{1,2})$/.test(q.num) && !q.drill && q.net), legs = p.pads.filter((q) => /^(S\w*|SH\w*|MP|\d*)$/i.test(q.num) && q.drill || /^S/i.test(q.num));
  if (pins.length < 4 || legs.length < 2) return null;
  const a = mean(pins.map((q) => q.at)), z = mean(legs.map((q) => q.at)), dx = z.x - a.x, dy = z.y - a.y, d = Math.hypot(dx, dy);
  // The contacts stand in one row: the opening is square to it.
  const far = pins.reduce((m, q) => (Math.hypot(q.at.x - a.x, q.at.y - a.y) > Math.hypot(m.at.x - a.x, m.at.y - a.y) ? q : m)), rx = far.at.x - a.x, ry = far.at.y - a.y, r = Math.hypot(rx, ry);
  if (d < 1 || r < 1 || Math.abs(dx * rx + dy * ry) > 0.35 * d * r) return null;
  if (pins.some((q) => Math.abs((q.at.x - a.x) * ry - (q.at.y - a.y) * rx) / r > 0.6)) return null;
  const s = (dx * -ry + dy * rx) > 0 ? 1 : -1;
  return { dir: { x: (s * -ry) / r, y: (s * rx) / r }, contacts: a, legs: z };
}

const mm = (v: number) => `${v < 10 ? +v.toFixed(1) : Math.round(v)} mm`;
/** Made to reach over the edge, to be cut there, or to go on either side: gold fingers, castellated and reversible parts. */
const OVER_EDGE = /edge|finger|castell|reversible|cutout|PCIE|M\.?2|cherry|_MX|XIAO|nettie|testpoint|pogo|panel|mouse/i;

/** Outside the outline whichever way it is counted: an outline with a gap or a doubled line gives no such answer. */
function clearlyOff(b: Board, q: Pt): boolean {
  const n = [0, 0, 0, 0];
  for (const [a, c] of b.edges ?? []) {
    if ((a.y > q.y) !== (c.y > q.y)) n[q.x < a.x + ((q.y - a.y) * (c.x - a.x)) / (c.y - a.y) ? 0 : 1]!++;
    if ((a.x > q.x) !== (c.x > q.x)) n[q.y < a.y + ((q.x - a.x) * (c.y - a.y)) / (c.x - a.x) ? 2 : 3]!++;
  }
  return n.every((k) => k % 2 === 0);
}

/** How far a point is from the nearest line of the outline (mm). */
function edgeDistance(b: Board, q: Pt): number {
  let best = Infinity;
  for (const [a, c] of b.edges ?? []) {
    const ex = c.x - a.x, ey = c.y - a.y, t = Math.max(0, Math.min(1, ((q.x - a.x) * ex + (q.y - a.y) * ey) / (ex * ex + ey * ey || 1)));
    best = Math.min(best, Math.hypot(a.x + t * ex - q.x, a.y + t * ey - q.y));
  }
  return best;
}

/** The share of a pad that lies on the board. */
function onShare(b: Board, q: Pad): number {
  const a = ((q.rot ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  let n = 0;
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
    const u = (i / 5) * q.w, v = (j / 5) * q.h;
    if (!clearlyOff(b, { x: q.at.x + u * c + v * s, y: q.at.y - u * s + v * c })) n++;
  }
  return n / 25;
}

/** Pads that hang over the board's edge: their copper is cut off with the board, and the part cannot be soldered there. */
function overEdge(b: Board, p: Part): Finding | null {
  if (OVER_EDGE.test(`${p.lib} ${p.value}`) || !/^(U|IC|J|P|CN|CON|USB|SW|S|Q|D|X|Y|L|R|C)\d/i.test(p.ref) || p.dnp) return null;
  const pads = p.pads.filter((q) => q.num && q.net && !/^unconnected-/i.test(q.net) && !q.drill && q.layers.some((l) => /Cu/.test(l)));
  const off = pads.filter((q) => onShare(b, q) < 0.5);
  // A castellated module drawn as one part: each pin has a flat pad, and a plated hole that the edge cuts through.
  if (off.length >= 8 && off.every((q) => p.pads.some((h) => h.drill && h.num === q.num && Math.hypot(h.at.x - q.at.x, h.at.y - q.at.y) < 3))) return null;
  if (!off.length || (off.length === pads.length && !p.pads.some((q) => q.drill && onShare(b, q) > 0.5))) return null;
  // Off by a long way: several boards in one file, or an outline that is not closed.
  if (off.some((q) => edgeDistance(b, q.at) > 2)) return null;
  const nums = [...new Set(off.map((q) => q.num))];
  return {
    rule: 'wiring', severity: 'fail', nets: [...new Set(off.map((q) => q.net!))].slice(0, 6), at: off[0]!.at,
    title: `${p.ref}: ${nums.length > 1 ? `${nums.length} pads hang` : `pad ${nums[0]} hangs`} over the board edge`,
    detail: `${nums.length > 1 ? `Pads ${nums.slice(0, 8).join(', ')}${nums.length > 8 ? ' and more' : ''} of ${p.ref}${p.value ? ` (${p.value})` : ''} are` : `Pad ${nums[0]} of ${p.ref}${p.value ? ` (${p.value})` : ''} is`} mostly outside the board outline. The fab cuts that copper away, so the pins there have nothing to be soldered to. Move ${p.ref} onto the board, or move the outline.`,
  };
}

/** A USB socket lying flat whose opening faces the board instead of its edge: no plug can go in. */
function facesIn(b: Board, p: Part): Finding | null {
  const id = `${p.lib} ${p.value}`;
  if (!/USB_?-?(C|Micro|Mini)|USB-?4[01]\d\d|TYPE-?C|MICRO-?USB/i.test(id) || UPRIGHT.test(id) || p.dnp || !p.body) return null;
  const o = opening(p);
  if (!o) return null;
  const along = (q: Pt) => (q.x - o.contacts.x) * o.dir.x + (q.y - o.contacts.y) * o.dir.y;
  const ends = [along({ x: p.body.x0, y: p.body.y0 }), along({ x: p.body.x1, y: p.body.y1 })], front = Math.max(...ends), behind = -Math.min(...ends);
  // The body itself says the same: a flat socket reaches out over its opening, not over its contacts.
  if (front < 3 || front < behind + 1) return null;
  const out = toEdge(b, o.contacts, o.dir), back = toEdge(b, o.contacts, { x: -o.dir.x, y: -o.dir.y });
  if (out === null || back === null || out - front < 6) return null;
  const turned = back < 5;
  return {
    rule: 'wiring', severity: turned ? 'fail' : 'warn', nets: [], at: p.at,
    title: `${p.ref}: the USB socket opens ${turned ? 'into the board, not over its edge' : `onto the board, ${mm(out - front)} from the edge`}`,
    detail: `${p.ref} (${p.value || p.lib.split(':').pop()}) lies flat, and its opening faces ${mm(out - front)} of board${turned ? `, while its solder contacts are ${mm(back)} from the edge behind it` : ''}. The cable's plug is thicker than the socket, so the board stops it from going in. ${turned ? 'Turn the socket by 180°, with its opening at the edge.' : 'Move the socket to the edge, or cut the board away in front of it.'}`,
  };
}

export function connectorEdges(b: Board): Finding[] {
  if (!b.edges?.length || b.unplaced) return [];
  return b.parts.flatMap((p) => [overEdge(b, p), facesIn(b, p)].filter((f): f is Finding => !!f));
}
