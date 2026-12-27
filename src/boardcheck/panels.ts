// A panel: several copies of one board in one file, as they go to the factory. No copper joins one copy to the next, so
// read as one board it is told that hundreds of connections are missing, that a capacitor two boards away is too far,
// and every mistake as many times as there are copies. Here such a file is taken apart, each board is checked on its
// own, and what the copies share is told once, with their number.
import { polyBox, type Board, type Part, type Pt, type Track } from './board';
import type { Intent } from './intent';
import type { Finding } from './rules';
import { findingKey } from './ignore';
import { splitNets } from './opens';

export interface Copy {
  board: Board;
  /** Copies of one board have the same number. */
  kind: number;
  /** The panel's own name for a net that this board calls by its plain name (KiKit's "Board_3-GND" is GND). */
  panelNet: (net: string) => string;
}

/** A turn and a shift: where a copy lies against the first one. */
interface Move { c: number; s: number; x: number; y: number }
const undo = (m: Move, p: Pt): Pt => { const x = p.x - m.x, y = p.y - m.y; return { x: m.c * x + m.s * y, y: m.c * y - m.s * x }; };

interface Box { x0: number; y0: number; x1: number; y1: number }
const none = (): Box => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const grow = (o: Box, p: Pt) => { o.x0 = Math.min(o.x0, p.x); o.y0 = Math.min(o.y0, p.y); o.x1 = Math.max(o.x1, p.x); o.y1 = Math.max(o.y1, p.y); };
const off = (o: Box, p: Pt) => Math.hypot(Math.max(o.x0 - p.x, 0, p.x - o.x1), Math.max(o.y0 - p.y, 0, p.y - o.y1));

const KIKIT = /^Board_(\d+)-/;
const mid = (p: Pt, q: Pt): Pt => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
const wired = (p: Part) => p.pads.some((q) => q.net);
/** A part by its name and footprint. Its value may differ from copy to copy: 33 pF on the board that was changed last, 18 pF on the others. */
const what = (p: Part) => `${p.ref}|${p.lib}|${p.side}|${p.pads.length}`;

/** Where each of these parts, all the same one, lies against the first: told by its two pads furthest apart, found by number, since the file may list them in another order. */
function moves(ps: Part[]): Move[] | null {
  const own = (p: Part) => { const m = new Map<string, Pt | null>(); for (const q of p.pads) m.set(q.num, m.has(q.num) ? null : q.at); return m; };
  const a = [...own(ps[0]!)].flatMap(([num, at]) => (at ? [{ num, at }] : [])).slice(0, 80);
  let i = '', j = '', p: Pt = { x: 0, y: 0 }, q = p, d = 0;
  for (const u of a) for (const v of a) { const l = Math.hypot(u.at.x - v.at.x, u.at.y - v.at.y); if (l > d + 1e-6) { d = l; i = u.num; j = v.num; p = u.at; q = v.at; } }
  if (!(d > 0.5)) return null;
  const out: Move[] = [];
  for (const b of ps) {
    const m = own(b), u = m.get(i), v = m.get(j);
    if (!u || !v || Math.abs(Math.hypot(u.x - v.x, u.y - v.y) - d) > 0.02) return null;
    const c = ((v.x - u.x) * (q.x - p.x) + (v.y - u.y) * (q.y - p.y)) / (d * d), s = ((v.y - u.y) * (q.x - p.x) - (v.x - u.x) * (q.y - p.y)) / (d * d), l = Math.hypot(c, s);
    out.push({ c: c / l, s: s / l, x: u.x - (c * p.x - s * p.y) / l, y: u.y - (s * p.x + c * p.y) / l });
  }
  return out;
}

/**
 * The copies each thing can belong to: moved back by its own copy's move, it lands where the same thing of every other
 * copy lands. On a regular grid another move can match many of them, but never all. On a panel that looks the same
 * turned round, two moves do.
 */
function seats(ms: Move[], things: { key: string; at: Pt }[]): number[][] {
  const met = new Map<string, { n: number; last: number }>();
  const cell = (k: number, t: { key: string; at: Pt }) => { const q = undo(ms[k]!, t.at); return `${t.key}|${Math.round(q.x * 10 + 0.123)}|${Math.round(q.y * 10 + 0.123)}`; };
  for (let k = 0; k < ms.length; k++) for (const t of things) {
    const id = cell(k, t), m = met.get(id);
    if (!m) met.set(id, { n: 1, last: k }); else if (m.last !== k) { m.n++; m.last = k; }
  }
  return things.map((t) => ms.flatMap((_, k) => (met.get(cell(k, t))!.n === ms.length ? [k] : [])));
}

/** Parts that copper joins, straight or through others: a number for each such run. */
function runs(b: Board): number[] {
  const up = b.parts.map((_, i) => i), at = new Map(b.parts.map((p, i) => [p, i]));
  const root = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]!]!; return i; };
  const join = (ps: Part[]) => { for (const p of ps) up[root(at.get(p)!)] = root(at.get(ps[0]!)!); };
  const split = new Map(splitNets(b).map((s) => [s.net, s.groups])), on = new Map<string, Part[]>();
  for (const p of b.parts) for (const q of p.pads) if (q.net) { const l = on.get(q.net); if (l) l.push(p); else on.set(q.net, [p]); }
  // Where the pour of a net is not filled in the file, nothing is known of what it joins.
  for (const [net, ps] of on) if (split.has(net)) split.get(net)!.forEach((g) => join(g.map((x) => x.p))); else if (!b.unfilled?.includes(net)) join(ps);
  return up.map((_, i) => root(i));
}

/** The whole file cut into boards, given the board each part is on (-1: not known). Copper and outline follow `seat`, or go to the nearest board. */
function cut(b: Board, n: number, part: number[], seat: (things: { key: string; at: Pt }[], nets: string[]) => number[][]): Board[] {
  const boxes = Array.from({ length: n }, none);
  b.parts.forEach((p, i) => { if (part[i]! >= 0) { grow(boxes[part[i]!]!, p.at); for (const q of p.pads) grow(boxes[part[i]!]!, q.at); } });
  const near = (p: Pt, of = boxes.map((_, k) => k)) => of.reduce((m, k) => { const d = off(boxes[k]!, p); return d < m.d ? { d, k } : m; }, { d: Infinity, k: of[0]! }).k;
  // First what fits one board alone, then what fits several of them, by the nearest.
  const owners = (things: { key: string; at: Pt; ends: Pt[] }[], nets: string[]) => {
    const fit = seat(things, nets), own = fit.map((ks) => (ks.length === 1 ? ks[0]! : -1));
    const take = (i: number) => { for (const p of things[i]!.ends) grow(boxes[own[i]!]!, p); };
    own.forEach((k, i) => { if (k >= 0) take(i); });
    fit.forEach((ks, i) => { if (ks.length > 1) own[i] = near(things[i]!.at, ks); });
    fit.forEach((ks, i) => { if (ks.length > 1) take(i); });
    return own;
  };
  const ends = (t: Track) => [t.a, t.b];
  const ts = b.tracks.map((t) => ({ key: `${t.layer}|${t.w}`, at: mid(t.a, t.b), ends: ends(t) })), tk = owners(ts, b.tracks.map((t) => t.net));
  const vs = b.vias.map((v) => ({ key: `via|${v.size}`, at: v.at, ends: [v.at] })), vk = owners(vs, b.vias.map((v) => v.net));
  const fills = b.zones.flatMap((z) => z.polys.map((poly) => ({ z, poly })));
  // Two copies' fills differ in a point here and there: the middle of their box does not.
  const fs = fills.map(({ z, poly }) => { const o = polyBox(poly), p = { x: o.x0, y: o.y0 }, q = { x: o.x1, y: o.y1 }; return { key: `fill|${z.layer}`, at: mid(p, q), ends: [p, q] }; }), fk = owners(fs, fills.map(({ z }) => z.net));
  const es = (b.edges ?? []).map(([p, q]) => ({ key: 'edge', at: mid(p, q), ends: [p, q] })), ek = owners(es, es.map(() => ''));
  const drawn = b.drawn ?? [], ds = drawn.map((d) => { const o = none(); d.pts.forEach((p) => grow(o, p)); const p = { x: o.x0, y: o.y0 }, q = { x: o.x1, y: o.y1 }; return { key: `drawn|${d.layers.join()}`, at: mid(p, q), ends: [p, q] }; }), dk = owners(ds, drawn.map((d) => d.nets[0] ?? ''));
  const of = (own: number[], things: { at: Pt }[]) => own.map((k, i) => (k >= 0 ? k : near(things[i]!.at)));
  const [t1, v1, f1, e1, d1] = [of(tk, ts), of(vk, vs), of(fk, fs), of(ek, es), of(dk, ds)], p1 = b.parts.map((p, i) => (part[i]! >= 0 ? part[i]! : near(p.at)));
  return boxes.map((box, k) => {
    const edges = (b.edges ?? []).filter((_, i) => e1[i] === k), whole = closed(edges);
    const o = none();
    if (whole) for (const [p, q] of edges) { grow(o, p); grow(o, q); }
    const zones: Board['zones'] = [];
    for (const z of b.zones) { const polys = fills.flatMap((f, i) => (f.z === z && f1[i] === k ? [f.poly] : [])); if (polys.length) zones.push({ ...z, polys }); }
    // In one order on every copy, so that the same finding names the same part first.
    const first = new Map<string, number>();
    b.parts.forEach((p, i) => { if (!first.has(what(p))) first.set(what(p), i); });
    const parts = b.parts.filter((_, i) => p1[i] === k).sort((p, q) => first.get(what(p))! - first.get(what(q))!), tracks = b.tracks.filter((_, i) => t1[i] === k), vias = b.vias.filter((_, i) => v1[i] === k);
    const nets = new Set([...parts.flatMap((p) => p.pads.map((q) => q.net)), ...tracks.map((t) => t.net), ...vias.map((v) => v.net), ...zones.map((z) => z.net)]);
    // Boards held together by tabs or V-cuts have no closed outline of their own: then the panel's stands for it.
    return { ...b, parts, tracks, vias, zones, nets: b.nets.filter((x) => nets.has(x)), ...(b.drawn ? { drawn: drawn.filter((_, i) => d1[i] === k) } : {}), edges: whole ? edges : b.edges, outline: whole ? o : box };
  });
}

/** Whether these lines run round something: each end meets another. */
function closed(edges: [Pt, Pt][]): boolean {
  if (!edges.length) return false;
  const at = new Map<string, number>(), id = (x: number, y: number) => `${x},${y}`, r = (v: number) => Math.round(v * 10);
  for (const e of edges) for (const p of e) at.set(id(r(p.x), r(p.y)), (at.get(id(r(p.x), r(p.y))) ?? 0) + 1);
  return edges.every((e) => e.every((p) => { let n = 0; for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) n += at.get(id(r(p.x) + i, r(p.y) + j)) ?? 0; return n > 1; }));
}

/** Boards of a panel made with KiKit, which puts each board's number before its nets. */
function numbered(b: Board): Copy[] {
  const ids = [...new Set(b.nets.flatMap((n) => KIKIT.exec(n)?.[1] ?? []))].sort((x, y) => Number(x) - Number(y));
  if (!ids.length) return [];
  const no = new Map(ids.map((d, k) => [d, k])), of = (net: string) => no.get(KIKIT.exec(net)?.[1] ?? '') ?? -1;
  const boards = cut(b, ids.length, b.parts.map((p) => { const q = p.pads.find((x) => of(x.net) >= 0); return q ? of(q.net) : -1; }), (_, nets) => nets.map((x) => (of(x) >= 0 ? [of(x)] : [])));
  const plain = (n: string) => n.replace(KIKIT, '');
  return boards.map((o, k) => {
    const names = new Map(o.nets.map((n) => [plain(n), n]));
    return {
      kind: 0, panelNet: (n) => names.get(n) ?? `Board_${ids[k]}-${n}`,
      board: {
        ...o, nets: [...names.keys()], tracks: o.tracks.map((t) => ({ ...t, net: plain(t.net) })), vias: o.vias.map((v) => ({ ...v, net: plain(v.net) })), zones: o.zones.map((z) => ({ ...z, net: plain(z.net) })),
        parts: o.parts.map((p) => ({ ...p, pads: p.pads.map((q) => ({ ...q, net: plain(q.net) })) })),
        ...(o.drawn ? { drawn: o.drawn.map((d) => ({ ...d, nets: d.nets.map(plain) })) } : {}), ...(o.unfilled ? { unfilled: o.unfilled.map(plain) } : {}),
      },
    };
  });
}

/** Boards placed side by side with the same part names on each: every part stands as often as there are copies, all of them moved alike. */
function repeated(b: Board): Board[] {
  if (!b.tracks.length) return [];
  const same = new Map<string, number[]>();
  b.parts.forEach((p, i) => { if (/^[A-Z]+\d+$/i.test(p.ref) && p.pads.length) same.set(what(p), [...(same.get(what(p)) ?? []), i]); });
  const groups = [...same.values()].filter((g) => g.length > 1);
  const count = new Map<number, number>();
  for (const g of groups) count.set(g.length, (count.get(g.length) ?? 0) + g.length);
  const n = [...count].reduce((m, x) => (x[1] > m[1] ? x : m), [0, 0])[0];
  if (n < 2) return [];
  const width = (p: Part) => { const o = none(); p.pads.forEach((q) => grow(o, q.at)); return Math.hypot(o.x1 - o.x0, o.y1 - o.y0); };
  const things = b.parts.map((p) => ({ key: what(p), at: p.at })), all = b.parts.filter(wired).length;
  const often = groups.filter((x) => x.length === n).flat().filter((i) => wired(b.parts[i]!)).length;
  if (often < 2 * n || often < all / 2) return [];
  const run = runs(b);
  for (const g of groups.filter((x) => x.length === n).sort((x, y) => width(b.parts[y[0]!]!) - width(b.parts[x[0]!]!)).slice(0, 4)) {
    // Copper from one copy to another makes them parts of one board.
    const ms = new Set(g.map((i) => run[i])).size === n ? moves(g.map((i) => b.parts[i]!)) : null;
    if (!ms) continue;
    const fit = seats(ms, things), home = new Map(g.map((i, k) => [run[i]!, k]));
    const seat = fit.map((ks, i) => { const h = home.get(run[i]!); return ks.length === 1 ? ks[0]! : h !== undefined && (ks.includes(h) || !ks.length) ? h : ks.length ? ks.reduce((m, k) => (away(b.parts[i]!, b.parts[g[k]!]!) < away(b.parts[i]!, b.parts[g[m]!]!) ? k : m)) : -1; });
    const on = b.parts.filter((p, i) => wired(p) && seat[i]! >= 0).length;
    if (on < 2 * n || on < all / 2 || b.parts.some((p, i) => wired(p) && seat[i]! >= 0 && (home.get(run[i]!) ?? seat[i]) !== seat[i])) continue;
    // Parts of no copy, wired: another board beside them.
    const rest = b.parts.some((p, i) => wired(p) && seat[i]! < 0);
    return cut(b, rest ? n + 1 : n, seat.map((k, i) => (k < 0 && rest && wired(b.parts[i]!) ? n : k)), (t) => seats(ms, t));
  }
  return [];
}
const away = (p: Part, q: Part) => Math.hypot(p.at.x - q.at.x, p.at.y - q.at.y);

const known = new WeakMap<Board, Copy[]>();
/** The boards of a panel, or none when the file holds one board. */
export function copiesOf(b: Board): Copy[] {
  const had = known.get(b);
  if (had) return had;
  const numberedBoards = b.unplaced ? [] : numbered(b);
  const out = numberedBoards.length || b.unplaced ? numberedBoards : repeated(b).map((board): Copy => ({ board, kind: 0, panelNet: (n) => n }));
  const kinds: string[] = [];
  for (const c of out) {
    const parts = c.board.parts.filter(wired).map(what).sort().join('\n');
    c.kind = kinds.indexOf(parts) >= 0 ? kinds.indexOf(parts) : kinds.push(parts) - 1;
  }
  known.set(b, out);
  return out;
}

/** What the panel's list of fast nets says of one of its boards. */
export function intentOf(c: Copy, all: Intent): Intent {
  const plain = new Map(c.board.nets.map((n) => [c.panelNet(n), n]));
  return {
    pairs: all.pairs.flatMap((x) => (plain.has(x.p) && plain.has(x.n) ? [{ ...x, p: plain.get(x.p)!, n: plain.get(x.n)! }] : [])),
    singles: all.singles.flatMap((x) => (plain.has(x.net) ? [{ ...x, net: plain.get(x.net)! }] : [])),
  };
}

/** Parts whose value is not the same on every copy: a panel is bought from one parts list, and one of its boards may be an older version. */
function values(cs: Copy[]): Finding[] {
  return [...new Set(cs.map((c) => c.kind))].flatMap((kind): Finding[] => {
    const own = cs.filter((c) => c.kind === kind), of = new Map<string, Part[]>();
    for (const c of own) for (const p of c.board.parts) if (wired(p) && p.value) of.set(p.ref, [...(of.get(p.ref) ?? []), p]);
    const odd = [...of.values()].filter((ps) => ps.length === own.length && new Set(ps.map((p) => p.value)).size > 1);
    if (own.length < 2 || !odd.length) return [];
    const count = (ps: Part[]) => { const m = new Map<string, Part[]>(); for (const p of ps) m.set(p.value, [...(m.get(p.value) ?? []), p]); return [...m].sort((x, y) => x[1].length - y[1].length); };
    const say = odd.slice(0, 5).map((ps) => `${ps[0]!.ref} is ${count(ps).map(([v, l]) => `${v} on ${l.length}`).join(' and ')}`);
    const names = odd.map((ps) => ps[0]!.ref);
    return [{
      rule: 'basics', severity: 'warn', nets: [], at: count(odd[0]!)[0]![1][0]!.at,
      title: `${names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ')}: not the same value on every copy`,
      detail: `Of the ${own.length} copies of this board in the file, ${say.join('; ')}${odd.length > 5 ? `; and ${odd.length - 5} more parts` : ''}. If that is not on purpose, one copy is from before a change: place the panel again from the finished board.`,
    }];
  });
}

/** The findings of every board, those of its copies told once. */
export function onCopies(cs: Copy[], told: Finding[][]): Finding[] {
  const total = cs.map((c) => cs.filter((x) => x.kind === c.kind).length);
  const same = new Map<string, { f: Finding; n: number; of: number }>();
  cs.forEach((c, k) => {
    const seen = new Map<string, number>();
    for (const f of told[k]!) {
      // Measures are left out of the key: one copy's 8.1 mm is another's 8.0.
      const key = `${c.kind}|${f.severity}|${findingKey(f)}`, i = (seen.get(key) ?? 0) + 1;
      seen.set(key, i);
      const id = `${key}|${i}`, had = same.get(id);
      if (had) had.n++; else same.set(id, { f: { ...f, nets: f.nets.map(c.panelNet) }, n: 1, of: total[k]! });
    }
  });
  return [...values(cs), ...[...same.values()].map(({ f, n, of }) => (of > 1 ? { ...f, title: `${f.title} (on ${n === of ? (of === 2 ? 'both' : `all ${of}`) : `${n} of ${of}`} copies)` } : f))];
}

/** How a panel was read, for the notes above its findings. */
export function copiesNote(cs: Copy[]): string {
  if (cs.length < 2) return '';
  const kinds = new Set(cs.map((c) => c.kind)).size, twice = kinds < cs.length;
  return `This file holds ${kinds === 1 ? `${cs.length} copies of one board` : twice ? `${cs.length} boards of ${kinds} kinds` : `${cs.length} different boards`}. Each is checked on its own${twice ? ', and a finding on several copies is listed once, with their number' : ''}.`;
}
