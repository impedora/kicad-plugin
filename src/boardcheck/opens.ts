// Pads of one net that no copper joins. A maker's finished boards had no battery input that way: the pour was pinched
// beside the reverse-polarity FET and never reached its drain, and the design rule check of the day said nothing, since
// the zone's outline covered the pad. On 110 boards this agrees with KiCad 10's own list of unconnected items.
import { meetsPoly, polyBox, segGap, type Board, type Pad, type Part, type Pt } from './board';
import type { Finding } from './rules';
import { DEVBOARD } from './design';

/** A piece of copper: a line with a width (a track, a via, a pad along its longer side), or a filled shape. */
export interface Piece { layers: Set<string> | null; x0: number; x1: number; y0: number; y1: number; a: Pt; c: Pt; r: number; poly?: Pt[]; line?: Pt[]; pad?: { p: Part; q: Pad } }

export interface Split {
  net: string;
  /** The pads of each separate piece of the net, the largest first. */
  groups: { p: Part; q: Pad }[][];
  /** All the copper of each piece, in the same order. */
  copper: Piece[][];
}

const SLACK = 0.01;
/** The narrowest gap that stays open on a finished board, well under any fab's minimum of about 0.1 mm. */
const ETCH = 0.05;
/** Under this the gap is the rounding of the file, or copper drawn to touch. */
const TOUCHING = 0.02;

function line(a: Pt, c: Pt, r: number, layers: Set<string> | null): Piece {
  return { layers, a, c, r, x0: Math.min(a.x, c.x) - r, x1: Math.max(a.x, c.x) + r, y0: Math.min(a.y, c.y) - r, y1: Math.max(a.y, c.y) + r };
}

function padPiece(p: Part, q: Pad): Piece {
  const all = q.layers.some((l) => l === '*.Cu' || l === 'F&B.Cu') || (q.drill ?? 0) > 0;
  const layers = all ? null : new Set(q.layers), o = q.mid ?? q.at, t = (-(q.rot ?? 0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const at = (x: number, y: number) => ({ x: o.x + x * c - y * s, y: o.y + x * s + y * c });
  if (!q.round) return { ...filled([at(-q.w / 2, -q.h / 2), at(q.w / 2, -q.h / 2), at(q.w / 2, q.h / 2), at(-q.w / 2, q.h / 2)], layers), pad: { p, q } };
  const d = (q.w - q.h) / 2;
  return { ...(d >= 0 ? line(at(-d, 0), at(d, 0), q.h / 2, layers) : line(at(0, d), at(0, -d), q.w / 2, layers)), pad: { p, q } };
}

function filled(poly: Pt[], layers: Set<string> | null, r = 0): Piece {
  const b = polyBox(poly);
  return { layers, a: poly[0]!, c: poly[0]!, r, x0: b.x0 - r, x1: b.x1 + r, y0: b.y0 - r, y1: b.y1 + r, poly };
}

/** Whether the line from a to c comes within d of a piece's box. */
const nearBox = (a: Pt, c: Pt, b: Piece, d: number) => Math.min(a.x, c.x) <= b.x1 + d && Math.max(a.x, c.x) >= b.x0 - d && Math.min(a.y, c.y) <= b.y1 + d && Math.max(a.y, c.y) >= b.y0 - d;

/**
 * How far apart two pieces of copper are, on a layer they share (Infinity when they share none). When only gaps under
 * `within` matter, the edges further off are skipped: two pours of a few thousand edges each would take seconds.
 */
export function apart(m: Piece, n: Piece, within = Infinity): number {
  if (m.layers && n.layers && ![...m.layers].some((l) => n.layers!.has(l))) return Infinity;
  if (touch(m, n)) return 0;
  const edges = (x: Piece): [Pt, Pt][] => (x.poly ? x.poly.map((q, i) => [q, x.poly![(i + 1) % x.poly!.length]!]) : [[x.a, x.c]]);
  let d = Infinity;
  const lim = within + m.r + n.r, e = edges(n).filter(([u, v]) => nearBox(u, v, m, lim));
  for (const [a, c] of edges(m)) if (nearBox(a, c, n, lim)) for (const [u, v] of e) {
    if (Math.min(u.x, v.x) - Math.max(a.x, c.x) > lim || Math.min(a.x, c.x) - Math.max(u.x, v.x) > lim || Math.min(u.y, v.y) - Math.max(a.y, c.y) > lim || Math.min(a.y, c.y) - Math.max(u.y, v.y) > lim) continue;
    d = Math.min(d, segGap(a, c, u, v));
  }
  return Math.max(0, d - m.r - n.r);
}

function touch(m: Piece, n: Piece): boolean {
  if (m.layers && n.layers && ![...m.layers].some((l) => n.layers!.has(l))) return false;
  if (m.poly && n.poly) {
    const [s, l] = m.poly.length < n.poly.length ? [m.poly, n.poly] : [n.poly, m.poly], box = l === m.poly ? m : n;
    const r = m.r + n.r + SLACK;
    return s.some((q, i) => nearBox(q, s[(i + 1) % s.length]!, box, r) && meetsPoly(q, s[(i + 1) % s.length]!, r, l)) || meetsPoly(l[0]!, l[0]!, SLACK, s);
  }
  if (m.poly) return meetsPoly(n.a, n.c, n.r + m.r + SLACK, m.poly);
  if (n.poly) return meetsPoly(m.a, m.c, m.r + n.r + SLACK, n.poly);
  return segGap(m.a, m.c, n.a, n.c) <= m.r + n.r + SLACK;
}

const meet = (m: Piece, n: Piece) => m.x0 <= n.x1 + SLACK && n.x0 <= m.x1 + SLACK && m.y0 <= n.y1 + SLACK && n.y0 <= m.y1 + SLACK && touch(m, n);

/** The nets whose pads fall into two or more pieces of copper. Pads with one number in one part are joined inside it. */
export function splitNets(b: Board): Split[] {
  const by = new Map<string, Piece[]>();
  const add = (net: string, p: Piece) => { if (!net || !isFinite(p.x0 + p.x1 + p.y0 + p.y1)) return; const l = by.get(net); if (l) l.push(p); else by.set(net, [p]); };
  // A pad drawn as a dot stands for a shape the file keeps elsewhere (footprints converted from EAGLE).
  for (const p of b.parts) for (const q of p.pads) if (q.layers.some((l) => /\.Cu$/.test(l)) && Math.max(q.w, q.h) > 0.05) add(q.net, padPiece(p, q));
  const pads = new Map([...by].map(([n, ps]) => [n, ps.length]));
  const wide = (n: string) => (pads.get(n) ?? 0) > 1 && !b.unfilled?.includes(n);
  const near = (n: string, pts: Pt[]) => by.get(n)!.some((x) => pts.some((q) => q.x > x.x0 - 1 && q.x < x.x1 + 1 && q.y > x.y0 - 1 && q.y < x.y1 + 1));
  const order = new Map(b.copper.map((l, i) => [l, i]));
  for (const t of b.tracks) if (wide(t.net)) { const on = new Set([t.layer]); if (t.mid) { add(t.net, line(t.a, t.mid, t.w / 2, on)); add(t.net, line(t.mid, t.b, t.w / 2, on)); } else add(t.net, line(t.a, t.b, t.w / 2, on)); }
  for (const v of b.vias) if (wide(v.net)) {
    const i = order.get(v.from) ?? -1, j = order.get(v.to) ?? -1;
    add(v.net, line(v.at, v.at, v.size / 2, v.kind === 'through' || i < 0 || j < 0 ? null : new Set(b.copper.slice(Math.min(i, j), Math.max(i, j) + 1))));
  }
  for (const z of b.zones) if (wide(z.net)) for (const p of z.polys) add(z.net, filled(p, new Set([z.layer]), z.pen));
  // Copper with no net in the file (a drawn antenna, a logo) may join the pads it touches, whatever their net.
  const stray = (b.drawn ?? []).filter((d) => !d.nets.length);
  for (const d of [...(b.drawn ?? []), ...stray.map((d) => ({ ...d, nets: [...pads.keys()].filter((n) => near(n, d.pts)) }))]) for (const n of d.nets) if (wide(n)) {
    const on = d.layers.includes('*.Cu') ? null : new Set(d.layers);
    if (d.full) add(n, filled(d.pts, on, d.w / 2));
    else for (let i = 1; i < d.pts.length; i++) add(n, line(d.pts[i - 1]!, d.pts[i]!, d.w / 2, on));
  }
  // Tracks and vias the file gives no net (a board converted from Altium) carry current all the same: each run of them
  // belongs to every net it touches.
  const bare = [
    ...b.tracks.filter((t) => !t.net).map((t) => line(t.a, t.b, t.w / 2, new Set([t.layer]))),
    ...b.vias.filter((v) => !v.net).map((v) => line(v.at, v.at, v.size / 2, null)),
  ];
  if (bare.length && bare.length < 5000) {
    const left = new Set(bare);
    while (left.size) {
      const run = [left.values().next().value!];
      left.delete(run[0]!);
      for (let i = 0; i < run.length; i++) for (const x of left) if (meet(run[i]!, x)) { run.push(x); left.delete(x); }
      for (const [n, ps] of by) if (wide(n) && ps.some((x) => run.some((r) => meet(r, x)))) ps.push(...run);
    }
  }
  const out: Split[] = [];
  for (const [net, ps] of by) {
    if (!wide(net)) continue;
    const up = ps.map((_, i) => i);
    const root = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]!]!; return i; };
    const join = (i: number, j: number) => { up[root(i)] = root(j); };
    const same = new Map<Part, Map<string, number>>();
    ps.forEach((x, i) => {
      if (!x.pad || !x.pad.q.num) return;
      const m = same.get(x.pad.p) ?? new Map<string, number>();
      same.set(x.pad.p, m);
      const j = m.get(x.pad.p.joined?.find((g) => g.includes(x.pad!.q.num))?.[0] ?? x.pad.q.num);
      if (j === undefined) m.set(x.pad.p.joined?.find((g) => g.includes(x.pad!.q.num))?.[0] ?? x.pad.q.num, i); else join(i, j);
    });
    // Left to right, each piece against those that still reach it.
    const line = ps.map((_, i) => i).sort((i, j) => ps[i]!.x0 - ps[j]!.x0);
    let live: number[] = [];
    for (const i of line) {
      const m = ps[i]!;
      live = live.filter((j) => ps[j]!.x1 >= m.x0 - SLACK);
      for (const j of live) { const n = ps[j]!; if (n.y1 >= m.y0 - SLACK && n.y0 <= m.y1 + SLACK && root(i) !== root(j) && touch(m, n)) join(i, j); }
      live.push(i);
    }
    const g = new Map<number, Piece[]>();
    ps.forEach((x, i) => { const r = root(i), l = g.get(r); if (l) l.push(x); else g.set(r, [x]); });
    const own = (l: Piece[]) => l.flatMap((x) => (x.pad ? [x.pad] : []));
    const copper = [...g.values()].filter((l) => l.some((x) => x.pad)).sort((x, y) => own(y).length - own(x).length);
    if (copper.length > 1) out.push({ net, groups: copper.map(own), copper });
  }
  return out;
}

const CONNECTOR = /^(J|P|CN|CON|USB|X)\d/i;
const LONE = /TestPoint|MountingHole|Fiducial|Logo|NetTie|SolderJumper/i;
const base = (n: string) => n.replace(/^.*\//, '') || n;
const pin = (x: { p: Part; q: Pad }) => `${x.p.ref || x.p.value} pin ${x.q.num || '(unnumbered)'}`;

const GROUND = /GND|VSS|^VEE|^V-$/;
/** The return of a converter's switches: its signal ground does not stand in for it. */
const POWER_GROUND = /PGND|SMPS|GND_?P$/;
/** The metal under a chip or behind it, which belongs to one of its pins: which one, the name does not say. */
const METAL = /^(EP|EXP|E?PAD|TAB|THERMAL.*|)$/;
/** Pins with nothing behind them, and those that are only tied to a supply or ground because they are not used: a free port pin, an output nobody reads. */
const EMPTY = /^(NC|N\/C|DNC|DNU|NIC|MP)$/, SPARE = /^(RE?SV\w*|RSVD\w*|RESERVED|(GP)?IO_?\d+|GPIO\w*|P[A-K]\d+|P\d+[._]\d+|PG|PGOOD|PWRGD|\w*INT\d?)$/;
const chip = (p: Part) => /^(U|IC|PS|VR|REG)\d/i.test(p.ref) && !/tactile|button/i.test(p.lib);
/** The two returns of a converter module, one conductor on all but the isolated ones. */
const RETURN = /^(-V?(IN|OUT)|V?(IN|OUT)-)$/;
/** A pin's name without the number KiCad adds where several share it (VDD_36, VIN-_VIN-), or that the maker of a symbol gave the supply pins (VDD1, GND2). */
const pinName = (q: Pad) => { const f = (q.fn ?? '').toUpperCase(); return f.endsWith(`_${q.num.toUpperCase()}`) ? f.slice(0, -q.num.length - 1) : f.replace(/^(\w*(?:GND|VSS|VDD|VCC)\w*?)[_~{}]?\d+$/, '$1'); };

/** Two pins of a chip that it does not join inside: they have different names (VDDA and VDDPST, or an address pin on ground), so each needs its own copper. Several grounds are joined through the chip. */
/** Gates, comparators and op-amps in one package: each pin is a signal of its own. */
const GATES = /(^|[A-Z])(74|54)[A-Z]{0,5}\d{2,4}|CD4\d{3}|HEF4\d{3}|LM(324|358|339|393|2901|2903|2904)|TL0[678]\d|NE5532/i;
function notInside(p: Part, x: Pad, y: Pad): boolean {
  if (chip(p) && x.num !== y.num && GATES.test(p.value) && ![x, y].some((q) => /GND|VSS|VCC|VDD|^V[+-]|^NC$/i.test(q.fn ?? '')) && !POWER.test(base(x.net))) return true;
  if (!chip(p) || p.pads.length < 3 || p.named === 'nets' || p.pads.some((q) => q.drill && !/^(EP|0|\d+)$/.test(q.num))) return false;
  const [m, n] = [pinName(x), pinName(y)];
  return m !== n && !METAL.test(m) && !METAL.test(n) && !(GROUND.test(m) && GROUND.test(n) && POWER_GROUND.test(m) === POWER_GROUND.test(n)) && !(RETURN.test(m) && RETURN.test(n));
}
/** A piece with nothing on it but chip pins that may stay open. */
const mayStayOpen = (net: string, g: { p: Part; q: Pad }[]) => g.every(({ p, q }) => chip(p) && p.named !== 'nets' && (EMPTY.test(pinName(q)) || (SPARE.test(pinName(q)) && POWER.test(base(net)))));

/** Pieces that a part joins inside: a chip's several ground pins, a switch's twin contacts, the two ends of a USB protection line. */
function apartOnBoard(s: Split, etch = ETCH, inside: (p: Part, x: Pad, y: Pad) => boolean = (p, x, y) => !notInside(p, x, y)): number[] {
  const up = s.groups.map((_, i) => i);
  const root = (i: number): number => (up[i] === i ? i : root(up[i]!));
  const seen = new Map<Part, { i: number; q: Pad }[]>();
  s.groups.forEach((g, i) => g.forEach(({ p, q }) => {
    if (CONNECTOR.test(p.ref) || p.dnp) return;
    const mine = seen.get(p) ?? [];
    for (const o of mine) if (inside(p, o.q, q)) up[root(i)] = root(o.i);
    seen.set(p, [...mine, { i, q }]);
  }));
  // Pieces closer than a fab can etch apart come out joined.
  const close = (x: Piece, y: Piece) => x.x0 - y.x1 < etch && y.x0 - x.x1 < etch && x.y0 - y.y1 < etch && y.y0 - x.y1 < etch && apart(x, y, etch) < etch;
  s.copper.forEach((m, i) => { for (let j = 0; j < i; j++) if (root(i) !== root(j) && m.some((x) => s.copper[j]!.some((y) => close(x, y)))) up[root(i)] = root(j); });
  // The first (largest) piece of each cluster, but for the one that holds most of the net.
  const first = new Map<number, number>();
  s.groups.forEach((_, i) => { if (!first.has(root(i))) first.set(root(i), i); });
  return [...first.values()].filter((i) => i !== 0);
}

/** A plug's metal shell, by its pad's number or name. */
const shell = (q: Pad) => /^(S\d*|SH\d*|SHIELD|MP\d*)$/i.test(q.num) || /^(SHIELD|SHELL|SH)/i.test(q.fn ?? '');
const POWER = /^(GND\w*|[AP]?GND|VSS|VBUS|VCC|VDD|V?BATT?\+?|VSYS|VIN|SHIELD|CHASSIS|EARTH|\+?\d+(\.\d+)?V\w*|\+?\d+V\d+)$/i;

/** A plug's ground or supply contact that is open while the same net reaches it by another: it still works, with less to spare. A data line is not spare: a USB-C plug has one side or the other. */
function spareContact(s: Split, loose: number[], { p, q }: { p: Part; q: Pad }): boolean {
  if (!CONNECTOR.test(p.ref)) return false;
  const usbPower = p.pads.some((x) => x.num === 'A5') && /^[AB](1|4|9|12)$/.test(q.num);
  if (!shell(q) && !usbPower && !POWER.test(base(s.net))) return false;
  return s.groups.some((o, i) => !loose.includes(i) && o.some((y) => y.p === p && (shell(q) || !shell(y.q))));
}

/** Boards drawn side by side in one file (a synth module's panel, controls and main board): the box of each closed outline that stands clear of the others. */
export function separateBoards(b: Board): { x0: number; y0: number; x1: number; y1: number }[] {
  const boxes: { x0: number; y0: number; x1: number; y1: number; ends: Pt[] }[] = [];
  const near = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y) < 0.1;
  for (const [p, q] of b.edges ?? []) {
    const now = { x0: Math.min(p.x, q.x), y0: Math.min(p.y, q.y), x1: Math.max(p.x, q.x), y1: Math.max(p.y, q.y), ends: [p, q] };
    for (let i = boxes.length - 1; i >= 0; i--) {
      const o = boxes[i]!;
      if (!o.ends.some((e) => near(e, p) || near(e, q))) continue;
      now.x0 = Math.min(now.x0, o.x0); now.y0 = Math.min(now.y0, o.y0); now.x1 = Math.max(now.x1, o.x1); now.y1 = Math.max(now.y1, o.y1);
      now.ends.push(...o.ends);
      boxes.splice(i, 1);
    }
    boxes.push(now);
  }
  const big = boxes.filter((o) => o.x1 - o.x0 > 5 && o.y1 - o.y0 > 5 && !boxes.some((m) => m !== o && m.x0 <= o.x0 && m.y0 <= o.y0 && m.x1 >= o.x1 && m.y1 >= o.y1));
  return big.length > 1 && big.every((o) => big.every((m) => m === o || m.x0 >= o.x1 || m.x1 <= o.x0 || m.y0 >= o.y1 || m.y1 <= o.y0)) ? big : [];
}

/** A small board of its own (a Pico, an ESP32 module), whose ground pins its own copper joins. */
const BOARD = (p: Part) => p.pads.length >= 10 && (DEVBOARD.test(`${p.lib.replace(/^Package_.*/, '')} ${p.value}`) || /WROOM|WROVER|-MINI-\d|RF_Module|RF_GPS|Module|BREAKOUT|ADAFRUIT|SPARKFUN|KB2040|BEAGLE|LUCKFOX/i.test(`${p.lib} ${p.value}`));
const holds = (p: Part) => chip(p) || BOARD(p);
/** A line that runs in at one pin of a protection array and out at its twin, as its maker draws it. */
const THROUGH = /USBLC|ESD|TVS|TPD\d|SRV05|PRTR|IP4\d{3}|SP05|RCLAMP/i;

/** Pieces that only the inside of a part joins to the rest: other pins of the same name, or ground pins. With the part that does. */
export function throughPart(s: Split): { i: number; by: Part }[] {
  const known = new Set(apartOnBoard(s));
  return apartOnBoard(s, ETCH, (p) => !holds(p)).filter((i) => !known.has(i)).flatMap((i) => {
    const g = s.groups[i]!, others = s.groups.filter((_, k) => k !== i);
    const by = [...new Set(g.map((x) => x.p))].find((p) => holds(p) && !THROUGH.test(`${p.lib} ${p.value}`) && others.some((o) => o.some((x) => x.p === p)));
    if (!by || mayStayOpen(s.net, g)) return [];
    const own = g.filter((x) => x.p === by).map((x) => pinName(x.q)), alone = own.length === g.length;
    // A module's own ground pin with nothing else on it; the feedback pin of a fast op-amp, its output brought out twice.
    if (alone && (BOARD(by) || by.pads.some((q) => q.drill && !/^(EP|0|\d+)$/.test(q.num)) || own.every((n) => RETURN.test(n) || (n === 'FB' && /^AD(A4|80)\d/i.test(by.value))))) return [];
    // Each output of a chip's own core regulator has its own capacitor, and no track need join them.
    if (own.every((n) => /VCAP|VCORE/.test(n))) return [];
    return [{ i, by }];
  });
}

/** The warning for one net's pieces that hang on the inside of a chip. */
function onlyInside(s: Split, t: { i: number; by: Part }[]): Finding {
  const net = base(s.net), all = t.flatMap(({ i }) => s.groups[i]!), names = [...new Set(all.map(pin))], by = [...new Set(t.map((x) => x.by))];
  const some = (l: string[], n: number) => (l.length > n + 1 ? `${l.slice(0, n).join(', ')} and ${l.length - n} more` : l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}` : l[0]!);
  const chips = some(by.map((p) => p.ref), 3), more = by.length > 1, alone = all.every((x) => by.includes(x.p)), own = s.groups.flat().filter((x) => by.includes(x.p)), named = by.every((p) => p.named !== 'nets' && all.every((x) => x.p !== p || x.q.fn) && own.some((x) => x.p === p && x.q.fn && !all.includes(x)));
  const supply = own.every((x) => !x.q.fn || /GND|VSS|VDD|VCC|VIN|VBAT|VBUS|V_?IO|\dV|V\d/i.test(x.q.fn));
  return {
    rule: 'basics', severity: 'warn', nets: [s.net], at: all[0]!.q.at,
    title: `${net}: ${names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(' and ')} joined only inside ${chips}`,
    detail: `No track, via or filled copper joins ${some(names, 5)} to the rest of ${net}. ${chips} ${more ? 'have' : 'has'} other pins on ${net}${named ? ` and ${more ? 'join' : 'joins'} them inside, so the board may work` : `: if ${more ? 'they join' : 'it joins'} them inside, the board may work`}, but ${alone ? `${names.length > 1 ? 'these pins carry' : 'this pin carries'} none of the current` : `the current of everything on that piece then runs through ${more ? 'them' : 'it'}`}.${supply ? ' Chip makers ask for copper at every supply and ground pin.' : ''} Add a track or a via.`,
  };
}

/** Nets left in two pieces on a board that is otherwise routed. */
export function copperOpen(b: Board): Finding[] {
  if (!b.tracks.length) return [];
  const joins = new Map<string, number>();
  for (const p of b.parts) for (const q of p.pads) if (q.net) joins.set(q.net, (joins.get(q.net) ?? -1) + 1);
  const total = [...joins.values()].reduce((s, n) => s + n, 0);
  const boards = separateBoards(b);
  const on = (at: Pt) => boards.findIndex((o) => at.x >= o.x0 && at.x <= o.x1 && at.y >= o.y0 && at.y <= o.y1);
  const split = splitNets(b), open = split.flatMap((s) => {
    // The first piece of the net on each board of the file: a header joins those, not copper.
    const own = new Set<number>(), seen = new Set<number>();
    if (boards.length) s.groups.forEach((g, i) => { const k = on(g[0]!.q.at); if (k >= 0 && !seen.has(k)) { seen.add(k); own.add(i); } });
    const real = (i: number) => !own.has(i) && !mayStayOpen(s.net, s.groups[i]!) && s.groups[i]!.some((x) => !x.p.dnp && x.q.num && !LONE.test(x.p.lib));
    const loose = apartOnBoard(s).filter(real);
    if (loose.length) return [{ s, loose, hair: false }];
    // Two pours a hair apart: they may come out of the etching joined, and nobody should count on it.
    const near = apartOnBoard(s, TOUCHING).filter(real);
    return near.length ? [{ s, loose: near, hair: true }] : [];
  });
  // Pieces that only a chip's other pins hold are left out of the count: they are hard to see, not work in progress.
  const n = open.reduce((k, o) => k + (o.hair ? 0 : Math.min(o.loose.length, apartOnBoard(o.s, ETCH, () => true).length)), 0);
  if (n > Math.max(6, total * 0.03)) {
    return [{
      rule: 'basics', severity: 'warn', nets: open.map((o) => o.s.net), at: open[0]!.s.groups[open[0]!.loose[0]!]![0]!.q.at,
      title: `${n} connections are not routed yet`,
      detail: `Their pads belong to one net, but no copper joins them: ${open.slice(0, 8).map((o) => base(o.s.net)).join(', ')}${open.length > 8 ? ` and ${open.length - 8} more nets` : ''}. Finish the routing before ordering.`,
    }];
  }
  const inside = boards.length ? [] : split.filter((s) => !open.some((o) => o.s === s)).flatMap((s) => { const t = throughPart(s); return t.length ? [onlyInside(s, t)] : []; });
  return [...open.map(({ s, loose, hair }): Finding => {
    const g = loose.map((i) => s.groups[i]!), first = g[0]!, poured = b.zones.some((z) => z.net === s.net);
    const names = [...new Set(g.flatMap((x) => x.map(pin)))];
    const list = names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
    const spare = g.every((x) => x.every((y) => spareContact(s, loose, y)));
    return {
      rule: 'basics', severity: spare || hair ? 'warn' as const : 'fail' as const, nets: [s.net], at: first[0]!.q.at,
      title: `${base(s.net)}: no copper reaches ${names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(' and ')}`,
      detail: hair
        ? `The copper that should join ${list} to the rest of ${base(s.net)} (${pin(s.groups[0]![0]!)}${s.groups[0]!.length > 1 ? ` and ${s.groups[0]!.length - 1} more` : ''}) stops less than ${ETCH} mm short of it. That gap is too narrow for a fab to make reliably, so the two may come out joined or apart. Overlap the copper, or refill the zones (B in KiCad) and look at the result.`
        : `${list} should be on ${base(s.net)}, but no track, via or filled copper joins ${names.length > 1 ? 'them' : 'it'} to the rest of the net (${pin(s.groups[0]![0]!)}${s.groups[0]!.length > 1 ? ` and ${s.groups[0]!.length - 1} more` : ''}).${poured ? ` The ${base(s.net)} pour stops short: a neighbouring track or pour can pinch it off, and the zone's outline still covers the pad on screen. Refill the zones (B in KiCad) and look at the filled copper.` : ''} Add a track, or the part is not connected on the finished board.`,
    };
  }), ...inside];
}
