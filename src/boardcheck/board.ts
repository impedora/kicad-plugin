/**
 * The board, read from a .kicad_pcb file (KiCad 6 and later) in the browser: nets, copper tracks and
 * arcs, vias, filled zones and pads, in millimetres with KiCad's axes (x right, y down). Board check
 * (rules.ts) works only from this. Nothing is uploaded.
 */
import { parseSExp, stackupFromTree, type SExp, type ImportedLayer } from '../import/kicad';
import { PRESET_LAYERS } from '../state/presets';
import { valueOf } from './partname';

export interface Pt { x: number; y: number }
export interface Track { net: string; layer: string; w: number; a: Pt; b: Pt; mid?: Pt }
export interface Via { net: string; at: Pt; size: number; drill: number; from: string; to: string; kind: 'through' | 'blind' | 'micro' }
export interface Zone { /** Half the pen a fill of an older file is drawn with: its copper reaches this far past the polygon. */ pen?: number; net: string; layer: string; polys: Pt[][] }
export interface Pad {
  ref: string; num: string; net: string; at: Pt; w: number; h: number; layers: string[]; /** Rotation in degrees on the board, when not 0. */ rot?: number;
  /** The symbol pin's name and electrical type, which KiCad 6 and later write on each pad ("BOOT0", "power_in"). */
  fn?: string; type?: string;
  /** A plated hole's drill (mm), for through-hole pads. */
  drill?: number;
  /** The copper's own centre, when it is drawn beside the pad's hole. */
  mid?: Pt;
  /** Drawn round (a circle or an oval), not with corners. */
  round?: boolean;
}
export interface Part {
  ref: string; value: string; lib: string; at: Pt; side: 'F' | 'B'; pads: Pad[];
  /** Pads the footprint says the part joins inside, by number ("1" and "6" of a USB protection chip). */
  joined?: string[][];
  /** The symbol's other fields KiCad 6+ copies onto the footprint (Voltage, MPN, Description...), when it has any. */
  props?: Record<string, string>;
  /** Marked "Do not populate" (KiCad 7 and later), or DNP by its value: its pads are on the board, the part is not. */
  dnp?: true;
  /** The footprint's body on the board: the box around its courtyard and fab outlines, when it has them. */
  body?: { x0: number; y0: number; x1: number; y1: number };
  /** Where the footprint's own drawing puts its + and its − (a battery plug's silkscreen), when it has one of each. */
  marks?: { plus: Pt; minus: Pt };
  /** Where its pin names come from when the file has none (pinnames.ts): KiCad's library, or its nets alone, which name only some pins (a missing name then says nothing). */
  named?: 'library' | 'nets';
}
export interface Board {
  copper: string[]; // copper layer names, top to bottom
  stackup: ImportedLayer[];
  thickness: number; // mm
  nets: string[];
  tracks: Track[];
  vias: Via[];
  zones: Zone[];
  parts: Part[];
  /** Solder mask from the stackup, per side: thickness on the copper (mm) and εr. Missing when the file has none. */
  mask: { F?: { t: number; er: number }; B?: { t: number; er: number } };
  /**
   * Where the stackup came from: the file; the file but εr 4.5 everywhere (KiCad's default); a fabricator's
   * stackup the board itself names (JLC04161H-3313 in its notes, say) when the file has none of its own; or
   * assumed (none, or KiCad's untouched default), when results are only notes.
   */
  stackupFrom: 'file' | 'default' | 'fab' | 'assumed';
  /** The fabricator stackup used, when one was found or taken as the likely one. */
  stackupName?: string;
  /**
   * How much narrower a trace's top face is than its drawn width (mm), when the fabricator publishes it:
   * JLCPCB's impedance guide takes 0.7 mil. Missing otherwise, and the trace is solved as a rectangle.
   */
  etch?: number;
  /** Set by the caller when the board's .kicad_pro came with it, so findings can say what its netclasses lack. */
  project?: boolean;
  /** Each net's netclass widths, from the .kicad_pro, when it came with the board (widths.ts). */
  widths?: import('./widths').NetWidths;
  /** Copper drawn as shapes, not tracks: a footprint's own copper lines and polygons (on the nets of its pads), a custom pad's outline, shapes on a net. */
  drawn?: { /** Empty when the file gives it no net: it can join any net it touches. */ nets: string[]; layers: string[]; pts: Pt[]; /** Line width. */ w: number; /** Filled, its outline drawn with the width too. */ full?: boolean }[];
  /** Nets with a copper zone that has no fill at all in the file: what their pads touch can't be told. */
  unfilled?: string[];
  /** Bounding box of the board outline (Edge.Cuts). */
  outline: { x0: number; y0: number; x1: number; y1: number };
  /** The outline itself, as straight segments (arcs and circles as chords), for drawing the board. */
  edges?: [Pt, Pt][];
  /** Saved by KiCad 5 (file version before 2020): no pin names on the pads, and a pin with a no-connect flag sits alone on a net named Net-(U1-Pad5). */
  legacy?: boolean;
  /** Set by loadBoard (run.ts): the parts are where Update PCB from Schematic dropped them, not placed yet. */
  unplaced?: 'no outline' | 'outside the outline';
  warnings: string[];
}

type L = SExp[];
const isL = (x: SExp): x is L => Array.isArray(x);
const head = (x: SExp) => (isL(x) ? (x[0] as string) : '');
const kids = (x: L, name: string) => x.filter((c): c is L => isL(c) && c[0] === name);
const kid = (x: L, name: string) => x.find((c): c is L => isL(c) && c[0] === name);
const num = (v: SExp | undefined) => Number(v);
const pt = (x: L | undefined): Pt => ({ x: num(x?.[1]), y: num(x?.[2]) });

/** The fabricator stackups a board with this many copper layers can be checked on (the Stackup page's presets). */
export function fabStackups(n: number): string[] {
  return Object.keys(PRESET_LAYERS).filter((k) => !/example/i.test(k) && PRESET_LAYERS[k]().filter((l) => l.kind === 'copper').length === n);
}

/** Read a board. `stackup`: a fabricator stackup (fabStackups) to check it on instead of the file's own. */
export function readBoard(text: string, opts: { stackup?: string } = {}): Board {
  if (!text.trim()) throw new Error('This file is empty. Save the board again in KiCad and drop it here.');
  // A git merge that stopped at a conflict: both versions are in the file, and KiCad cannot open it either.
  if (/^<{7} .*\n/m.test(text) && /^>{7} /m.test(text)) throw new Error('This board file holds an unfinished git merge (a line starts with <<<<<<<), so KiCad cannot open it either. Choose one version in git, save the board again in KiCad and drop it here.');
  // Comment lines above the board (a licence header, # SPDX-License-Identifier…) are KiCad's own syntax.
  if (!/^(?:[\s\uFEFF]*#[^\n]*\n)*[\s\uFEFF]*\(\s*kicad_pcb\b/.test(text)) throw new Error('This is not a KiCad board file (.kicad_pcb).');
  let root: SExp;
  try { root = parseSExp(text); } catch {
    throw new Error('This board file is cut off or damaged, so it cannot be read. Save it again in KiCad and drop it here.');
  }
  if (!isL(root) || root[0] !== 'kicad_pcb') throw new Error('This is not a KiCad board file (.kicad_pcb).');
  const warnings: string[] = [];
  outerNames(root);

  const copper = (kid(root, 'layers') ?? []).filter(isL).filter((l) => /\.Cu$/.test(String(l[1]))).map((l) => String(l[1]));
  // No physical stackup in the file: assume a typical 1.6 mm board so the layout rules still run.
  let st: ReturnType<typeof stackupFromTree>;
  let stackupFrom: Board['stackupFrom'] = 'file';
  let zero = false;
  try {
    st = stackupFromTree(root);
    // An insulation layer 0 mm thick: a stackup never filled in (KiCad writes one when the layer count changes).
    if (st.layers.some((l) => l.kind === 'dielectric' && !(l.t > 0))) { zero = true; throw new Error('0 mm'); }
  } catch {
    stackupFrom = 'assumed';
    // KiCad 5 boards name their layers as the user did (Gnd1.Cu, Sig2.Cu): keep those names.
    let k = 0;
    st = { layers: defaultStackup(copper.length).map((l) => (l.kind === 'copper' ? { ...l, name: copper[k++] ?? l.name } : l)), warnings: [] };
    warnings.push(`${zero ? "This file's stackup has insulation 0 mm thick" : 'The file has no physical stackup'}, so a typical 1.6 mm board is assumed${copper.length > 2 ? ' (0.1 mm from each outer layer to the next copper)' : ''} and the impedances are rough. Set it in KiCad under Board Setup → Physical Stackup.`);
  }
  // Copper layers carry KiCad's canonical name: the importer adds the user's name, "In1.Cu (GND)".
  st.layers = st.layers.map((l) => (l.kind === 'copper' ? { ...l, name: l.name.replace(/ \(.*\)$/, '') } : l));
  // The stackup importer's notes on planes and mask are for the Stackup page: Board check finds planes from the pours and uses the mask.
  warnings.push(...st.warnings.filter((w) => !/plane|[Ss]older mask/.test(w)));
  const thickness = st.layers.reduce((s, l) => s + l.t, 0) * 1e3 || num(kid(kid(root, 'general') ?? [], 'thickness')?.[1]) || 1.6;

  // Nets: KiCad up to 9 numbers them, (net 3 "GND"), and refers to them by number; later files may name them directly.
  const byNum = new Map<string, string>();
  // KiCad escapes some characters inside names: "{slash}" is a / that is not a sheet separator.
  const unescape = (n: string) => n.replace(/\{slash\}/g, '/').replace(/\{backslash\}/g, '\\').replace(/\{space\}/g, ' ').replace(/\{dblquote\}/g, '"').replace(/\{colon\}/g, ':').replace(/\{lt\}/g, '<').replace(/\{gt\}/g, '>');
  for (const n of kids(root, 'net')) if (n.length >= 3) byNum.set(String(n[1]), unescape(String(n[2])));
  const netOf = (x: L): string => {
    const n = kid(x, 'net');
    if (!n) return '';
    if (n.length >= 3) return unescape(String(n[2]));
    const v = String(n[1]);
    return byNum.get(v) ?? unescape(v);
  };

  // The copper layer of a track or a shape: KiCad 9 writes one with its mask opened as (layers "F.Cu" "F.Mask").
  const cuOf = (x: L): string => String(kid(x, 'layer')?.[1] ?? (kid(x, 'layers') ?? []).slice(1).map(String).find((l) => /\.Cu$/.test(l) || copper.includes(l)) ?? '');

  const tracks: Track[] = [];
  for (const s of root.filter(isL)) {
    const h = head(s);
    if (h !== 'segment' && h !== 'arc') continue;
    const layer = cuOf(s);
    tracks.push({ net: netOf(s), layer, w: num(kid(s, 'width')?.[1]), a: pt(kid(s, 'start')), b: pt(kid(s, 'end')), ...(h === 'arc' ? { mid: pt(kid(s, 'mid')) } : {}) });
  }

  const vias: Via[] = [];
  for (const v of kids(root, 'via')) {
    const ls = (kid(v, 'layers') ?? []).slice(1).map(String);
    const kind = v.includes('micro') ? 'micro' : v.includes('blind') ? 'blind' : 'through';
    const from = ls[0] ?? copper[0], to = ls[ls.length - 1] ?? copper[copper.length - 1];
    vias.push({ net: netOf(v), at: pt(kid(v, 'at')), size: num(kid(v, 'size')?.[1]), drill: num(kid(v, 'drill')?.[1]), from, to, kind: kind === 'through' && (from !== copper[0] || to !== copper[copper.length - 1]) ? 'blind' : kind });
  }

  const zones: Zone[] = [];
  const unfilled = new Set<string>();
  for (const z of kids(root, 'zone')) {
    const nn = kid(z, 'net_name')?.[1];
    const net = nn !== undefined ? unescape(String(nn)) : netOf(z);
    if (net && !kid(z, 'keepout') && !kid(z, 'filled_polygon')) unfilled.add(net);
    // Up to KiCad 5 a fill is its polygon drawn with a pen as wide as the zone's minimum width, unless the zone says it isn't.
    const pen = Number(kid(root, 'version')?.[1]) < 20210000 && String(kid(z, 'filled_areas_thickness')?.[1] ?? 'yes') !== 'no' ? num(kid(z, 'min_thickness')?.[1]) / 2 || 0 : 0;
    for (const f of kids(z, 'filled_polygon')) {
      const layer = String(kid(f, 'layer')?.[1] ?? kid(z, 'layer')?.[1] ?? '');
      const pts = (kid(f, 'pts') ?? []).filter(isL).filter((p) => p[0] === 'xy').map(pt);
      if (pts.length < 3) continue;
      let zz = zones.find((q) => q.net === net && q.layer === layer);
      if (!zz) zones.push((zz = { net, layer, polys: [] }));
      if (pen > (zz.pen ?? 0)) zz.pen = pen;
      zz.polys.push(pts);
    }
  }
  if (!zones.length && kids(root, 'zone').length) warnings.push('The zones are not filled in this file. Refill them in KiCad (press B) and save, then load the board again.');

  const drawn: NonNullable<Board['drawn']> = [];
  // The points of a drawn shape, and its line width when it is not filled.
  const shape = (g: L, place: (q: Pt) => Pt): { pts: Pt[]; w: number; full?: boolean }[] => {
    const h = head(g).replace(/^(fp|gr)_/, ''), at = (k: string) => pt(kid(g, k));
    const w = num(kid(g, 'width')?.[1] ?? kid(kid(g, 'stroke') ?? [], 'width')?.[1]) || 0;
    const full = /^(solid|yes)$/.test(String(kid(g, 'fill')?.[1] ?? ''));
    const out = (pts: Pt[], closed: boolean) => {
      const ps = pts.map(place).filter((q) => isFinite(q.x) && isFinite(q.y));
      if (ps.length < 2) return [];
      return closed && (full || h === 'poly') ? [{ pts: ps, w, full: true }] : [{ pts: closed ? [...ps, ps[0]!] : ps, w }];
    };
    if (h === 'line') return out([at('start'), at('end')], false);
    if (h === 'rect') { const a = at('start'), c = at('end'); return out([a, { x: c.x, y: a.y }, c, { x: a.x, y: c.y }], true); }
    if (h === 'poly') return out(kids(kid(g, 'pts') ?? [], 'xy').map((q) => pt(q)), true);
    if (h === 'circle') { const c = at('center'), e = at('end'), r = Math.hypot(e.x - c.x, e.y - c.y); return out(Array.from({ length: 24 }, (_, k) => ({ x: c.x + r * Math.cos((k * Math.PI) / 12), y: c.y + r * Math.sin((k * Math.PI) / 12) })), true); }
    if (h === 'curve') {
      const [a, c, d, e] = kids(kid(g, 'pts') ?? [], 'xy').map((q) => pt(q));
      if (!a || !c || !d || !e) return [];
      const at4 = (t: number, k: 'x' | 'y') => (1 - t) ** 3 * a[k] + 3 * (1 - t) ** 2 * t * c[k] + 3 * (1 - t) * t * t * d[k] + t ** 3 * e[k];
      return out(Array.from({ length: 33 }, (_, i) => ({ x: at4(i / 32, 'x'), y: at4(i / 32, 'y') })), false);
    }
    // Up to KiCad 5 an arc is its centre ("start"), one end ("end") and the angle it turns through.
    if (h === 'arc' && kid(g, 'angle') && !kid(g, 'mid')) {
      const c = at('start'), e = at('end'), turn = (num(kid(g, 'angle')?.[1]) || 0) * Math.PI / 180, n = Math.max(2, Math.ceil(Math.abs(turn) / 0.13));
      return out(Array.from({ length: n + 1 }, (_, i) => { const t = (turn * i) / n, x = e.x - c.x, y = e.y - c.y; return { x: c.x + x * Math.cos(t) - y * Math.sin(t), y: c.y + x * Math.sin(t) + y * Math.cos(t) }; }), false);
    }
    if (h === 'arc' && kid(g, 'mid')) { const cs = arcChords(at('start'), at('mid'), at('end')); return out([cs[0]![0], ...cs.map((c) => c[1])], false); }
    return [];
  };
  for (const g of root.filter(isL)) if (/^gr_/.test(head(g)) && /\.Cu$/.test(cuOf(g))) for (const x of shape(g, (q) => q)) drawn.push({ nets: netOf(g) ? [netOf(g)] : [], layers: [cuOf(g)], ...x });

  const parts: Part[] = [];
  for (const f of kids(root, 'footprint').concat(kids(root, 'module'))) {
    // Where the footprint sits: (at x y angle) up to KiCad 10; KiCad 11 writes
    // (transform (translate x y) (rotate angle) (scale sx sy)), its drawings and pads unscaled inside.
    const tr = kid(f, 'transform');
    const at = tr ? kid(tr, 'translate') : kid(f, 'at');
    const o = pt(at), rot = Number(tr ? kid(tr, 'rotate')?.[1] : at?.[3]) || 0;
    const scale = (k: number) => { const v = tr ? num(kid(tr, 'scale')?.[k]) : 1; return v > 0 && isFinite(v) ? v : 1; };
    const kx = scale(1), ky = scale(2);
    const prop = (k: string) => {
      const p = kids(f, 'property').find((q) => q[1] === k);
      if (p) return String(p[2]);
      const t = kids(f, 'fp_text').find((q) => q[1] === k.toLowerCase());
      return t ? String(t[2]) : '';
    };
    const ref = prop('Reference');
    const side = String(kid(f, 'layer')?.[1] ?? 'F.Cu').startsWith('B') ? 'B' : 'F';
    const r = (-rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    const place = (q: Pt) => { const x = q.x * kx, y = q.y * ky; return { x: o.x + x * c - y * s, y: o.y + x * s + y * c }; };
    const pads: Pad[] = kids(f, 'pad').map((p) => {
      const pa = kid(p, 'at'), sz = kid(p, 'size');
      // A scaled footprint scales its pads along its own axes, so a pad turned in it takes a mix of the two; round ones stay round.
      const turn = Math.sin((((num(pa?.[3]) || 0) - rot) * Math.PI) / 180) ** 2, mean = (kx + ky) / 2;
      const along = (round: boolean) => (round ? [mean, mean] : [kx + (ky - kx) * turn, ky + (kx - ky) * turn]) as [number, number];
      const [sw, sh] = along(p[3] === 'circle');
      return {
        ref, num: String(p[1]), net: netOf(p),
        at: place(pt(pa)),
        w: num(sz?.[1]) * sw, h: num(sz?.[2]) * sh,
        layers: (kid(p, 'layers') ?? []).slice(1).map(String),
        ...(/^(circle|oval)$/.test(String(p[3])) ? { round: true } : {}),
        ...(() => {
          const off = kid(kid(p, 'drill') ?? [], 'offset');
          if (!off) return {};
          const u = pt(off), t = (-(num(pa?.[3]) || 0) * Math.PI) / 180, at = place(pt(pa));
          return { mid: { x: at.x + u.x * Math.cos(t) - u.y * Math.sin(t), y: at.y + u.x * Math.sin(t) + u.y * Math.cos(t) } };
        })(),
        // KiCad writes a pad's angle on the board, the footprint's rotation included.
        ...(num(pa?.[3]) ? { rot: num(pa?.[3]) } : {}),
        ...(kid(p, 'pinfunction') ? { fn: String(kid(p, 'pinfunction')![1]) } : {}),
        ...(kid(p, 'pintype') ? { type: String(kid(p, 'pintype')![1]) } : {}),
        // A plated hole's drill (the smaller side of an oval one).
        ...(() => {
          const drill = String(p[2]) === 'thru_hole' ? kid(p, 'drill') : undefined;
          const d = (drill ?? []).slice(1).map((x) => (Array.isArray(x) ? NaN : num(x))).filter((x) => x > 0);
          const k = along(!drill?.includes('oval'));
          return d.length ? { drill: Math.min(d[0]! * k[0], (d[1] ?? d[0]!) * k[1]) } : {};
        })(),
      };
    });
    const own = [...new Set(pads.map((q) => q.net).filter(Boolean))];
    for (const g of f.filter(isL)) if (/^fp_/.test(head(g)) && /\.Cu$/.test(cuOf(g))) for (const x of shape(g, place)) drawn.push({ nets: own, layers: [cuOf(g)], ...x });
    // A custom pad's outline is drawn from the pad's own centre and angle.
    for (const [k, p] of kids(f, 'pad').entries()) {
      const q = pads[k]!, prim = kid(p, 'primitives');
      if (!prim || !q.net) continue;
      const t = (-(q.rot ?? 0) * Math.PI) / 180, pc = Math.cos(t), ps = Math.sin(t);
      for (const g of prim.filter(isL)) for (const x of shape(g, (u) => ({ x: q.at.x + u.x * pc - u.y * ps, y: q.at.y + u.x * ps + u.y * pc }))) drawn.push({ nets: [q.net], layers: q.layers, ...x });
    }
    // The body: courtyard and fab drawings (lines, rectangles, polygons), turned and placed like the pads.
    // Footprints without either (older or imported ones) fall back to their silkscreen outline.
    const body0 = (layer: RegExp) => {
      const out: Pt[] = [];
      for (const g of f.filter(isL).filter((g) => /^fp_(line|rect|poly)$/.test(String(g[0])) && layer.test(String(kid(g, 'layer')?.[1] ?? '')))) {
        if (g[0] === 'fp_poly') for (const xy of kids(kid(g, 'pts') ?? [], 'xy')) out.push(place(pt(xy)));
        else { const a = pt(kid(g, 'start')), e = pt(kid(g, 'end')); out.push(place(a), place(e)); if (g[0] === 'fp_rect') out.push(place({ x: a.x, y: e.y }), place({ x: e.x, y: a.y })); }
      }
      return out.filter((q) => isFinite(q.x) && isFinite(q.y));
    };
    const fab = body0(/CrtYd|Fab/);
    const ok = fab.length ? fab : body0(/SilkS/);
    // A loop, not Math.min(...xs): a footprint drawn with a logo's polygons has more points than a call takes arguments.
    const body = ok.length ? ok.reduce((r, q) => ({ x0: Math.min(r.x0, q.x), y0: Math.min(r.y0, q.y), x1: Math.max(r.x1, q.x), y1: Math.max(r.y1, q.y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }) : undefined;
    // A plug's + and −, drawn once each beside its pads.
    const signs = (re: RegExp) => kids(f, 'fp_text').filter((t) => t[1] === 'user' && re.test(String(t[2]).trim())).map((t) => place(pt(kid(t, 'at'))));
    const plus = signs(/^\+$/), minus = signs(/^[-−–]$/);
    // The other fields, short ones only (a datasheet address or a long description says nothing a check reads).
    const props: Record<string, string> = {};
    for (const q of kids(f, 'property')) { const k = String(q[1]), v = String(q[2] ?? ''); if (!/^(Reference|Value|Footprint|Datasheet|ki_.*)$/.test(k) && v && v.length <= 120) props[k] = v; }
    const dnp = kids(f, 'attr').some((a) => a.includes('dnp')) || /^\s*(DNP|DNF|DNI|NOPOP)\b|[\s_(/]DNP\b/i.test(prop('Value')) || undefined;
    const joined = (kid(f, 'jumper_pad_groups') ?? []).filter(isL).map((g) => g.map(String));
    parts.push({ ref, value: valueOf(ref, prop), ...(joined.length ? { joined } : {}), ...(dnp ? { dnp } : {}), lib: String(f[1]), at: o, side, pads, ...(body ? { body } : {}), ...(plus.length === 1 && minus.length === 1 ? { marks: { plus: plus[0]!, minus: minus[0]! } } : {}), ...(Object.keys(props).length ? { props } : {}) });
  }

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (p: Pt) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); };
  const edges: [Pt, Pt][] = [];
  const ring = (ps: Pt[]) => { for (let i = 0; i < ps.length; i++) edges.push([ps[i], ps[(i + 1) % ps.length]]); };
  for (const g of root.filter(isL)) {
    if (!/^gr_(line|rect|arc|circle|poly)$/.test(head(g)) || kid(g, 'layer')?.[1] !== 'Edge.Cuts') continue;
    const h = head(g);
    if (h === 'gr_line') edges.push([pt(kid(g, 'start')), pt(kid(g, 'end'))]);
    else if (h === 'gr_rect') { const a = pt(kid(g, 'start')), c = pt(kid(g, 'end')); ring([a, { x: c.x, y: a.y }, c, { x: a.x, y: c.y }]); }
    else if (h === 'gr_poly') ring((kid(g, 'pts') ?? []).filter(isL).filter((q) => q[0] === 'xy').map((q) => pt(q)));
    else if (h === 'gr_circle') { const c = pt(kid(g, 'center')), e = pt(kid(g, 'end')), r = Math.hypot(e.x - c.x, e.y - c.y); ring(Array.from({ length: 48 }, (_, k) => ({ x: c.x + r * Math.cos((k / 48) * 2 * Math.PI), y: c.y + r * Math.sin((k / 48) * 2 * Math.PI) }))); }
    else if (h === 'gr_arc' && kid(g, 'mid')) edges.push(...arcChords(pt(kid(g, 'start')), pt(kid(g, 'mid')), pt(kid(g, 'end'))));
    else if (h === 'gr_arc') {
      // KiCad 5: a centre (start), a start point (end) and an angle.
      const c = pt(kid(g, 'start')), s0 = pt(kid(g, 'end')), ang = (num(kid(g, 'angle')?.[1]) * Math.PI) / 180, r = Math.hypot(s0.x - c.x, s0.y - c.y), a0 = Math.atan2(s0.y - c.y, s0.x - c.x);
      const n = Math.max(2, Math.ceil(Math.abs(ang) / (Math.PI / 24)));
      for (let k = 0; k < n; k++) edges.push([{ x: c.x + r * Math.cos(a0 + (ang * k) / n), y: c.y + r * Math.sin(a0 + (ang * k) / n) }, { x: c.x + r * Math.cos(a0 + (ang * (k + 1)) / n), y: c.y + r * Math.sin(a0 + (ang * (k + 1)) / n) }]);
    }
    for (const k of ['start', 'end', 'mid']) { const q = kid(g, k); if (q) grow(pt(q)); }
    for (const q of (kid(g, 'pts') ?? []).filter(isL)) if (q[0] === 'xy') grow(pt(q));
    if (head(g) === 'gr_circle') { const c = pt(kid(g, 'center')), e = pt(kid(g, 'end')); const r = Math.hypot(e.x - c.x, e.y - c.y); grow({ x: c.x - r, y: c.y - r }); grow({ x: c.x + r, y: c.y + r }); }
  }
  if (!isFinite(x0)) {
    warnings.push('No board outline on Edge.Cuts: the board area is taken from the copper.');
    for (const t of tracks) { grow(t.a); grow(t.b); }
  }
  const outline = { x0, y0, x1, y1 };
  if (stackupFrom === 'file' && isDefaultStackup(st.layers)) {
    // KiCad's untouched default spreads the board's thickness evenly over every dielectric: then the
    // heights are as much a guess as the εr, and the stackup counts as assumed.
    const d = st.layers.filter((l) => l.kind === 'dielectric');
    const even = d.length > 1 && d.every((l) => Math.abs(l.t - d[0].t) < 2e-6);
    stackupFrom = even ? 'assumed' : 'default';
    warnings.push(even
      ? "This file's stackup is KiCad's untouched default (every dielectric the same thickness, εr 4.5), so its heights are not your fabricator's either: impedance and crosstalk results are rough notes. Set the real stackup in KiCad under Board Setup → Physical Stackup to have them checked."
      : "Every dielectric in this file's stackup has εr 4.5, KiCad's default, so it is probably not your fabricator's. Impedances are judged over εr 3.9 to 4.5: set the real stackup in KiCad under Board Setup → Physical Stackup to judge them exactly.");
  }

  // No stackup of its own: look for the fabricator's in the board's own notes and parts.
  let stackupName: string | undefined, fabMask: Board['mask'] | undefined;
  if (stackupFrom === 'assumed') {
    const found = fabStackup(root, text, copper.length, thickness);
    if (found) {
      let k = 0;
      st.layers = found.layers.map((l) => (l.kind === 'copper' ? { kind: 'copper', name: copper[k++], t: l.t, er: 1, plane: false } : { kind: 'dielectric', name: l.name, t: l.t, er: l.er, plane: false, ...(l.tanD !== undefined ? { tanD: l.tanD } : {}) }));
      stackupName = found.name;
      fabMask = { F: found.mask, B: found.mask };
      if (found.exact) stackupFrom = 'fab';
      // The fab's stackup replaces the guess: drop the warning about it.
      for (let i = warnings.length - 1; i >= 0; i--) if (/no physical stackup|untouched default/.test(warnings[i])) warnings.splice(i, 1);
      warnings.push(found.exact
        ? `The file has no stackup of its own, but ${found.named ? `${found.why} names ${found.name}` : `it looks like a ${found.fab} board (${found.why}), and ${found.fab} has one stackup for it, ${found.name}`}, so that stackup is used and the results are checked. If the board was built on another, set it in KiCad under Board Setup → Physical Stackup.`
        : `The file has no stackup of its own, but it looks like a ${found.fab} board (${found.why}), so ${found.fab}'s standard stackup (${found.name}) is used. ${found.fab} builds this board on more than one stackup, so impedance and crosstalk results are rough notes. Name the stackup in a text on the board (JLC04161H-3313, say) or set it in KiCad under Board Setup → Physical Stackup to have them checked.`);
    }
  }

  // Picked by the designer (the plugin's or the site's stackup list, or <board>.impedora.json): the fab's
  // stackup replaces whatever the file has.
  if (opts.stackup && PRESET_LAYERS[opts.stackup]) {
    const ls = PRESET_LAYERS[opts.stackup]();
    if (ls.filter((l) => l.kind === 'copper').length === copper.length) {
      let k = 0;
      st.layers = ls.map((l) => (l.kind === 'copper' ? { kind: 'copper', name: copper[k++], t: l.t, er: 1, plane: false } : { kind: 'dielectric', name: l.name, t: l.t, er: l.er, plane: false, ...(l.tanD !== undefined ? { tanD: l.tanD } : {}) }));
      stackupName = opts.stackup; stackupFrom = 'fab';
      const m = /^OSH Park/.test(opts.stackup) ? OSH_MASK : FAB_MASK;
      fabMask = { F: m, B: m };
      for (let i = warnings.length - 1; i >= 0; i--) if (/stackup/i.test(warnings[i])) warnings.splice(i, 1);
      warnings.push(`Checked on ${opts.stackup}, as chosen, not the stackup in the file.`);
    } else warnings.push(`${opts.stackup} is a ${ls.filter((l) => l.kind === 'copper').length}-layer stackup and this board has ${copper.length} copper layers, so the file's stackup is used.`);
  }

  const mask: Board['mask'] = fabMask ?? {};
  const chosen = !!opts.stackup && stackupName === opts.stackup;
  if (!chosen) for (const l of kids(kid(kid(root, 'setup') ?? [], 'stackup') ?? [], 'layer')) {
    const side = l[1] === 'F.Mask' ? 'F' : l[1] === 'B.Mask' ? 'B' : null;
    if (!side) continue;
    const t = num(kid(l, 'thickness')?.[1]);
    if (t > 0) mask[side] = { t, er: num(kid(l, 'epsilon_r')?.[1]) || 3.8 };
  }

  // KiCad 10 files have no net list, so the nets come from what uses them: pads (an unrouted board has only these), tracks, vias, zones.
  const nets = [...new Set([...byNum.values(), ...parts.flatMap((p) => p.pads.map((x) => x.net)), ...tracks.map((t) => t.net), ...vias.map((v) => v.net), ...zones.map((z) => z.net)])].filter((n) => n !== '');
  if (tracks.length && !nets.some((n) => n)) warnings.push('No track or pad in this file has a net, so there are no signals to check. Update the board from the schematic in KiCad (Tools → Update PCB from Schematic, F8) and save it again.');
  const version = Number(kid(root as L, 'version')?.[1]) || 0;
  return { copper, stackup: st.layers, thickness, nets, tracks, vias, zones, parts, mask, stackupFrom, ...(drawn.length ? { drawn } : {}), ...(unfilled.size ? { unfilled: [...unfilled] } : {}), ...(version && version < 20200000 ? { legacy: true } : {}), ...(stackupName ? { stackupName } : {}), ...(stackupName?.startsWith('JLCPCB') ? { etch: 0.7 * 0.0254 } : {}), outline, edges, warnings };
}

/** Area of a polygon (mm²). KiCad fills are single fractured polygons, so holes are already subtracted. */
export function polyArea(p: Pt[]): number {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].x + p[i].x) * (p[j].y - p[i].y);
  return Math.abs(a) / 2;
}

/** Is the point inside the polygon (even-odd)? */
export function inPoly(q: Pt, p: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++)
    if ((p[i].y > q.y) !== (p[j].y > q.y) && q.x < ((p[j].x - p[i].x) * (q.y - p[i].y)) / (p[j].y - p[i].y) + p[i].x) c = !c;
  return c;
}

/** A polygon's bounding box and its edges binned by height, so a point test reads only the edges its ray can cross. */
interface Banded { x0: number; x1: number; y0: number; y1: number; dy: number; bins: Int32Array[]; p: Pt[] }
const bands = new WeakMap<Pt[], Banded>();
function banded(p: Pt[]): Banded {
  let b = bands.get(p);
  if (b) return b;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const q of p) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
  const n = Math.max(1, Math.min(8192, Math.ceil(p.length / 8))), dy = Math.max((y1 - y0) / n, 1e-9);
  const lists: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const lo = Math.max(0, Math.min(n - 1, Math.floor((Math.min(p[i].y, p[j].y) - y0) / dy))), hi = Math.min(n - 1, Math.floor((Math.max(p[i].y, p[j].y) - y0) / dy));
    for (let k = lo; k <= hi; k++) lists[k].push(i);
  }
  b = { x0, x1, y0, y1, dy, bins: lists.map((l) => Int32Array.from(l)), p };
  bands.set(p, b);
  return b;
}

/** A polygon's bounding box (cached). */
export function polyBox(p: Pt[]): { x0: number; x1: number; y0: number; y1: number } { return banded(p); }

/** inPoly, indexed: the same answer, fast on fills with hundreds of thousands of points. */
export function inPolyFast(q: Pt, poly: Pt[]): boolean {
  const b = banded(poly);
  if (q.x < b.x0 || q.x > b.x1 || q.y < b.y0 || q.y > b.y1) return false;
  const k = Math.min(b.bins.length - 1, Math.floor((q.y - b.y0) / b.dy));
  const p = b.p;
  let c = false;
  for (const i of b.bins[k]) {
    const j = i === 0 ? p.length - 1 : i - 1;
    if ((p[i].y > q.y) !== (p[j].y > q.y) && q.x < ((p[j].x - p[i].x) * (q.y - p[i].y)) / (p[j].y - p[i].y) + p[i].x) c = !c;
  }
  return c;
}

/** Does the line from a to c, r wide on each side, touch the polygon? */
export function meetsPoly(a: Pt, c: Pt, r: number, poly: Pt[]): boolean {
  const b = banded(poly);
  if (Math.max(a.x, c.x) + r < b.x0 || Math.min(a.x, c.x) - r > b.x1 || Math.max(a.y, c.y) + r < b.y0 || Math.min(a.y, c.y) - r > b.y1) return false;
  if (inPolyFast(a, poly) || inPolyFast(c, poly)) return true;
  const at = (y: number) => Math.max(0, Math.min(b.bins.length - 1, Math.floor((y - b.y0) / b.dy)));
  const x0 = Math.min(a.x, c.x) - r, x1 = Math.max(a.x, c.x) + r, y0 = Math.min(a.y, c.y) - r, y1 = Math.max(a.y, c.y) + r;
  for (let k = at(y0); k <= at(y1); k++) for (const i of b.bins[k]!) {
    const p = poly[i]!, q = poly[i === 0 ? poly.length - 1 : i - 1]!;
    // Most edges of a band are far to one side: a look at their ends is enough.
    if ((p.x < x0 && q.x < x0) || (p.x > x1 && q.x > x1) || (p.y < y0 && q.y < y0) || (p.y > y1 && q.y > y1)) continue;
    if (segGap(a, c, p, q) <= r) return true;
  }
  return false;
}

/** The distance between two straight segments (0 when they cross). */
export function segGap(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const side = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  const to = (p: Pt, q: Pt, r: Pt) => {
    const x = r.x - q.x, y = r.y - q.y, l = x * x + y * y, t = l ? Math.max(0, Math.min(1, ((p.x - q.x) * x + (p.y - q.y) * y) / l)) : 0;
    return Math.hypot(p.x - q.x - t * x, p.y - q.y - t * y);
  };
  return Math.min(to(a, c, d), to(b, c, d), to(c, a, b), to(d, a, b));
}

/** Solder mask as the fabricators' impedance calculators take it: 0.6 mil on the copper, εr 3.8 (mm);
 * OSH Park's construction drawings give εr 3.9 for its mask. */
const FAB_MASK = { t: 0.6 * 0.0254, er: 3.8 };
const OSH_MASK = { t: 0.6 * 0.0254, er: 3.9 };

/**
 * A fabricator stackup the board points to, when the file has none of its own. Exact when the board names
 * one stackup (a JLCPCB code such as JLC04161H-3313 anywhere in the file, or JLCPCB and a prepreg in one
 * note) or a fabricator with only one for that layer count (OSH Park, AISLER, Multi-CB); otherwise the fabricator's standard
 * one, from its name in a note on the board or the title block, or from LCSC part numbers on the parts
 * (JLCPCB assembly). Only for 1.6 mm boards, the only thickness the presets have.
 */
export function fabStackup(root: L, text: string, n: number, thickness: number): { name: string; fab: string; exact: boolean; named: boolean; why: string; layers: { kind: 'copper' | 'dielectric'; name: string; t: number; er: number; tanD?: number }[]; mask: { t: number; er: number } } | null {
  if (Math.abs(thickness - 1.6) > 0.1 || ![2, 4, 6].includes(n)) return null;
  const preset = (name: string) => (PRESET_LAYERS[name] ? PRESET_LAYERS[name]() : null);
  const pick = (name: string, fab: string, exact: boolean, why: string, named = false) => {
    const ls = preset(name);
    return ls && ls.filter((l) => l.kind === 'copper').length === n ? { name, fab, exact, named, why, layers: ls, mask: fab === 'OSH Park' ? OSH_MASK : FAB_MASK } : null;
  };
  // Notes drawn on the board and the title block (not footprint libraries, whose names often say JLCPCB).
  const notes: string[] = [];
  const walk = (x: SExp) => {
    if (!isL(x)) return;
    const h = head(x);
    if (h === 'footprint' || h === 'module') return;
    if (h === 'gr_text' || h === 'gr_text_box' || h === 'comment' || h === 'title' || h === 'company') { for (const a of x.slice(1)) if (typeof a === 'string') notes.push(a); return; }
    for (const c of x) walk(c);
  };
  walk(root);
  const code = text.match(/JLC0?([46])161H-?(7628|3313|2116|1080)/i);
  if (code) { const r = pick(`JLCPCB ${code[1]}-layer, 1.6 mm (JLC0${code[1]}161H-${code[2]})`, 'JLCPCB', true, 'the file', true); if (r) return r; }
  // The silkscreen mark where JLCPCB prints its order number (JLCJLCJLCJLC) counts as naming JLCPCB.
  for (const t of notes) {
    const pp = /JLC/i.test(t) ? t.match(/\b(7628|3313|2116|1080)\b/) : null;
    if (pp) { const r = pick(`JLCPCB ${n}-layer, 1.6 mm (JLC0${n}161H-${pp[1]})`, 'JLCPCB', true, 'a note on the board', true); if (r) return r; }
  }
  const said = (re: RegExp) => notes.some((t) => re.test(t));
  if (n === 4 && said(/AISLER/i)) return pick('AISLER 4-layer, 1.6 mm', 'AISLER', true, 'a note on the board names AISLER');
  if (n === 4 && said(/Multi[- ]?CB|Multi Circuit Boards/i)) return pick('Multi-CB 4-layer, 1.6 mm (4L-01)', 'Multi-CB', true, 'a note on the board names Multi-CB');
  if (said(/OSH ?Park/i)) return pick(`OSH Park ${n}-layer, 1.6 mm (${n === 2 ? 'FR4' : 'FR408HR'})`, 'OSH Park', true, 'a note on the board names OSH Park');
  const std = (fab: string, why: string) => fab === 'JLCPCB'
    ? pick(n === 2 ? 'JLCPCB 2-layer, 1.6 mm (JLC0216)' : `JLCPCB ${n}-layer, 1.6 mm (JLC0${n}161H-${n === 4 ? '7628' : '3313'})`, fab, n === 2, why)
    : pick(`PCBWay ${n}-layer, 1.6 mm`, fab, false, why);
  if (said(/PCB ?Way/i) && n > 2) return std('PCBWay', 'a note on the board names PCBWay');
  if (notes.some((t) => /JLCJLC/i.test(t))) return std('JLCPCB', 'its silkscreen has JLCPCB\'s order-number mark');
  if (said(/JLC/i)) return std('JLCPCB', 'a note on the board names JLCPCB');
  // JLCPCB assembly: LCSC part numbers (C25804) in a part's fields.
  if (/\(property "(LCSC|LCSC[ _]?(Part|PN|#)[^"]*|JLC(PCB)?[ _]?(Part|PN|#)[^"]*)" "C\d{3,}"/i.test(text)) return std('JLCPCB', 'its parts carry LCSC part numbers, for JLCPCB assembly');
  return null;
}

/** A stackup left at KiCad's default dielectric: εr 4.5 on every layer. Real fab stackups give each material its own. */
export function isDefaultStackup(ls: ImportedLayer[]): boolean {
  const d = ls.filter((l) => l.kind === 'dielectric');
  return d.length > 0 && d.every((l) => Math.abs(l.er - 4.5) < 1e-6);
}

/**
 * A typical 1.6 mm stackup for a board with n copper layers, assumed when a file has none: 0.1 mm under
 * each outer layer, as most fabricators build. (KiCad's own default spreads the thickness evenly over
 * every dielectric, 0.48 mm each on 4 layers, which no fabricator builds.)
 */
export function defaultStackup(n: number): ImportedLayer[] {
  const cu = (i: number): ImportedLayer => ({ kind: 'copper', name: i === 0 ? 'F.Cu' : i === n - 1 ? 'B.Cu' : `In${i}.Cu`, t: 35e-6, er: 1, plane: false });
  if (n <= 2) return [cu(0), { kind: 'dielectric', name: 'Core', t: 1.51e-3, er: 4.5, plane: false, tanD: 0.02 }, { ...cu(1), name: 'B.Cu' }];
  const out: ImportedLayer[] = [];
  const core = (1.6e-3 - n * 35e-6 - (n - 2) * 0.1e-3) / Math.max(1, (n - 2) / 2);
  for (let i = 0; i < n; i++) {
    out.push(cu(i));
    if (i < n - 1) out.push({ kind: 'dielectric', name: i % 2 === 0 ? 'Prepreg' : 'Core', t: i % 2 === 0 ? 0.1e-3 : Math.max(core, 0.1e-3), er: 4.5, plane: false, tanD: 0.02 });
  }
  return out;
}

/**
 * KiCad 5 and older let a copper layer be called anything ("bottom_copper", "GND power") and used that name all through
 * the file. By their numbers (0 the front, 31 the back) they get KiCad's own names back, so sides, planes and tracks are read right.
 */
function outerNames(root: L): void {
  const to = new Map<string, string>();
  for (const l of (kid(root, 'layers') ?? []).filter(isL)) {
    const n = Number(l[0]), name = String(l[1]);
    if (!Number.isInteger(n) || n < 0 || n > 31 || !/^(signal|power|mixed|jumper)$/.test(String(l[2]))) continue;
    if (n === 0 && name !== 'F.Cu') to.set(name, 'F.Cu');
    else if (n === 31 && name !== 'B.Cu') to.set(name, 'B.Cu');
    else if (n > 0 && n < 31 && !/\.Cu$/.test(name)) to.set(name, `In${n}.Cu`);
  }
  if (!to.size) return;
  const walk = (x: L, table: boolean) => {
    const h = String(x[0]);
    for (let k = 1; k < x.length; k++) {
      const v = x[k];
      if (isL(v)) walk(v, table || h === 'layers');
      else if ((table || h === 'layer' || h === 'layers') && to.has(String(v))) x[k] = to.get(String(v))!;
    }
  };
  for (const x of root) if (isL(x)) walk(x, false);
}

/** A three-point arc (KiCad 6+) as straight chords, about 7.5° each. */
function arcChords(a: Pt, m: Pt, c: Pt): [Pt, Pt][] {
  const d = 2 * (a.x * (m.y - c.y) + m.x * (c.y - a.y) + c.x * (a.y - m.y));
  if (Math.abs(d) < 1e-12) return [[a, c]];
  const sq = (p: Pt) => p.x * p.x + p.y * p.y;
  const o = { x: (sq(a) * (m.y - c.y) + sq(m) * (c.y - a.y) + sq(c) * (a.y - m.y)) / d, y: (sq(a) * (c.x - m.x) + sq(m) * (a.x - c.x) + sq(c) * (m.x - a.x)) / d };
  const r = Math.hypot(a.x - o.x, a.y - o.y);
  const t0 = Math.atan2(a.y - o.y, a.x - o.x), tm = Math.atan2(m.y - o.y, m.x - o.x), t1 = Math.atan2(c.y - o.y, c.x - o.x);
  const norm = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  // Sweep from a through m to c, in whichever direction passes m.
  let sweep = norm(t1 - t0);
  if (norm(tm - t0) > sweep) sweep -= 2 * Math.PI;
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
  const out: [Pt, Pt][] = [];
  for (let k = 0; k < n; k++) {
    const u = t0 + (sweep * k) / n, v = t0 + (sweep * (k + 1)) / n;
    out.push([{ x: o.x + r * Math.cos(u), y: o.y + r * Math.sin(u) }, { x: o.x + r * Math.cos(v), y: o.y + r * Math.sin(v) }]);
  }
  return out;
}
