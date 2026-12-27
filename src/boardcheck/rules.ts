/**
 * Board check rules: each one reads the board (board.ts) and the confirmed intent (intent.ts) and
 * returns findings. The numbers come from the trace and via models in physics/: Impedora's field solver on
 * impedora.com, and published closed-form models (kicad/openPhysics.ts) in the open-source KiCad plugin.
 */
import { copperOpen } from './opens';
import { backwards } from './backwards';
import { nanoAnalogOnly } from './nanopins';
import { supplyOnSignal } from './supplypins';
import { traceWidths } from './widths';
import type { Board, Pad, Part, Pt, Track, Via } from './board';
import { polyArea, polyBox, inPolyFast, inPoly } from './board';
import type { DiffPair, Intent } from './intent';
import { base, type Role } from './intent';

/** USB 2.0 at full speed (12 Mb/s), set by intent.ts from the chip on the pair, with no netclass asking for an impedance. */
const fullSpeed = (r: Role) => r.kind === 'usb2' && r.rate < 100e6 && !r.netclass;
/** Names that do say a pair is a link, though not which one: DVI_0±, D1_PHY_TX_P/N, UP_HUB_RX_P/N, D_DN1±. */
const LINK_NAME = /(^|[/_ ])(TXC?|RXC?|RXD?|TXD?|TPOUT|TPIN|TP[TR]X?|[TR]D|CLK[A-Z]?|CK|DVI|TMDS|HDMI|LVDS|DP|PHY|USB\d*|HUB|CAM|CSI|DSI|HSIO|PCIE|SATA|SERDES|ETH|MDI|LANE|D_DN|D_UP|D|DATA|SS|HS)\d*([/_ ±+-]|[PN]\b|$)/i;
/** A pair by its two names alone (AMP_IN±, CELL_A±, S±): nothing says it is a fast link, so how it is routed is a note, not a mistake. */
const guessed = (f: { name: string; role: Role }) => f.role.kind === 'pair' && !f.role.netclass && !LINK_NAME.test(f.name);
const FS_NOTE = ' This USB runs at full speed (12 Mb/s, all its chip supports), where edges take 4 ns or more: impedance and matching start to matter only on runs of tens of centimetres.';
import { traceStackIn, type Layer } from '../state/stack';
import { pairOdd, pairOddCoarse, solveTraceStack, traceGeometry, widthForTarget, type PairOdd, type TraceStack } from '../physics/traceModel';
import { lineAt } from '../physics/traceLoss';
import { solveTraceModeCoarse } from '../physics/fieldSolver2d';
import { checkVia } from './viacheck';
import { capRatings, railVolts } from './ratings';
import { feeds, vcaps } from './feeds';
import { opamps } from './opamps';
import { ownCaps, sameAddress, deadPullups, openEnds } from './companions';
import { autoReset } from './autoreset';
import { partNumbers } from './partname';
import { orderedAs } from './orderedas';
import { silent } from './silent';
import { crossed } from './crossed';
import { radio } from './radio';
import { families } from './families';
import { levels } from './levels';
import { sharedLines } from './shared';
import { pinOrder, unlessReordered } from './pinorder';
import { weighDoubt } from './doubt';
import { packages } from './packages';
import { connectorEdges } from './edges';
import { modules } from './modules';
import { feedbackDividers } from './divider';
import { mainsSpacing } from './mains';
import { traceCurrent } from './current';
import { wiring } from './wiring';
import { values } from './values';
import { fabLimits } from './dfm';
import { protection } from './protect';
import { guard } from './guard';
import { ioLevels } from './io';
import { gateLimit, overLimit } from './limits';
import { usbC, crystals, antennas, regulators, mcuPins, programming, strapping, basics, LDO, farads, ohms, pinNames, isCap, returns } from './design';
import { converterBoard, opampSupplies, strip } from './pinouts';

export type Severity = 'fail' | 'warn' | 'pass' | 'info';
export interface Finding {
  rule: string; severity: Severity; title: string; detail: string; nets: string[]; layer?: string; at?: Pt;
  /** Set by runChecks (run.ts): the finding's key for ignoring it (ignore.ts). */
  key?: string;
  /** Set by applyIgnores: the designer accepted it, with this reason ('' for none). */
  ignored?: string;
}

const GROUNDISH = /^(GND|AGND|DGND|PGND|SGND|CGND|GNDA|GNDD|GNDREF|GNDPWR|GND_?ISO|VSS|VSSA|VSSQ|GROUND|EARTH|0V|\w*[A-Z]_0V)$/i;

/**
 * The stackup as calculator layers, with a copper layer marked as a plane when one net's pour covers
 * at least half the board there. Layer ids are the index in the list.
 */
export function boardLayers(b: Board): { layers: Layer[]; planeNet: Record<string, string> } {
  const o = b.outline, area = Math.max((o.x1 - o.x0) * (o.y1 - o.y0), 1e-9);
  const planeNet: Record<string, string> = {};
  // On 4+ layers an outer pour is shared with routing, not a reference plane (as on the Stackup page).
  const candidates = b.copper.length <= 2 ? b.copper : b.copper.slice(1, -1);
  const routed = new Map<string, number>();
  for (const t of b.tracks) routed.set(t.layer, (routed.get(t.layer) ?? 0) + Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y));
  const busiest = Math.max(1e-9, ...routed.values());
  for (const name of candidates) {
    const cover = new Map<string, number>();
    for (const z of b.zones) if (z.layer === name) cover.set(z.net, (cover.get(z.net) ?? 0) + z.polys.reduce((s, p) => s + polyArea(p), 0));
    const best = [...cover.entries()].sort((a, c) => c[1] - a[1] || (GROUNDISH.test(base(c[0])) ? 1 : 0) - (GROUNDISH.test(base(a[0])) ? 1 : 0))[0];
    // A layer that carries a real share of the routing is a signal layer flooded with copper, not a
    // plane: planes carry almost none (a few % of the busiest layer's track length at most).
    if (best && best[1] / area >= 0.35 && (routed.get(name) ?? 0) < 0.3 * busiest) planeNet[name] = best[0];
  }
  const layers: Layer[] = b.stackup.map((l, i) => ({ id: i, kind: l.kind, name: l.name, t: l.t, er: l.er, plane: l.kind === 'copper' ? !!planeNet[l.name] : false, ...(l.tanD !== undefined ? { tanD: l.tanD } : {}) }));
  return { layers, planeNet };
}

const len = (t: Track) => Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y);

/** An arc as short chords (0.1 mm or less), a straight track as itself. */
function chords(t: Track): Track[] {
  if (!t.mid) return [t];
  const { a, mid: m, b } = t;
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-12) return [{ ...t, mid: undefined }];
  const cx = ((a.x ** 2 + a.y ** 2) * (m.y - b.y) + (m.x ** 2 + m.y ** 2) * (b.y - a.y) + (b.x ** 2 + b.y ** 2) * (a.y - m.y)) / d;
  const cy = ((a.x ** 2 + a.y ** 2) * (b.x - m.x) + (m.x ** 2 + m.y ** 2) * (a.x - b.x) + (b.x ** 2 + b.y ** 2) * (m.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy), a0 = Math.atan2(a.y - cy, a.x - cx);
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ab = norm(Math.atan2(b.y - cy, b.x - cx) - a0), am = norm(Math.atan2(m.y - cy, m.x - cx) - a0);
  const sweep = am <= ab ? ab : ab - 2 * Math.PI;
  const n = Math.max(2, Math.min(256, Math.ceil(Math.abs(sweep) * r / 0.1)));
  const at = (k: number) => ({ x: cx + r * Math.cos(a0 + (sweep * k) / n), y: cy + r * Math.sin(a0 + (sweep * k) / n) });
  return Array.from({ length: n }, (_, k) => ({ net: t.net, layer: t.layer, w: t.w, a: at(k), b: at(k + 1) }));
}

/**
 * Where the two halves of a pair run side by side on one layer: width, gap and length (mm), weighted by
 * length. Each half is walked in steps of 0.1 mm and measured to the nearest stretch of its partner that
 * runs the same way, so a partner split into several tracks, rounded corners and coupled serpentines all
 * count as coupled, at the gap they really have.
 */
const SECTIONS = new WeakMap<Board, Map<string, ReturnType<typeof pairSectionsOf>>>();
export function pairSections(b: Board, pair: DiffPair) {
  let m = SECTIONS.get(b);
  if (!m) SECTIONS.set(b, (m = new Map()));
  const k = `${pair.p}|${pair.n}`;
  return m.get(k) ?? m.set(k, pairSectionsOf(b, pair)).get(k)!;
}

function pairSectionsOf(b: Board, pair: DiffPair) {
  type G = { layer: string; length: number; wSum: number; gSum: number; at: Pt; all: Pt[]; bga: boolean };
  // Stretches under a BGA's ball field are their own sections: pairs neck down there on purpose.
  const fields = bgaFields(b);
  const inField = (q: Pt) => fields.some((r) => q.x > r.x0 && q.x < r.x1 && q.y > r.y0 && q.y < r.y1);
  const groups = new Map<string, G>();
  let total = 0, coupled = 0;
  const P = b.tracks.filter((t) => t.net === pair.p).flatMap(chords), N = b.tracks.filter((t) => t.net === pair.n).flatMap(chords);
  const cos15 = 0.966;
  // Where the pair fans out to its own pads (a connector pin, an AC-coupling capacitor, a BGA ball) the
  // gap follows the pad pitch: coupled or not, that stretch is not a section of the route.
  const pads = b.parts.flatMap((p) => p.pads).filter((q) => q.net === pair.p || q.net === pair.n).map((q) => ({ at: q.at, r: Math.max(q.w, q.h) / 2 + 0.5 }));
  const fanout = (q: Pt) => pads.some((p) => Math.abs(p.at.x - q.x) < p.r && Math.abs(p.at.y - q.y) < p.r && dist(p.at, q) < p.r);
  for (const t of P) {
    const L = len(t);
    if (L < 1e-6) continue;
    total += L;
    const ux = (t.b.x - t.a.x) / L, uy = (t.b.y - t.a.y) / L;
    const reach = 5 * t.w + 0.5 + t.w;
    const x0 = Math.min(t.a.x, t.b.x) - reach - 1, x1 = Math.max(t.a.x, t.b.x) + reach + 1, y0 = Math.min(t.a.y, t.b.y) - reach - 1, y1 = Math.max(t.a.y, t.b.y) + reach + 1;
    const cand = N.filter((u) => u.layer === t.layer && Math.max(u.a.x, u.b.x) > x0 && Math.min(u.a.x, u.b.x) < x1 && Math.max(u.a.y, u.b.y) > y0 && Math.min(u.a.y, u.b.y) < y1)
      .map((u) => { const M = len(u); return { u, M, vx: (u.b.x - u.a.x) / (M || 1), vy: (u.b.y - u.a.y) / (M || 1) }; })
      .filter((c) => c.M > 1e-6 && Math.abs(ux * c.vx + uy * c.vy) >= cos15);
    if (!cand.length) continue;
    const n = Math.max(1, Math.ceil(L / 0.1)), step = L / n;
    for (let k = 0; k < n; k++) {
      const q = { x: t.a.x + ux * (k + 0.5) * step, y: t.a.y + uy * (k + 0.5) * step };
      let best: { gap: number; w: number } | null = null;
      for (const c of cand) {
        const s = Math.max(0, Math.min(c.M, (q.x - c.u.a.x) * c.vx + (q.y - c.u.a.y) * c.vy));
        const d = Math.hypot(q.x - (c.u.a.x + c.vx * s), q.y - (c.u.a.y + c.vy * s));
        const gap = d - (t.w + c.u.w) / 2;
        if (gap <= 0 || gap > 5 * t.w + 0.5) continue;
        if (!best || gap < best.gap) best = { gap, w: (t.w + c.u.w) / 2 };
      }
      if (!best) continue;
      coupled += step;
      // Gaps within 5 µm are one section (a fab holds neither closer); the section reports their mean.
      const bga = inField(q);
      const key = `${fanout(q) ? 'F|' : ''}${bga ? 'B|' : ''}${t.layer}|${Math.round(best.w * 1000)}|${Math.round(best.gap / 0.005)}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { layer: t.layer, length: 0, wSum: 0, gSum: 0, at: q, all: [], bga }));
      g.length += step; g.wSum += best.w * step; g.gSum += best.gap * step;
      if (g.all.length < 400) g.all.push(q);
    }
  }
  // Merge sections on one layer and width whose gaps differ by under 8% (the bends of a serpentine,
  // where the gap opens slightly): their impedance differs by a percent or two.
  const merged: G[] = [];
  // Fan-out stretches only when the pair has nothing else (a short hop between two parts).
  const route = [...groups.entries()].filter(([k]) => !k.startsWith('F|')).map(([, g]) => g);
  for (const g of (route.length ? route : [...groups.values()]).sort((x, y) => y.length - x.length)) {
    const into = merged.find((m) => m.layer === g.layer && m.bga === g.bga && Math.abs(m.wSum / m.length - g.wSum / g.length) < 0.0015 && Math.abs(m.gSum / m.length - g.gSum / g.length) <= 0.08 * (m.gSum / m.length));
    if (!into) { merged.push(g); continue; }
    // The section keeps the gap of its longest part, the one the designer set.
    const k = (into.length + g.length) / into.length;
    into.length += g.length; into.wSum *= k; into.gSum *= k;
    if (into.all.length < 400) into.all.push(...g.all.slice(0, 400 - into.all.length));
  }
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const sections = merged.map((g) => ({
    layer: g.layer, w: r3(g.wSum / g.length), gap: r3(g.gSum / g.length), length: g.length, at: g.at,
    pts: g.all.filter((_, i) => i % Math.max(1, Math.ceil(g.all.length / 12)) === 0),
  }));
  return { sections: sections.sort((a, c) => c.length - a.length), total, coupled };
}

/**
 * How long a stretch must be to matter (mm): about half the signal's rise time in flight, with the rise
 * time taken as 30% of a bit (5 mm at USB 3, 3 mm at PCIe Gen 3, 16 mm at a 1.5 Gb/s MIPI lane), never
 * under 2 mm. Shorter, the edge passes it before it can reflect as a step.
 */
export function shortFor(rate: number): number {
  return Math.max(2, 0.15 * (1e9 / rate) * (300 / 1.85));
}

/** The differential impedances each interface is commonly built to (Ω). */
const PLAUSIBLE: Record<DiffPair['role']['kind'], number[]> = {
  usb2: [90], usb3: [85, 90], ethernet: [100], pcie: [85, 100], sata: [85, 100], hdmi: [100], dp: [85, 100], lvds: [100], mipi: [85, 100], pair: [85, 90, 100], rf: [50, 100],
  // Single-ended. DDR: 40 Ω (TI AM62x, NXP), 50 Ω (TI DDR3, AMD, Micron), up to 60 Ω point to point (TI).
  ddr: [40, 50, 60], se: [50],
};

/** The caveat on a result from an assumed stackup. */
const roughNote = (b: Board) => b.stackupName
  ? ` The file has no stackup of its own, so this is a rough figure on ${b.stackupName}, the likely one.`
  : " The file has no stackup of its own (none, or KiCad's untouched default), so this is a rough figure.";

/**
 * The cross-section a pair section is solved in: the stackup around its layer, with any pour that covers
 * the run taken as a reference there even on a layer that is not a plane board-wide (a ground pour on a
 * mixed signal layer, or on the outer layer above an inner trace), and the solder mask on an outer layer.
 */
function sectionStack(b: Board, layers: Layer[], s: { layer: string; pts: Pt[] }) {
  const id = layers.findIndex((l) => l.name === s.layer);
  const local = layers.map((l) => (l.kind === 'copper' && !l.plane && l.name !== s.layer
    && s.pts.filter((q) => b.zones.some((z) => z.layer === l.name && z.polys.some((p) => inPolyFast(q, p)))).length * 2 >= s.pts.length ? { ...l, plane: true } : l));
  const stack = id >= 0 ? traceStackIn(local, id) : null;
  const side = s.layer === b.copper[0] ? b.mask.F : s.layer === b.copper[b.copper.length - 1] ? b.mask.B : undefined;
  const mask = side ? { t: side.t * 1e-3, tBase: 2 * side.t * 1e-3, er: side.er, tanD: 0.025 } : undefined;
  return { id, stack, mask };
}

/** Pair solves shared between rules and boards: one per cross-section, width and gap rounded to 5 µm. */
const PAIR_SOLVES = new Map<string, PairOdd>();
function solvePairSection(stack: TraceStack, mask: { t: number; tBase: number; er: number; tanD: number } | undefined, w: number, gap: number, t: number, coarse: boolean, etch = 0): PairOdd {
  const rw = Math.round(w / 0.005) * 0.005, rg = Math.round(gap / 0.005) * 0.005;
  const { names: _n, ...xs } = stack;
  const key = `${rw}|${rg}|${t}|${etch}|${JSON.stringify(xs)}|${JSON.stringify(mask ?? null)}`;
  const hit = PAIR_SOLVES.get(key) ?? (coarse ? PAIR_SOLVES.get(`${key}|c`) : undefined);
  if (hit) return hit;
  if (PAIR_SOLVES.size > 4000) PAIR_SOLVES.clear();
  const r = (coarse ? pairOddCoarse : pairOdd)({ stack, w: rw * 1e-3, t, s: rg * 1e-3, mask, ...(etch > 0 && t > 0 ? { narrow: etch * 1e-3 } : {}) });
  PAIR_SOLVES.set(coarse ? `${key}|c` : key, r);
  return r;
}

/**
 * The trace width that hits a target at the same gap, on this cross-section: the number to put in KiCad's
 * netclass. Two to four coarse field solves (within about 0.4%), rounded to the micrometre KiCad takes.
 * Null when the search does not settle or the width comes out off any fab's scale.
 */
function widthToHit(target: number, w0: number, z0: number, solveW: (w: number) => number): number | null {
  const r = widthForTarget(target, (w) => solveW(w * 1e3), { w: w0 * 1e-3, z: z0 }, NaN, { min: 0.03e-3, max: 3e-3 });
  if (!r.converged && Math.abs(r.z / target - 1) > 0.02) return null;
  const mm = Math.round(r.w * 1e6) / 1e3;
  return mm >= 0.03 && mm <= 3 ? mm : null;
}
/** The fix in numbers: the width (and gap) for the target, and where it goes in KiCad. */
function fixWidth(target: number, w: number | null, gap: number | null, layer: string, net: 'pair' | 'single', sameGap = true): string {
  if (w === null) return '';
  const thin = w < 0.09 ? ` That is thinner than most fabs make (0.09 mm, 3.5 mil): ${net === 'pair' ? 'widen the gap as well, or ' : ''}route it on a layer closer to its plane.` : '';
  // Wide because the plane is far below (a 2-layer board's 1.5 mm): the numbers are right but nobody routes it so.
  const wide = w > 0.6 ? ` That is wide because the plane is far below ${layer}: a 4-layer board, or a ground pour beside the ${net === 'pair' ? 'pair' : 'trace'} with vias (coplanar), gets there with narrow traces.` : '';
  const g = gap === null ? '' : sameGap ? ` at the same ${gap} mm gap` : ` with a ${gap.toFixed(3)} mm gap`;
  return net === 'pair'
    ? ` For ${target} Ω here: ${w.toFixed(3)} mm traces${g}, on ${layer} of this stackup (KiCad: Board Setup → Net Classes, DP Width ${w.toFixed(3)}, DP Gap ${gap === null ? '' : sameGap ? gap : gap.toFixed(3)}).${thin}${wide}`
    : ` For ${target} Ω here: ${w.toFixed(3)} mm wide, on ${layer} of this stackup (KiCad: Board Setup → Net Classes, Track Width ${w.toFixed(3)}).${thin}${wide}`;
}

/** A short netclass name for an interface, for the examples in the findings (USB3_90R, PCIE_100R). */
const classTag = (k: DiffPair['role']['kind']) => ({ usb2: 'USB', usb3: 'USB3', ethernet: 'ETH', pcie: 'PCIE', sata: 'SATA', hdmi: 'HDMI', dp: 'DP', lvds: 'LVDS', mipi: 'MIPI', pair: 'DIFF', rf: 'RF', ddr: 'DDR', se: 'SE' } as Record<string, string>)[k] ?? 'DIFF';

/** Rule 1: each pair's differential impedance on every layer and width it is routed at, against its target. */
export function pairImpedance(b: Board, intent: Intent, tol = 0.1): Finding[] {
  const { layers } = boardLayers(b);
  const out: Finding[] = [];
  const fields = bgaFields(b);
  const groups = new Map<string, { i: number; name: string; nets: string[]; label: string; kind: DiffPair['role']['kind']; w: number; gap: number; z: number; layer: string; target: number; severity: Severity; offAll: boolean }[]>();
  for (const pair of intent.pairs) {
    const { sections } = pairSections(b, pair);
    if (!sections.length) { out.push({ rule: 'impedance', severity: 'info', title: `${pair.name}: not routed as a coupled pair`, detail: 'The two halves never run side by side, so there is no differential impedance to check.', nets: [pair.p, pair.n] }); continue; }
    // Per layer: its main run, and other runs only when 5 mm or longer (breakouts are the coupling rule's).
    const shown = sections.filter((x, k) => x.length >= 2 && (x.length >= 5 || sections.findIndex((y) => y.layer === x.layer) === k));
    for (const s of shown) {
      const { id, stack, mask } = sectionStack(b, layers, s);
      if (!stack) { out.push({ rule: 'impedance', severity: fullSpeed(pair.role) || guessed(pair) ? 'info' : 'warn', title: `${pair.name} on ${s.layer}: no reference plane`, detail: `No copper pour covers most of the board next to ${s.layer}, so the pair has no plane to be referenced to and its impedance is not controlled.${fullSpeed(pair.role) ? FS_NOTE : ''}`, nets: [pair.p, pair.n], layer: s.layer }); continue; }
      // A stretch that can only be a note (too short to matter, under a BGA, or on an assumed stackup) is
      // solved on the coarse grid: within about 0.4%, an eighth of the work.
      const shortL = shortFor(pair.role.rate);
      const underBga = s.pts.filter((q) => fields.some((r) => q.x > r.x0 && q.x < r.x1 && q.y > r.y0 && q.y < r.y1)).length * 2 > s.pts.length;
      // The pair's whole run at this width counts, over every layer: a pair drawn too thin all the way, split
      // into short stretches by its layer changes, reflects over its total length, not one stretch's.
      // The same gap too: a stretch squeezed closer than the rest (64 Ω where the pair runs 71 Ω) reflects over its own length.
      const runL = sections.filter((x) => Math.abs(x.w - s.w) <= 0.05 * s.w && Math.abs(x.gap - s.gap) <= Math.max(0.02, 0.1 * s.gap)).reduce((a, x) => a + x.length, 0);
      const noteOnly = b.stackupFrom === 'assumed' || runL < shortL || underBga;
      const zo = solvePairSection(stack, mask, s.w, s.gap, layers[id].t, noteOnly, b.etch);
      const z = zo.z;
      // KiCad's default εr (4.5) is at the top of FR-4's range: the board may be built at any εr down to
      // about 3.9, which raises the impedance. Judged on whichever end of that range comes nearest the
      // target, so the result stands whatever laminate the fabricator uses. The other end from the same
      // solve: the dielectric's share of the capacitance scales with εr − 1 (within about 1% of a second solve).
      const er0 = stack.below[0]?.er ?? 4.5;
      const eeLow = 1 + (zo.eeff - 1) * (3.9 - 1) / (er0 - 1);
      const zOther = b.stackupFrom === 'default' && er0 > 3.9 ? z * Math.sqrt(zo.eeff / eeLow) : z;
      const zMin = Math.min(z, zOther), zMax = Math.max(z, zOther);
      const zJudge = Math.min(zMax, Math.max(zMin, pair.role.z));
      const off = (zJudge - pair.role.z) / pair.role.z;
      // With a guessed target, a pair within tolerance of another impedance its interface is built to (a PCIe
      // reference clock at 100 Ω rather than 85 Ω) passes: the designer may have chosen that one.
      const other = !pair.role.netclass && PLAUSIBLE[pair.role.kind].some((zt) => zt !== pair.role.z && Math.abs(Math.min(zMax, Math.max(zMin, zt)) - zt) / zt <= tol);
      const raw: Severity = Math.abs(off) <= tol || other ? 'pass' : Math.abs(off) <= 2 * tol ? 'warn' : 'fail';
      // Only as sure as the stackup: an assumed one, or KiCad's default εr, gives notes.
      // A guessed target (no netclass) also caps it at a check: the designer may have chosen another impedance.
      // An electrically short stretch hardly shows (see shortFor).
      // Necked down to escape a BGA: thinner traces between the balls are how every BGA is routed (underBga).
      // With a guessed target, a fail needs the pair off every impedance that interface is built to (PCIe at
      // 85 or 100 Ω, say): 134 Ω is wrong whichever the designer chose.
      const offAll = PLAUSIBLE[pair.role.kind].every((zt) => Math.abs(Math.min(zMax, Math.max(zMin, zt)) - zt) / zt > 2 * tol);
      // Short is relative to how far off it is: a stretch reflects about Γ = Δz / Σz of an edge, for at most
      // its share of the rise time, so a gross mismatch (17 Ω on a 90 Ω USB pair: Γ 0.68) shows on a stretch
      // a seventh as long as a mild one does.
      const gamma = Math.abs(zJudge - pair.role.z) / (zJudge + pair.role.z);
      const tooShort = runL < shortL * Math.min(1, 0.1 / Math.max(gamma, 1e-6));
      // Nor is a pair known only by its two names (Out_L_+ and Out_L_-) sure to be a fast link: an audio output has no impedance.
      const severity: Severity = raw === 'pass' ? raw : guessed(pair) || fullSpeed(pair.role) || b.stackupFrom === 'assumed' || tooShort || underBga ? 'info' : !pair.role.netclass && raw === 'fail' && !offAll ? 'warn' : raw;
      const caveat = (underBga && raw !== 'pass' ? ' It runs under a BGA, where pairs neck down to pass between the balls: fine if it widens back to the target once clear of the field.' : '') + (b.stackupFrom === 'file' || b.stackupFrom === 'fab' ? '' : b.stackupFrom === 'assumed' ? roughNote(b) : ` The file's stackup has KiCad's default εr 4.5, so it is also solved at 3.9 (${zOther.toFixed(1)} Ω) and judged on the end nearer the target: check the stackup against your fabricator's.`)
        + (fullSpeed(pair.role) && raw !== 'pass' ? FS_NOTE : '')
        + (pair.role.netclass || raw === 'pass' || fullSpeed(pair.role) ? '' : ` The ${pair.role.z} Ω target is the usual one for ${pair.role.label}: if you designed for another, name the netclass after its impedance (for example "${classTag(pair.role.kind)}_${pair.role.z === 100 ? 90 : 100}R"), or set the interface in the fast-net list on the Board check page.`);
      // Off target and worth fixing (not a breakout under a BGA, not on a stackup the file does not give):
      // the width that hits it, at the same gap.
      let fix = '';
      if (raw !== 'pass' && !underBga && b.stackupFrom !== 'assumed') {
        const solveAt = (w: number, gap: number) => pairOddCoarse({ stack, w: w * 1e-3, t: layers[id].t, s: gap * 1e-3, mask, ...(b.etch && layers[id].t > 0 ? { narrow: b.etch * 1e-3 } : {}) }).z;
        const same = widthToHit(pair.role.z, s.w, z, (w) => solveAt(w, s.gap));
        // Much wider than its gap is an odd pair (tightly coupled fat traces): widen both, the gap equal to the width.
        if (same !== null && same > 2 * s.gap) {
          const tied = widthToHit(pair.role.z, s.w, solveAt(s.w, s.w), (w) => solveAt(w, w));
          fix = tied !== null ? fixWidth(pair.role.z, tied, tied, s.layer, 'pair', false) : fixWidth(pair.role.z, same, s.gap, s.layer, 'pair');
        } else fix = fixWidth(pair.role.z, same, s.gap, s.layer, 'pair');
      }
      if (severity !== 'pass' && !pair.role.netclass) {
        const key = [s.layer, s.w, s.gap, z.toFixed(1), pair.role.z, severity].join('|');
        groups.set(key, [...(groups.get(key) ?? []), { i: out.length, name: pair.name, nets: [pair.p, pair.n], label: pair.role.label, kind: pair.role.kind, w: s.w, gap: s.gap, z, layer: s.layer, target: pair.role.z, severity, offAll }]);
      }
      out.push({
        rule: 'impedance',
        severity,
        title: `${pair.name} on ${s.layer}: ${z.toFixed(1)} Ω differential, target ${pair.role.z} Ω`,
        detail: `${s.w} mm traces, ${s.gap} mm gap, ${s.length.toFixed(1)} mm long${mask ? `, under ${(mask.t * 1e6).toFixed(0)} µm of solder mask` : ''}. ${Math.abs(off) <= tol ? 'Within' : 'Outside'} ±${tol * 100}% of the ${pair.role.netclass ? `${pair.role.netclass} netclass` : pair.role.label} target (${off >= 0 ? '+' : ''}${(off * 100).toFixed(0)}%).${other && Math.abs(off) > tol ? ` It is within ±${tol * 100}% of ${PLAUSIBLE[pair.role.kind].filter((zt) => zt !== pair.role.z).join(' or ')} Ω, the other impedance ${pair.role.label} is built to, so it passes.` : ''}${caveat}${fix}`,
        nets: [pair.p, pair.n], layer: s.layer,
      });
    }
  }
  // The same off-target geometry on several pairs with a guessed target is a deliberate design choice
  // more often than a mistake (an 85 Ω or 80 Ω class): one finding for the group, not one per pair.
  const drop = new Set<number>();
  for (const g of groups.values()) {
    if (g.length < 3) continue;
    const f = g[0], names = g.map((x) => x.name), labels = [...new Set(g.map((x) => x.label))];
    g.forEach((x) => drop.add(x.i));
    out.push({
      rule: 'impedance', severity: f.severity,
      title: `${g.length} pairs on ${f.layer}: ${f.z.toFixed(1)} Ω differential, target ${f.target} Ω`,
      detail: `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''} (${labels.join(', ')}) all use ${f.w} mm traces with a ${f.gap} mm gap, which solves to ${f.z.toFixed(1)} Ω. ${g.every((x) => x.offAll) ? `That is far from every impedance ${labels.join(' and ')} is built to, so the geometry was not set for impedance: work out the width and gap for this stackup on the Differential pair page.` : `The ${f.target} Ω target is only the usual one for ${labels.join(' and ')}: the same geometry on this many pairs is usually a deliberate impedance. ${b.project ? `Their netclass in the .kicad_pro names no impedance: name it after one (for example "${classTag(g[0].kind)}_${f.target === 100 ? 90 : 100}R") so each pair is checked against it, or set the interface in the fast-net list on the Board check page.` : "Add the board's .kicad_pro so each pair is checked against its netclass, or set the interface in the fast-net list on the Board check page."}`}`,
      nets: g.flatMap((x) => x.nets), layer: f.layer,
    });
  }
  if (drop.size) { const kept = out.filter((_, k) => !drop.has(k)); out.length = 0; out.push(...kept); }
  return out;
}

// ---------- rule 1c: insertion loss against the interface's board budget ----------

/**
 * The share of a link's insertion-loss budget at Nyquist that the board's own routing may use (dB), by
 * interface and bit rate. PCIe: PCI-SIG's split of the end-to-end budget (22 dB at 8 GT/s, 28 at 16, 36 at
 * 32) after the root package, the CEM connector and the add-in card (Astera Labs for PCI-SIG, 2021); an
 * add-in card gets the card's share, which also holds the endpoint package. USB 3.2: the informative 8.5 dB
 * for a host or a device, die to connector, at 2.5 GHz (Gen 1) and 5 GHz (Gen 2).
 */
const LOSS_BUDGETS: { kind: DiffPair['role']['kind']; rate: number; system: number; card?: number; source: string }[] = [
  { kind: 'pcie', rate: 8e9, system: 10.3, card: 6.5, source: 'PCI-SIG: 22 dB end to end at 8 GT/s, less 3.5 dB root package, 1.7 dB connector and 6.5 dB add-in card' },
  { kind: 'pcie', rate: 16e9, system: 13.5, card: 8, source: 'PCI-SIG: 28 dB end to end at 16 GT/s, less 5 dB root package, 1.5 dB connector and 8 dB add-in card' },
  { kind: 'pcie', rate: 32e9, system: 16, card: 9.5, source: 'PCI-SIG: 36 dB end to end at 32 GT/s, less 9 dB root package, 1.5 dB connector and 9.5 dB add-in card' },
  { kind: 'usb3', rate: 5e9, system: 8.5, source: 'USB 3.2: 8.5 dB for a host or a device, die to connector, at 2.5 GHz' },
  { kind: 'usb3', rate: 10e9, system: 8.5, source: 'USB 3.2: 8.5 dB for a host or a device, die to connector, at 5 GHz' },
];

/** Copper foil roughness (Huray, ten-point Rz) for the two ends of the range: very low profile and standard foil. */
const RZ_SMOOTH = 2e-6, RZ_STANDARD = 6e-6;

/**
 * Rule 1c: each PCIe and USB 3 pair's trace loss at the interface's Nyquist frequency, from the field
 * solution of each section it is routed at (the same solve as the impedance rule) and the loss model of the
 * Trace page: conductor loss with copper roughness, and dielectric loss from the stackup's loss tangent.
 * It is given as a range, from very low profile foil (Rz 2 µm) to standard foil (Rz 6 µm), and for KiCad's
 * default loss tangent (0.02) from 0.016 to 0.02, the span of ordinary FR-4. A fix when even the low end is
 * over the board's share of the budget, a check when the high end is over three quarters of it: AC
 * capacitors and connector launches take the rest. Vias are counted from the Via page's model.
 */
export function insertionLoss(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  const { layers, planeNet } = boardLayers(b);
  const viaStyles = new Map<string, ReturnType<typeof checkVia>>();
  const planeNets = new Set(Object.values(planeNet));
  // A card that plugs in by its edge (gold fingers) holds the add-in card's share; otherwise the board is
  // taken as the system board.
  // (KiCad's Connector_PCBEdge, a card bracket, or a PCIexpress_x4 edge footprint that is not a slot).
  const card = b.parts.some((p) => { const s = `${p.lib} ${p.value}`; return /PCBEdge|BUS_PCI|PCI_?e(xpress)?.*(Edge|Finger|bracket)|(Edge|bracket).*PCI_?e|M\.?2.*(Card|Edge|Finger)/i.test(s) || (/PCI_?express[_-]?x\d/i.test(s) && !/slot|socket|receptacle|vertical|right.?angle|SMT|THT/i.test(s)); });
  for (const pair of intent.pairs) {
    if (/reference clock/.test(pair.role.label)) continue;
    const bud = LOSS_BUDGETS.filter((x) => x.kind === pair.role.kind && x.rate <= pair.role.rate * 1.01).pop();
    if (!bud) continue;
    const { sections, total } = pairSections(b, pair);
    if (!sections.length || total < 1) continue;
    const f = bud.rate / 2;
    const budget = card && bud.card ? bud.card : bud.system;
    let lo = 0, hi = 0, done = 0, perLo = 0, perHi = 0, generic = false;
    const parts: string[] = [];
    for (const s of sections) {
      if (s.length < 0.5) continue;
      const { id, stack, mask } = sectionStack(b, layers, s);
      if (!stack) continue;
      const t = layers[id].t;
      // The impedance rule's solve when there is one, else the coarse grid: the loss moves by a fraction of a percent.
      const zo = solvePairSection(stack, mask, s.w, s.gap, t, true, b.etch);
      // KiCad writes 0.02 for every dielectric it was not told about: ordinary FR-4 is 0.016 to 0.02.
      const tdOf = (x: number) => (x > 0 ? x : 0.02);
      const isGeneric = zo.tanD.slice(1, -1).every((x) => !(x > 0) || Math.abs(x - 0.02) < 1e-6);
      generic ||= isGeneric;
      const setup = (rz: number, k: number) => ({ er: zo.er, tanD: zo.tanD.map((x, i) => (i === 0 ? 0 : i === zo.tanD.length - 1 ? x : tdOf(x) * k)), fRef: 1e9, w: s.w * 1e-3, t, roughness: { model: 'huray' as const, rz } });
      const a = lineAt(zo.mode, setup(RZ_SMOOTH, isGeneric ? 0.8 : 1), f).loss * 1e-3;
      const c = lineAt(zo.mode, setup(RZ_STANDARD, 1), f).loss * 1e-3;
      lo += a * s.length; hi += c * s.length; done += s.length;
      if (s === sections[0]) { perLo = a; perHi = c; }
      if (parts.length < 3 && s.length >= 1) parts.push(`${s.length.toFixed(0)} mm on ${s.layer} at ${(c * 25.4).toFixed(2)} dB/in`);
    }
    if (!done) continue;
    // The uncoupled rest of the route (breakouts to pads) at the loss of the main section.
    const rest = Math.max(0, total - done);
    lo += perLo * rest; hi += perHi * rest;
    // Each layer change: the pair's vias through the Via page's model (as the via stub rule runs it), at
    // the same frequency. Vias of one style (layers, drill, pad, pitch to the partner, ground vias around
    // it) are alike on a board, so each style is modelled once, on the first via of it, and counted for all.
    let vLoss = 0, nVias = 0, unmodelled = 0;
    const kinds = new Map<string, { v: Via; ls: string[]; n: number }>();
    for (const v of b.vias.filter((x) => x.net === pair.p)) {
      const ls = viaLayers(b, v);
      if (ls.length < 2) continue;
      const k = `${v.kind}|${ls[0]}|${ls[ls.length - 1]}|${v.drill}|${v.size}`;
      const e = kinds.get(k);
      if (e) e.n++; else kinds.set(k, { v, ls, n: 1 });
    }
    for (const { v, ls, n } of kinds.values()) {
      nVias += n;
      const partner = b.vias.filter((x) => x.net === pair.n && x.kind === v.kind).sort((x, y) => dist(x.at, v.at) - dist(y.at, v.at))[0] ?? null;
      // The style includes the ground vias around it (how many within 2.5 mm, and the nearest to 0.25 mm),
      // which set its return path.
      const gnd = b.vias.filter((g) => planeNets.has(g.net) && g.kind === 'through').map((g) => dist(g.at, v.at)).filter((d) => d <= 2.5).sort((x, y) => x - y);
      const style = `${v.kind}|${ls[0]}|${ls[ls.length - 1]}|${v.drill}|${v.size}|${partner ? (Math.round(dist(partner.at, v.at) / 0.1) * 0.1).toFixed(1) : '-'}|${gnd.length}|${gnd.length ? Math.round(gnd[0] / 0.25) : '-'}|${pair.role.z}|${f}`;
      const m = viaStyles.has(style) ? viaStyles.get(style)! : (v.kind === 'through' ? checkVia(b, layers, planeNet, v, ls, partner, pair.role.z, 50, f) : null);
      viaStyles.set(style, m);
      if (m) vLoss += m.loss * n; else unmodelled += n;
    }
    lo += vLoss; hi += vLoss;
    const sev: Severity = lo > budget ? 'fail' : hi > 0.75 * budget ? 'warn' : 'pass';
    const shown: Severity = sev !== 'pass' && b.stackupFrom === 'assumed' ? 'info' : sev;
    const share = card && bud.card ? "add-in card's share" : "system board's share";
    out.push({
      rule: 'loss', severity: shown,
      title: `${pair.name}: ${lo.toFixed(1)} to ${hi.toFixed(1)} dB of loss at ${(f / 1e9).toFixed(f % 1e9 ? 1 : 0)} GHz`,
      detail: `${total.toFixed(0)} mm of route (${parts.join(', ')})${nVias ? `, and ${nVias} layer ${nVias === 1 ? 'change' : 'changes'}${vLoss > 0 ? ` (${vLoss.toFixed(1)} dB from the via model${unmodelled ? `; ${unmodelled} with no plane around ${unmodelled === 1 ? 'it' : 'them'} to model against, not counted` : ''})` : unmodelled ? ' with no plane around them to model against, not counted' : ''}` : ''}. Solved for its own cross-section with the stackup's loss tangent${generic ? ' (KiCad\'s default 0.02, so taken as 0.016 to 0.02, the span of ordinary FR-4)' : ''} and copper from very low profile (Rz 2 µm) to standard foil (Rz 6 µm). ${pair.role.label} allows the ${share} ${budget} dB at this frequency (${bud.source}${card && bud.card ? ', the card figure including the endpoint package' : ''}). ${sev === 'fail' ? 'Even the low end is over it, before AC capacitors and connectors: shorten the route, use a lower-loss laminate, or add a redriver.' : sev === 'warn' ? 'The high end is over three quarters of it, and AC capacitors and connector launches take more: check with your laminate\'s loss tangent and foil, or shorten the route.' : 'Well within it.'}${b.stackupFrom === 'assumed' ? roughNote(b) : ''} If the link also runs on a module or another board, their routing shares the same budget.`,
      nets: [pair.p, pair.n], layer: sections[0].layer,
    });
  }
  return out;
}

// ---------- rule 1b: single-ended impedance ----------

/** The single-ended impedances each kind of net is built to (Ω), when no netclass names one. */
const PLAUSIBLE_SE: Partial<Record<DiffPair['role']['kind'], number[]>> = { rf: [50], ddr: [40, 50, 60], se: [50] };

/**
 * Ground copper on the trace's own layer, beside it: the distance (mm) from each edge to the nearest
 * ground pour, looked for out to `reach`. Infinity on a side with none.
 */
function groundBeside(onGround: (q: Pt) => boolean, q: Pt, n: Pt, w: number, reach: number): [number, number] {
  const out: [number, number] = [Infinity, Infinity];
  ([1, -1] as const).forEach((sd, k) => {
    for (let d = 0.025; d <= reach + 1e-9; d += 0.025) if (onGround({ x: q.x + sd * n.x * (w / 2 + d), y: q.y + sd * n.y * (w / 2 + d) })) { out[k] = d; break; }
  });
  return out;
}

/**
 * Rule 1b: the impedance of single-ended fast nets (RF lines, DDR data, address and command, and any net
 * in a single-ended netclass) on every layer and width they run at, from the trace model with the
 * solder mask and any ground pour beside the trace (coplanar ground). Nets with the same geometry and
 * result are reported together.
 */
export function singleImpedance(b: Board, intent: Intent, tol = 0.1): Finding[] {
  const { layers, planeNet } = boardLayers(b);
  const fields = bgaFields(b);
  const solved = new Map<string, number>();
  const ground = new Set([...Object.values(planeNet), ...b.nets.filter((n) => GND.test(base(n)))]);
  const gz = new Map<string, Pt[][]>();
  for (const z of b.zones) if (ground.has(z.net)) gz.set(z.layer, [...(gz.get(z.layer) ?? []), ...z.polys]);
  const nearestOf = (r: { z: number; nc?: string; kind: string; ztarget: number[] }) => r.ztarget.reduce((m, t) => (Math.abs(r.z - t) / t < Math.abs(r.z - m) / m ? t : m));
  type Row = { ztarget: number[]; nets: string[]; label: string; kind: string; layer: string; w: number; gapText: string; z: number; target: string; severity: Severity; len: number[]; mask?: number; caveat: string; nc?: string };
  const rows = new Map<string, Row>();
  const plain: Finding[] = [];
  const classes = [...new Set(intent.singles.filter((s) => s.role.netclass).map((s) => s.role.z))];
  for (const s of intent.singles) {
    const tr = b.tracks.filter((t) => t.net === s.net).flatMap(chords);
    if (!tr.length) continue;
    const pads = b.parts.flatMap((p) => p.pads.filter((q) => q.net === s.net));
    const nearPad = (q: Pt) => pads.some((p) => dist(p.at, q) < Math.max(p.w, p.h) / 2 + 0.5);
    const secs = new Map<string, { layer: string; w: number; length: number; pts: { q: Pt; n: Pt }[] }>();
    for (const t of tr) {
      const L = len(t);
      if (L < 1e-6) continue;
      const rw = Math.round(t.w / 0.005) * 0.005, key = `${t.layer}|${rw}`;
      const sec = secs.get(key) ?? secs.set(key, { layer: t.layer, w: rw, length: 0, pts: [] }).get(key)!;
      sec.length += L;
      const n = { x: -(t.b.y - t.a.y) / L, y: (t.b.x - t.a.x) / L };
      for (let u = 0.25; u < L; u += 0.5) {
        const q = { x: t.a.x + (t.b.x - t.a.x) * u / L, y: t.a.y + (t.b.y - t.a.y) * u / L };
        if (!nearPad(q)) sec.pts.push({ q, n });
      }
    }
    const all = [...secs.values()].sort((x, y) => y.length - x.length);
    // Per layer: its main run, and other widths only when 5 mm or longer (neck-downs at pins are not lines).
    const shown = all.filter((x, k) => x.length >= 2 && x.pts.length >= 2 && (x.length >= 5 || all.findIndex((y) => y.layer === x.layer) === k));
    const targets = s.role.netclass ? [s.role.z] : PLAUSIBLE_SE[s.role.kind] ?? [s.role.z];
    const target = s.role.netclass ? `${s.role.z} Ω` : targets.length > 1 ? `${targets[0]} to ${targets[targets.length - 1]} Ω` : `${targets[0]} Ω`;
    for (const sec of shown) {
      const id = layers.findIndex((l) => l.name === sec.layer);
      const pts = sec.pts.filter((_, i) => i % Math.max(1, Math.ceil(sec.pts.length / 24)) === 0);
      const local = layers.map((l) => (l.kind === 'copper' && !l.plane && l.name !== sec.layer
        && pts.filter((p) => b.zones.some((z) => z.layer === l.name && z.polys.some((pp) => inPolyFast(p.q, pp)))).length * 2 >= pts.length ? { ...l, plane: true } : l));
      const stack = id >= 0 ? traceStackIn(local, id) : null;
      const rk = `${s.role.kind}|${s.role.netclass ?? ''}|${sec.layer}`;
      if (!stack) {
        const k = `${rk}|noplane`;
        const r = rows.get(k);
        if (r) { r.nets.push(s.net); r.len.push(sec.length); continue; }
        rows.set(k, { ztarget: targets, nets: [s.net], label: s.role.label, kind: s.role.kind, layer: sec.layer, w: sec.w, gapText: '', z: NaN, target, severity: 'warn', len: [sec.length], caveat: '', nc: s.role.netclass });
        continue;
      }
      // Ground pour beside the trace pulls the impedance down once it is within about 3 heights.
      const h = stack.below.reduce((x, l) => x + l.h, 0) * 1e3;
      const onG = (q: Pt) => (gz.get(sec.layer) ?? []).some((pp) => inPolyFast(q, pp));
      const sides = pts.map((p) => groundBeside(onG, p.q, p.n, sec.w, 3 * h));
      const sideGap = (k: 0 | 1) => { const f = sides.map((x) => x[k]).filter(Number.isFinite); return f.length * 2 >= sides.length ? median(f) : Infinity; };
      const gl = sideGap(0), gr = sideGap(1);
      // Gaps rounded to 25 µm up to 0.2 mm and 50 µm above, where a step moves the impedance well under 1%.
      const q25 = (g: number) => (g <= 0.2 ? Math.max(0.025, Math.round(g / 0.025) * 0.025) : Math.round(g / 0.05) * 0.05);
      const side = sec.layer === b.copper[0] ? b.mask.F : sec.layer === b.copper[b.copper.length - 1] ? b.mask.B : undefined;
      const mask = side ? { t: side.t * 1e-3, tBase: 2 * side.t * 1e-3, er: side.er, tanD: 0.025 } : undefined;
      const solve = (gap?: number, w = sec.w) => {
        // Keyed by the cross-section itself: pours far from the trace do not change it.
        const { names: _n, ...xs } = stack;
        const key = `${w}|${gap ?? '-'}|${layers[id].t}|${JSON.stringify(xs)}|${JSON.stringify(mask ?? null)}`;
        let z = solved.get(key);
        if (z === undefined) { z = solveTraceStack({ stack, w: w * 1e-3, t: layers[id].t, mask, ...(gap ? { coplanarGap: gap * 1e-3 } : {}), ...(b.etch ? { narrow: b.etch * 1e-3 } : {}) }).z; solved.set(key, z); }
        return z;
      };
      let z: number, gapText: string;
      // The impedance at another width with the same surroundings (for the width that hits the target).
      let at: (w: number) => number;
      if (Number.isFinite(gl) && Number.isFinite(gr)) { const g = q25((gl + gr) / 2); at = (w) => solve(g, w); z = at(sec.w); gapText = `, ground pour ${g.toFixed(3)} mm from both edges`; }
      else if (Number.isFinite(gl) || Number.isFinite(gr)) {
        // Pour on one side only: half the added capacitance, so the harmonic mean of the two solves.
        const g = q25(Math.min(gl, gr));
        at = (w) => 2 / (1 / solve(undefined, w) + 1 / solve(g, w)); z = at(sec.w); gapText = `, ground pour ${g.toFixed(3)} mm from one edge`;
      } else { at = (w) => solve(undefined, w); z = at(sec.w); gapText = ''; }
      const near = targets.reduce((m, t) => (Math.abs(z - t) / t < Math.abs(z - m) / m ? t : m));
      const off = (z - near) / near;
      const raw: Severity = Math.abs(off) <= tol ? 'pass' : Math.abs(off) <= 2 * tol ? 'warn' : 'fail';
      const underBga = pts.filter((p) => fields.some((r) => p.q.x > r.x0 && p.q.x < r.x1 && p.q.y > r.y0 && p.q.y < r.y1)).length * 2 > pts.length;
      const short = sec.length < shortFor(s.role.rate);
      // Built to another single-ended netclass of the same board (40Ohm-se_DQ geometry in 50Ohm-se): more
      // likely a net put in the wrong class than a trace built wrong, so a check.
      const other = s.role.netclass ? classes.find((c) => c !== s.role.z && Math.abs(z - c) / c <= tol) : undefined;
      const severity: Severity = raw === 'pass' ? raw : b.stackupFrom === 'assumed' || short || underBga ? 'info' : other && raw === 'fail' ? 'warn' : b.stackupFrom === 'default' && raw === 'fail' && Math.abs(off) <= 2 * tol + 0.08 ? 'warn' : raw;
      const caveat = (raw === 'pass' ? '' : short ? ` At ${sec.length.toFixed(1)} mm it is short against the edge rate, so a mismatch hardly shows.` : '')
        + (underBga && raw !== 'pass' ? ' It runs under a BGA, where traces neck down between the balls.' : '')
        + (other && raw !== 'pass' ? ` That is the ${other} Ω of another netclass on this board: check which class the net belongs in.` : '')
        + (b.stackupFrom === 'file' || b.stackupFrom === 'fab' ? '' : b.stackupFrom === 'assumed' ? roughNote(b) : " The file's stackup has KiCad's default εr (4.5); FR-4 runs down to about 3.9, a few percent higher in impedance: check it against your fabricator's.");
      const k = `${rk}|${sec.w}|${gapText}|${z.toFixed(1)}|${severity}`;
      const r = rows.get(k);
      if (r) { r.nets.push(s.net); r.len.push(sec.length); continue; }
      // Off target and worth fixing: the width that hits the nearest target, in the same surroundings.
      const fix = raw !== 'pass' && !underBga && b.stackupFrom !== 'assumed' && Number.isFinite(z) ? fixWidth(near, widthToHit(near, sec.w, z, at), null, sec.layer, 'single') : '';
      rows.set(k, { ztarget: targets, nets: [s.net], label: s.role.label, kind: s.role.kind, layer: sec.layer, w: sec.w, gapText, z, target, severity, len: [sec.length], mask: mask && mask.t * 1e6, caveat: caveat + fix, nc: s.role.netclass });
    }
  }
  // Without a netclass, a DDR net built to an impedance of its own stands out against the others on its
  // layer: memory buses are routed to one impedance per layer, so 45 Ω among 68 Ω is a net routed at the
  // wrong width, even though 45 Ω alone would be a fine DDR impedance.
  for (const r of rows.values()) {
    if (r.kind !== 'ddr' || r.nc || Number.isNaN(r.z) || r.severity === 'info') continue;
    const peers = [...rows.values()].filter((x) => x.kind === 'ddr' && !x.nc && x.layer === r.layer && !Number.isNaN(x.z));
    const maj = peers.reduce((m, x) => (x.nets.length > m.nets.length ? x : m), peers[0]);
    if (maj !== r && maj.nets.length >= 3 && maj.nets.length >= 3 * r.nets.length && Math.abs(r.z - maj.z) / maj.z > 2 * tol) {
      if (r.severity === 'pass') r.severity = 'warn';
      r.caveat += ` The other ${maj.nets.length} DDR nets on ${r.layer} are ${maj.z.toFixed(1)} Ω (${+maj.w.toFixed(3)} mm): a memory bus is routed to one impedance, so check this net's width.`;
    }
  }
  for (const r of rows.values()) {
    const many = r.nets.length > 1;
    const who = many ? `${r.nets.length} ${r.label} nets` : r.nets[0];
    const names = many ? `${r.nets.slice(0, 4).map(base).join(', ')}${r.nets.length > 4 ? ` and ${r.nets.length - 4} more` : ''}: ` : '';
    const lens = r.len.length > 1 ? `${Math.min(...r.len).toFixed(1)} to ${Math.max(...r.len).toFixed(1)} mm long` : `${r.len[0].toFixed(1)} mm long`;
    const from = r.nc ? `the ${r.nc} netclass` : r.kind === 'ddr' ? 'DDR layout guides (40 Ω from TI and NXP, 50 Ω from TI, AMD and Micron, up to 60 Ω point to point)' : r.kind === 'rf' ? 'RF practice' : 'the netclass';
    if (Number.isNaN(r.z)) {
      plain.push({ rule: 'impedance', severity: 'warn', title: `${who} on ${r.layer}: no reference plane`, detail: `${names}No copper pour covers most of the board next to ${r.layer}, so ${many ? 'these traces have' : 'the trace has'} no plane to be referenced to and the impedance is not controlled.`, nets: r.nets, layer: r.layer });
      continue;
    }
    plain.push({
      rule: 'impedance', severity: r.severity,
      title: `${who} on ${r.layer}: ${r.z.toFixed(1)} Ω, target ${r.target}`,
      detail: `${names}${+r.w.toFixed(3)} mm trace${many ? 's' : ''}, ${lens}${r.mask ? `, under ${r.mask.toFixed(0)} µm of solder mask` : ''}${r.gapText}. ${Math.abs(r.z - nearestOf(r)) / nearestOf(r) <= tol ? 'Within' : 'Outside'} ±${tol * 100}% of ${r.target}, from ${from}.${r.caveat}${r.severity === 'pass' || r.nc ? '' : ` If you designed for another impedance, put the nets in a netclass named after it (for example "${r.label.replace(/[^A-Za-z0-9]/g, '')}_40R").`}`,
      nets: r.nets, layer: r.layer,
    });
  }
  return plain;
}

// ---------- shared geometry ----------

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const C0 = 299792458;

/** The copper layers a via actually connects on its net: where a track of that net ends on it. */
export function viaLayers(b: Board, v: Via): string[] {
  const r = Math.max(v.size / 2, 0.05);
  const on = new Set<string>();
  for (const t of b.tracks) if (t.net === v.net && (dist(t.a, v.at) <= r || dist(t.b, v.at) <= r)) on.add(t.layer);
  return b.copper.filter((c) => on.has(c));
}

/** The plane layer a signal layer is referenced to: the nearest plane, below for the top half of the board, above for the bottom half. */
export function refPlane(b: Board, planeNet: Record<string, string>, layer: string): string | undefined {
  const i = b.copper.indexOf(layer), n = b.copper.length;
  if (i < 0) return undefined;
  const order = i < n / 2 ? [1, -1] : [-1, 1];
  // The nearest plane through the dielectric carries most of the return current; on a tie, the one toward
  // the board's middle.
  const f = facesOf(b), at = f[layer], gap = (l: string) => (at && f[l] ? Math.min(Math.abs(f[l].top - at.bottom), Math.abs(at.top - f[l].bottom)) : Infinity);
  let best: string | undefined, bestD = Infinity;
  for (let d = 1; d < n; d++) for (const dir of order) {
    const j = i + dir * d, l = b.copper[j];
    if (j < 0 || j >= n || !planeNet[l]) continue;
    const g = gap(l) === Infinity ? d * 1e3 : gap(l);
    if (g < bestD - 1e-6) { best = l; bestD = g; }
  }
  return best;
}

const median = (v: number[]) => { const s = [...v].sort((a, c) => a - c); return s.length ? s[s.length >> 1] : 0; };

/** The pad fields of BGAs and other fine-pitch parts with 49 pins or more (bounding boxes, mm). */
export function bgaFields(b: Board): { x0: number; x1: number; y0: number; y1: number }[] {
  // A grid of balls, not a fine-pitch connector with 50 or more pins in two rows (a CM4's DF40, an M.2 slot):
  // at least four distinct rows and columns of pads.
  const rows = (v: number[]) => new Set(v.map((x) => Math.round(x * 20))).size;
  return b.parts.filter((p) => p.pads.length >= 49 && median(p.pads.map((q) => Math.max(q.w, q.h))) <= 0.8 && rows(p.pads.map((q) => q.at.x)) >= 4 && rows(p.pads.map((q) => q.at.y)) >= 4).map((p) => {
    const xs = p.pads.map((q) => q.at.x), ys = p.pads.map((q) => q.at.y);
    return { x0: Math.min(...xs) - 0.5, x1: Math.max(...xs) + 0.5, y0: Math.min(...ys) - 0.5, y1: Math.max(...ys) + 0.5 };
  });
}

const faceCache = new WeakMap<Board, Record<string, { top: number; bottom: number }>>();
function facesOf(b: Board) { let f = faceCache.get(b); if (!f) faceCache.set(b, (f = copperFaces(b))); return f; }

/** Depth (mm) of each copper layer's top and bottom face, from the board's top surface. */
function copperFaces(b: Board): Record<string, { top: number; bottom: number }> {
  const out: Record<string, { top: number; bottom: number }> = {};
  let d = 0;
  for (const l of b.stackup) { if (l.kind === 'copper') out[l.name] = { top: d * 1e3, bottom: (d + l.t) * 1e3 }; d += l.t; }
  return out;
}

const fastNets = (intent: Intent) => [
  ...intent.pairs.map((p) => ({ name: p.name, nets: [p.p, p.n], role: p.role })),
  ...intent.singles.map((s) => ({ name: s.net, nets: [s.net], role: s.role })),
];
/** Single-ended memory and netclass nets: judged by memory layout guides rather than SerDes ones. */
const isSE = (k: string) => k === 'ddr' || k === 'se';
/**
 * TI's AM62x DDR4 guide: ground vias within ±250 mil of a transition via (AMD asks 50 mil, TI's rule of
 * thumb is 100 mil). The loosest official figure is the line; past twice that is a fix.
 */
const SE_RETURN = 6.35;

const v2 = (x: number) => x.toFixed(2);
const ghz = (f: number) => (f / 1e9 < 10 ? (f / 1e9).toFixed(1) : (f / 1e9).toFixed(0));

// ---------- rule 2: via stubs ----------

/**
 * The through via with the longest unused barrel on each fast net, run through the Via page's model
 * (checked against 3D): its drill and pad from the file, its antipad measured from the plane pours, its
 * partner via for a pair and the ground vias near it (viacheck.ts). Fail: a notch below 1.3× the Nyquist
 * frequency or over 2 dB lost there; check: a notch below 2× or over 0.7 dB. With no plane around the
 * via to model it against, the quarter-wave rule, with a 3× margin because real notches come lower.
 */
export function viaStubs(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  const { layers, planeNet } = boardLayers(b);
  const faces = copperFaces(b);
  const diel = b.stackup.filter((l) => l.kind === 'dielectric');
  const er = diel.reduce((s, l) => s + l.er * l.t, 0) / Math.max(diel.reduce((s, l) => s + l.t, 0), 1e-12) || 4.2;
  const T = b.thickness;
  for (const f of fastNets(intent)) {
    const nyq = f.role.kind === 'rf' ? f.role.rate : f.role.rate / 2;
    let worst: { stub: number; at: Pt; layers: string[]; v: Via } | null = null, count = 0;
    for (const v of b.vias.filter((x) => f.nets.includes(x.net) && x.kind === 'through')) {
      const ls = viaLayers(b, v);
      if (ls.length < 2) continue;
      count++;
      const top = faces[ls[0]]?.top ?? 0, bottom = faces[ls[ls.length - 1]]?.bottom ?? T;
      const stub = Math.max(top, T - bottom);
      if (!worst || stub > worst.stub) worst = { stub, at: v.at, layers: ls, v };
    }
    if (!worst) continue;
    if (worst.stub < 0.05) { out.push({ rule: 'stubs', severity: 'pass', title: `${f.name}: no via stubs`, detail: `All ${count} vias run between the outer layers, so no barrel is left unused.`, nets: f.nets }); continue; }
    const what = f.role.kind === 'rf' ? 'carrier' : 'Nyquist frequency';
    const from = worst.layers[0], to = worst.layers[worst.layers.length - 1];
    // Far below where any stub of this length resonates: nothing to model.
    const qw = C0 / (4 * (worst.stub / 1000) * Math.sqrt(er));
    if (qw >= 20 * nyq) {
      out.push({ rule: 'stubs', severity: 'pass', title: `${f.name}: via stub ${worst.stub.toFixed(2)} mm, too short to matter at ${ghz(nyq)} GHz`, detail: `The via from ${from} to ${to} leaves ${worst.stub.toFixed(2)} mm of barrel unused. By the quarter-wave rule a stub this short resonates near ${ghz(qw)} GHz, over twenty times the ${ghz(nyq)} GHz ${what} of ${f.role.label}, so it costs this signal next to nothing.`, nets: f.nets, layer: from, at: worst.at });
      continue;
    }
    // The other half of a pair: its via nearest this one.
    const other = f.nets.find((n) => n !== worst!.v.net);
    const partner = other ? b.vias.filter((x) => x.net === other && x.kind === 'through').sort((x, y) => dist(x.at, worst!.at) - dist(y.at, worst!.at))[0] ?? null : null;
    const m = checkVia(b, layers, planeNet, worst.v, worst.layers, partner, f.nets.length === 2 ? f.role.z : 100, f.nets.length === 2 ? 50 : f.role.z, nyq);
    if (m) {
      const tooLow = m.notch !== null && m.notch < 1.3 * nyq, low = m.notch !== null && m.notch < 2 * nyq;
      // On an assumed stackup the via's planes and depths are guesses: a note, not a verdict.
      const sev0: Severity = tooLow || m.loss > 2 ? 'fail' : low || m.loss > 0.7 ? 'warn' : 'pass';
      const sev: Severity = b.stackupFrom === 'assumed' && sev0 !== 'pass' ? 'info' : sev0;
      const notchText = m.notch === null ? 'no notch in the sweep' : `its notch at ${ghz(m.notch)} GHz`;
      const read = `${m.diff ? `a pair of vias ${m.pitch.toFixed(2)} mm apart` : m.merged ? 'each via of the pair on its own, as their antipads merge' : 'a single via'}, ${v2(worst.v.drill)} mm drill, ${v2(worst.v.size)} mm pad, ${v2(m.antipad)} mm antipad read from the planes, ${m.ground ? `${m.ground} ground ${m.ground === 1 ? 'via' : 'vias'} nearby` : 'no ground via nearby'}`;
      const past = nyq > m.fValid ? ` The ${ghz(nyq)} GHz ${what} is past the ${ghz(m.fValid)} GHz this kind of via is checked to against 3D, so take the numbers as indicative.` : '';
      out.push({
        rule: 'stubs', severity: sev,
        title: `${f.name}: via stub ${worst.stub.toFixed(2)} mm, ${m.loss.toFixed(1)} dB loss at ${ghz(nyq)} GHz`,
        detail: `The via from ${from} to ${to} leaves ${worst.stub.toFixed(2)} mm of barrel unused. Impedora's via model (${read}) gives ${m.loss.toFixed(2)} dB insertion loss and ${m.rl.toFixed(0)} dB return loss at the ${ghz(nyq)} GHz ${what} of ${f.role.label}, with ${notchText}.${past}${b.stackupFrom === 'assumed' ? ' The file has no stackup, so the layer depths are assumed.' : ''} ${sev === 'pass' ? 'Fine at this speed.' : 'Backdrill it, or route on layers that use the whole barrel. Open it on the Via page to try both.'}`,
        nets: f.nets, layer: from, at: worst.at,
      });
      continue;
    }
    // No plane around the via to model it against: the quarter-wave rule, which is optimistic.
    const notch = C0 / (4 * (worst.stub / 1000) * Math.sqrt(er));
    const ratio = notch / nyq;
    const sev: Severity = ratio >= 3 ? 'pass' : ratio >= 1.5 ? 'warn' : 'fail';
    out.push({
      rule: 'stubs', severity: sev,
      title: `${f.name}: longest via stub ${worst.stub.toFixed(2)} mm, notch near ${ghz(notch)} GHz`,
      detail: `A via from ${from} to ${to} leaves ${worst.stub.toFixed(2)} mm of barrel unused. With no plane around it to model it against, the quarter-wave rule puts its notch near ${ghz(notch)} GHz, ${ratio.toFixed(0)}× the ${ghz(nyq)} GHz ${what} of ${f.role.label}. ${sev === 'pass' ? 'Far enough above.' : 'Real notches come lower than this rule: backdrill the via or route on layers that use the whole barrel.'}`,
      nets: f.nets, layer: from, at: worst.at,
    });
  }
  return out;
}

// ---------- rule 3: return vias where a fast signal changes reference plane ----------

/** The net of the pour around a point on a layer (most of 24 points 0.6 to 1.5 mm away), or null. */
export function localNet(b: Board, layer: string, at: Pt): string | null {
  const zs = b.zones.filter((z) => z.layer === layer);
  if (!zs.length) return null;
  const count = new Map<string, number>();
  for (const r of [0.6, 1.0, 1.5]) for (let i = 0; i < 8; i++) {
    const q = { x: at.x + r * Math.cos((i * Math.PI) / 4), y: at.y + r * Math.sin((i * Math.PI) / 4) };
    for (const z of zs) if (z.polys.some((p) => inPolyFast(q, p))) { count.set(z.net, (count.get(z.net) ?? 0) + 1); break; }
  }
  const best = [...count.entries()].sort((x, y) => y[1] - x[1])[0];
  return best && best[1] >= 6 ? best[0] : null;
}

export function returnVias(b: Board, intent: Intent): Finding[] {
  const { planeNet } = boardLayers(b);
  const out: Finding[] = [];
  const thPads = b.parts.flatMap((p) => p.pads.filter((q) => q.layers.includes('*.Cu')));
  // Two-pad capacitors and the two nets they join, at their centre.
  const caps2 = b.parts.filter((p) => /^C\d/i.test(p.ref) && p.pads.length === 2 && p.pads[0].net && p.pads[1].net && p.pads[0].net !== p.pads[1].net).map((p) => ({ a: p.pads[0].net, b: p.pads[1].net, at: p.at }));
  const capNear = (k: string) => (isSE(k) ? SE_RETURN : 2.5);
  // Copper planes (or pours at this point) directly above and below a layer, nearest first; the reference
  // plane rule's choice when neither side has any.
  const fc = facesOf(b);
  const adjRefs = (layer: string, at: Pt): { layer: string; net: string }[] => {
    const li = b.copper.indexOf(layer), me = fc[layer];
    const gap = (l: string) => (me && fc[l] ? Math.min(Math.abs(fc[l].top - me.bottom), Math.abs(me.top - fc[l].bottom)) : Infinity);
    const out = [b.copper[li - 1], b.copper[li + 1]].filter((l): l is string => !!l).map((l) => ({ layer: l, net: localNet(b, l, at) ?? planeNet[l] })).filter((x): x is { layer: string; net: string } => !!x.net).sort((x, y) => gap(x.layer) - gap(y.layer));
    if (out.length) return out;
    const r = refPlane(b, planeNet, layer);
    return r ? [{ layer: r, net: localNet(b, r, at) ?? planeNet[r] }] : [];
  };
  for (const f of fastNets(intent)) {
    const fast = f.role.rate >= 1e9 && !guessed(f);
    const it = f.nets.length === 2 ? 'The pair' : 'The trace';
    let worst: { d: number; at: Pt; from: string; to: string; net: string; diffNet: boolean } | null = null;
    for (const v of b.vias.filter((x) => f.nets.includes(x.net))) {
      const ls = viaLayers(b, v);
      if (ls.length < 2) continue;
      // The planes right next to each end layer at the via (a stripline has two). One plane layer next to
      // both ends (F.Cu to In2 around In1) carries the return current through its antipad: nothing to do.
      const A = adjRefs(ls[0], v.at), B = adjRefs(ls[ls.length - 1], v.at);
      if (!A.length || !B.length || A.some((x) => B.some((y) => y.layer === x.layer))) continue;
      // The pour actually around the via on each reference layer, not just the layer's main net: boards
      // often pour a local GND island under fast lanes on a layer that is mostly a power plane. A net on
      // both sides (ground on one plane of each) is the one the return current can stay on.
      const shared = A.map((x) => x.net).filter((n) => B.some((y) => y.net === n)).sort((x, y) => Number(GND.test(base(y))) - Number(GND.test(base(x))))[0];
      const ra = (shared ? A.find((x) => x.net === shared) : A[0])!.layer, rb = (shared ? B.find((y) => y.net === shared) : B[0])!.layer;
      const na = shared ?? A[0].net, nb = shared ?? B[0].net;
      if (na !== nb) {
        // Between two nets the return current crosses through a capacitor: a stitching or bypass capacitor
        // across the two planes, right at the via, is the path layout guides ask for.
        const cap = caps2.filter((c) => (c.a === na && c.b === nb) || (c.a === nb && c.b === na)).reduce((m, c) => Math.min(m, dist(c.at, v.at)), Infinity);
        if (cap <= capNear(f.role.kind)) continue;
        if (!worst || !worst.diffNet || cap > worst.d) worst = { d: cap, at: v.at, from: ra, to: rb, net: `${na} → ${nb}`, diffNet: true };
        continue;
      }
      // Ground vias, and through-hole pins on the plane's net, both carry it between the planes.
      const near = Math.min(b.vias.filter((g) => g.net === na).reduce((m, g) => Math.min(m, dist(g.at, v.at)), Infinity), thPads.filter((q) => q.net === na).reduce((m, q) => Math.min(m, dist(q.at, v.at)), Infinity));
      if (!worst || (!worst.diffNet && near > worst.d)) worst = { d: near, at: v.at, from: ra, to: rb, net: na, diffNet: false };
    }
    if (!worst) continue;
    if (worst.diffNet) {
      const [n1, n2] = worst.net.split(' → ');
      out.push({ rule: 'return', severity: fast ? 'warn' : 'info', title: `${f.name}: changes from a ${n1} plane to a ${n2} plane`, detail: `Where it changes layer, the return current has to cross from ${worst.from} (${n1}) to ${worst.to} (${n2}). No via can carry it between two different nets, and ${isFinite(worst.d) ? `the nearest capacitor between them is ${worst.d.toFixed(1)} mm away` : 'no capacitor joins them'}: put one within ${capNear(f.role.kind).toFixed(1)} mm of the via, or keep it on layers referenced to the same net.${fast ? '' : ` At ${f.role.label}${/speed$/.test(f.role.label) ? "" : " speeds"} this rarely matters.`}`, nets: f.nets, at: worst.at });
      continue;
    }
    // How far the return via may be grows with the wavelength: a tenth of it at the third harmonic.
    // The edges carry harmonics to about three times the Nyquist frequency; never asked closer than TI's 50 mil.
    const nyqR = f.role.kind === 'rf' ? f.role.rate : f.role.rate / 2 * 3;
    // Past 2.5 mm a ground via carries little of the return current at any speed (as in the via model).
    const se = isSE(f.role.kind);
    const near = se ? SE_RETURN : Math.min(2.5, Math.max(1.27, 300 / (nyqR / 1e9 * 1.85) / 10));
    // A generic pair's speed is a guess: a check at most.
    const sev: Severity = worst.d <= near ? 'pass' : !fast ? 'info' : se ? (worst.d <= 2 * near ? 'warn' : 'fail') : worst.d <= 2.5 * near || f.role.kind === 'pair' ? 'warn' : 'fail';
    out.push({ rule: 'return', severity: sev, title: `${f.name}: nearest ${worst.net} return via ${isFinite(worst.d) ? worst.d.toFixed(1) + ' mm' : 'missing'}`, detail: `${it} moves from a layer referenced to ${worst.from} to one referenced to ${worst.to}, both ${worst.net}. Its return current jumps planes at the nearest ${worst.net} via${isFinite(worst.d) ? `, ${worst.d.toFixed(1)} mm away` : ', and there is none'}. ${sev === 'pass' ? `Close enough at ${f.role.label}${/speed$/.test(f.role.label) ? "" : " speeds"} (within ${near.toFixed(1)} mm).` : `Place a ${worst.net} via within about ${near <= 1.5 ? 1 : near.toFixed(1)} mm of each signal via.`}${se ? " The limit is TI's DDR4 guide (±250 mil); AMD asks for 50 mil." : ''}${fast || sev === 'pass' ? '' : ` At ${f.role.label}${/speed$/.test(f.role.label) ? "" : " speeds"} it is a minor effect.`}`, nets: f.nets, at: worst.at });
  }
  // The same plane change on many pairs is one design decision: one finding, listing them.
  const byChange = new Map<string, Finding[]>();
  for (const x of out) if (x.severity !== 'pass' && x.title.includes(' plane to a ')) { const k = `${x.severity}|${x.title.split(': ')[1]}`; byChange.set(k, [...(byChange.get(k) ?? []), x]); }
  for (const [k, g] of byChange) {
    if (g.length < 3) continue;
    const names = g.map((x) => x.title.split(': ')[0]);
    for (const x of g) out.splice(out.indexOf(x), 1);
    out.push({ ...g[0], title: `${g.length} ${g[0].nets.length === 2 ? 'pairs' : 'nets'} ${k.split('|')[1]}`, detail: `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}: ${g[0].detail}`, nets: g.flatMap((x) => x.nets) });
  }
  return out;
}

// ---------- rule 4: traces over a gap in their reference plane ----------

const isConnector = (p: Part) => /^(J|P|CN|CON|USB|X)\d/i.test(p.ref) || /connector|receptacle|RJ45|USB|HDMI|SMA|U\.FL/i.test(p.lib);
const isIsolation = (p: Part) => /RJ45|MAGJACK|ISO|LAN.?TRANS|H1102|HX11|TRANSFORMER/i.test(`${p.lib} ${p.value}`);

export function planeGaps(b: Board, intent: Intent): Finding[] {
  const { planeNet } = boardLayers(b);
  const out: Finding[] = [];
  const inside = (q: Pt, polys: Pt[][]) => polys.some((p) => inPolyFast(q, p));
  const memo = <T,>(f: (l: string) => T) => { const m = new Map<string, T>(); return (l: string) => { if (!m.has(l)) m.set(l, f(l)); return m.get(l)!; }; };
  const polysOn = memo((l) => b.zones.filter((z) => z.layer === l).flatMap((z) => z.polys));
  const netsOn = memo((l) => new Set(b.zones.filter((z) => z.layer === l).map((z) => z.net)));
  const allPads = b.parts.flatMap((p) => p.pads);
  const connPads = b.parts.filter(isConnector).flatMap((p) => p.pads.map((q) => ({ at: q.at, r: Math.max(q.w, q.h) / 2 })));
  const holesOn = memo((l) => allPads.filter((p) => p.layers.includes('*.Cu') || p.layers.includes(l)));
  // Indexes built once for every net: pads and vias by net, connector pins in 2 mm cells.
  const padsBy = new Map<string, typeof allPads>(), viasBy = new Map<string, Via[]>();
  for (const p of allPads) (padsBy.get(p.net) ?? padsBy.set(p.net, []).get(p.net)!).push(p);
  for (const v of b.vias) (viasBy.get(v.net) ?? viasBy.set(v.net, []).get(v.net)!).push(v);
  const connKeep = b.parts.filter(isConnector).flatMap((p) => p.pads).map((p) => ({ at: p.at, r: Math.max(0.8, Math.max(p.w, p.h) / 2 + 0.3) }));
  const KC = 2, keepCells = new Map<string, { at: Pt; r: number }[]>();
  for (const k of connKeep) for (let ix = Math.floor((k.at.x - k.r) / KC); ix <= Math.floor((k.at.x + k.r) / KC); ix++) for (let iy = Math.floor((k.at.y - k.r) / KC); iy <= Math.floor((k.at.y + k.r) / KC); iy++) (keepCells.get(`${ix}|${iy}`) ?? keepCells.set(`${ix}|${iy}`, []).get(`${ix}|${iy}`)!).push(k);
  const inConnKeep = (q: Pt) => (keepCells.get(`${Math.floor(q.x / KC)}|${Math.floor(q.y / KC)}`) ?? []).some((p) => dist(p.at, q) < p.r);
  const fields = bgaFields(b);
  for (const f of fastNets(intent)) {
    // Routed inside a plane layer: the trace cuts a slot in a plane other signals return on.
    const onPlane = new Map<string, number>();
    for (const t of b.tracks) if (f.nets.includes(t.net) && planeNet[t.layer]) onPlane.set(t.layer, (onPlane.get(t.layer) ?? 0) + dist(t.a, t.b));
    const cut = [...onPlane.entries()].filter(([, l]) => l >= 1);
    // On a 2-layer board both layers carry routing inside the ground pour: that is coplanar ground, not a cut plane.
    // Ethernet near its RJ45 or magnetics runs through the isolation area, where the planes are cut on purpose.
    const cutAt = cut.length ? b.tracks.find((t) => f.nets.includes(t.net) && t.layer === cut[0][0])?.a : undefined;
    const cutIso = f.role.kind === 'ethernet' && !!cutAt && b.parts.some((p) => isIsolation(p) && dist(p.at, cutAt) < 15);
    if (cut.length && b.copper.length > 2) out.push({ rule: 'gaps', severity: cutIso ? 'info' : 'warn', title: `${f.name}: routed inside ${cut.map(([l]) => `the ${planeNet[l]} plane on ${l}`).join(' and ')}`, detail: `${cut.map(([l, len]) => `${len.toFixed(1)} mm on ${l}`).join(', ')}. Each trace there cuts a slot in a plane that other signals use as their return path, and the signals above or below it lose their reference. Keep fast signals on signal layers and the planes solid.`, nets: f.nets, layer: cut[0][0] });
    // Sample every 0.25 mm, skipping 0.8 mm around the net's own vias and pads (their antipads are meant to be there).
    // Planes are often voided on purpose under connector pins, so their pads count as keep-out too.
    // A pad keeps out its whole area (edge-connector fingers are 4 mm long), a via 0.8 mm around it.
    const myVias = f.nets.flatMap((n) => viasBy.get(n) ?? []), myPads = f.nets.flatMap((n) => padsBy.get(n) ?? []);
    const keepOut = [...myVias.map((v) => ({ at: v.at, r: 0.8 })), ...myPads.map((p) => ({ at: p.at, r: Math.max(0.8, Math.max(p.w, p.h) / 2 + 0.3) }))];
    // Under a BGA the planes are perforated by the ball vias' antipads: escaping through that field is how
    // every BGA is routed, so it is left to the via and return-via rules (fields, above).
    let over = 0, at: Pt | undefined, layerAt = '', planeAt = '';
    // Over a gap in one of two planes (a stripline between them): the other still carries part of the return.
    let half = 0, halfAt: Pt | undefined, halfLayer = '', halfPlane = '', halfOther = '';
    // The longest void crossed, measured across the trace (mm): a split, not a hole.
    const split: ({ ext: number; at: Pt; layer: string; plane: string } | undefined)[] = [];
    // A crossing right at the pair's own pads or vias, or at a connector's pins, is its breakout: planes are
    // often cut back along a connector's pin row, and the stretch is a millimetre or two.
    // Within 1.5 mm of the edge of one of those pads (edge-connector fingers are 4 mm long) or of a via.
    const ownPts = [...myVias.map((v) => ({ at: v.at, r: v.size / 2 })), ...myPads.map((q) => ({ at: q.at, r: Math.max(q.w, q.h) / 2 })), ...connPads];
    const atBreakout = (q: Pt) => ownPts.some((o) => Math.abs(o.at.x - q.x) < o.r + 1.5 && Math.abs(o.at.y - q.y) < o.r + 1.5 && dist(o.at, q) < o.r + 1.5);
    // The copper a pair returns on, per layer: a pour right above or below its route when there is one
    // (a ground pour on a mixed layer), else the nearest plane. Judged over the whole route on that layer.
    const mine = b.tracks.filter((x) => f.nets.includes(x.net));
    const refOn = new Map<string, string | undefined>();
    const refFor = (layer: string) => {
      if (refOn.has(layer)) return refOn.get(layer);
      const pts = mine.filter((t) => t.layer === layer).flatMap((t) => [0.1, 0.5, 0.9].map((k) => ({ x: t.a.x + (t.b.x - t.a.x) * k, y: t.a.y + (t.b.y - t.a.y) * k })));
      const fc = facesOf(b), me = fc[layer];
      const gapTo = (l: string) => (me && fc[l] ? Math.min(Math.abs(fc[l].top - me.bottom), Math.abs(me.top - fc[l].bottom)) : Infinity);
      let ref = refPlane(b, planeNet, layer);
      const li = b.copper.indexOf(layer);
      for (const l of [b.copper[li - 1], b.copper[li + 1]]) {
        if (!l || l === ref) continue;
        const cov = pts.filter((q) => inside(q, polysOn(l))).length / Math.max(pts.length, 1);
        if (cov >= 0.5 && (!ref || gapTo(l) < gapTo(ref) - 1e-6)) ref = l;
      }
      refOn.set(layer, ref);
      return ref;
    };
    // Is layer l (next to the route's layer) a reference for it too: copper under most of the route there?
    const otherRef = (l: string, layer: string) => {
      const pts = mine.filter((t) => t.layer === layer).flatMap((t) => [0.1, 0.5, 0.9].map((k) => ({ x: t.a.x + (t.b.x - t.a.x) * k, y: t.a.y + (t.b.y - t.a.y) * k })));
      return pts.filter((q) => inside(q, polysOn(l))).length >= 0.5 * pts.length;
    };
    for (const t of mine) {
      const ref = refFor(t.layer);
      if (!ref) continue;
      // Any pour on the plane layer is a reference (a split power plane has several nets); a gap is bare laminate.
      // So is a pour on the layer right above or below: copper next to the trace carries its return current,
      // fully where the nearest plane is several layers away, partly where the plane itself is next to it.
      const li = b.copper.indexOf(t.layer), adj = [b.copper[li - 1], b.copper[li + 1]].filter((l) => l && l !== ref);
      const refNext = Math.abs(b.copper.indexOf(ref) - li) === 1;
      const refPolys = polysOn(ref);
      const adjPolys = adj.flatMap(polysOn);
      // A stripline between two references: a gap in the other one, under copper on this side, is half a gap too.
      const other = refNext ? adj.find((l) => otherRef(l, t.layer)) : undefined;
      const otherPolys = other ? polysOn(other) : [];
      const planeNets = netsOn(ref);
      // Through-hole pins are cleared in the plane like vias.
      const holes = holesOn(ref);
      // Only runs of 1 mm or more outside the plane count: antipads around other vias are smaller holes.
      const L = dist(t.a, t.b), n = Math.max(1, Math.floor(L / 0.2)), step = L / n;
      const ux = (t.b.x - t.a.x) / (L || 1), uy = (t.b.y - t.a.y) / (L || 1);
      // A short void with copper on both sides of the trace is a hole around another via (an antipad), not a
      // split: passing over one is minor. A split runs across the trace, so beside the trace it is void too.
      // An antipad surrounds a via: the void must have one right there. A narrow split crossed at an angle
      // also has copper on both sides of the trace, but no via in it.
      const localHole = (from: Pt, len: number) => {
        if (len >= 3) return false; // two vias side by side merge their antipads into one hole up to ~2.5 mm
        const m = { x: from.x + ux * len / 2, y: from.y + uy * len / 2 };
        // A via on the plane's own net is tied into it and has no antipad.
        const near = (p: { at: Pt; net: string }, r: number) => !f.nets.includes(p.net) && !planeNets.has(p.net) && dist(p.at, m) <= Math.max(r, len / 2 + 0.6);
        if (!b.vias.some((v) => near(v, 1.2)) && !holes.some((p) => near(p, 1.2 + Math.max(p.w, p.h) / 2))) return false;
        const side = (k: number) => [1.2, 2.0, 2.8].some((o) => inside({ x: m.x - k * uy * o, y: m.y + k * ux * o }, refPolys));
        return side(1) && side(-1);
      };
      // A split between two pours is often only half a millimetre wide, but it runs on across the trace:
      // the return current has to detour around its end. How far does the void reach across the trace?
      let gapLayer = ref;
      const voidAt = (q: Pt, kind: 1 | 2) => kind === 1 ? !inside(q, polysOn(gapLayer)) : !inside(q, refPolys) && !inside(q, adjPolys);
      const reach = (m: Pt, kind: 1 | 2) => {
        let most = 0;
        for (let deg = 0; deg < 180; deg += 15) {
          const dx = Math.cos((deg * Math.PI) / 180), dy = Math.sin((deg * Math.PI) / 180);
          if (Math.abs(dx * ux + dy * uy) > 0.866) continue; // along the trace: that is the run itself
          let ext = 0;
          for (const sgn of [1, -1]) for (let r = 0.2; r <= 15; r += 0.2) { if (!voidAt({ x: m.x + sgn * dx * r, y: m.y + sgn * dy * r }, kind)) break; ext += 0.2; }
          most = Math.max(most, ext);
        }
        return most;
      };
      // Each sample: 0 over the plane (or kept out), 1 over a gap with a pour on the other side, 2 bare.
      const runs = [0, 0, 0], starts: (Pt | undefined)[] = [];
      const close = (kind: 1 | 2) => {
        const run = runs[kind], from = starts[kind];
        if (run > 0 && from) {
          const m = { x: from.x + ux * run / 2, y: from.y + uy * run / 2 }, ext = reach(m, kind);
          // A split away from the breakout outranks any at it, whatever their length.
          const better = (o?: { ext: number; at: Pt }) => !o || (atBreakout(o.at) && !atBreakout(m)) || (atBreakout(o.at) === atBreakout(m) && ext > o.ext);
          if (ext >= 4 && better(split[kind])) split[kind] = { ext, at: m, layer: t.layer, plane: kind === 1 ? gapLayer : ref };
        }
        if (run >= 1 && from && !localHole(from, run)) {
          if (kind === 2) { over += run; if (!at) { at = from; layerAt = t.layer; planeAt = ref; } }
          else { half += run; if (!halfAt) { halfAt = from; halfLayer = t.layer; halfPlane = gapLayer; halfOther = gapLayer === ref ? adj.find((l) => b.zones.some((z) => z.layer === l && z.polys.some((p) => inPolyFast(from, p)))) ?? adj[0] : ref; } }
        }
        runs[kind] = 0;
      };
      for (let k = 0; k <= n; k++) {
        const q = { x: t.a.x + ((t.b.x - t.a.x) * k) / n, y: t.a.y + ((t.b.y - t.a.y) * k) / n };
        const kept = keepOut.some((p) => dist(p.at, q) < p.r) || inConnKeep(q) || fields.some((r) => q.x > r.x0 && q.x < r.x1 && q.y > r.y0 && q.y < r.y1);
        const inRef = inside(q, refPolys);
        const kind = kept ? 0 : inRef ? (other && !inside(q, otherPolys) ? 1 : 0) : inside(q, adjPolys) ? (refNext ? 1 : 0) : 2;
        if (kind === 1 && runs[1] === 0) gapLayer = inRef ? other! : ref;
        // A bare stretch also lies over the gap in the plane, so it extends a half run too.
        if (kind !== 2) close(2);
        if (kind === 0) close(1);
        if (kind >= 1) { if (runs[1] === 0) starts[1] = q; runs[1] += step; }
        if (kind === 2) { if (runs[2] === 0) starts[2] = q; runs[2] += step; }
      }
      close(2); close(1);
    }
    // Ethernet: the plane is cleared around the RJ45 and magnetics on purpose, for isolation.
    const iso = f.role.kind === 'ethernet' && at && b.parts.some((p) => isIsolation(p) && dist(p.at, at!) < 15);
    if (over >= 1 && iso) { out.push({ rule: 'gaps', severity: 'info', title: `${f.name}: ${over.toFixed(1)} mm over a cleared area near the RJ45`, detail: 'The plane is usually cleared around the RJ45 and the magnetics on purpose, to isolate the cable side. Check that the gap is only that isolation area.', nets: f.nets, layer: layerAt, at }); continue; }
    // An antenna on the net (a chip, PCB or wire antenna at its end): the ground is kept away from the
    // radiating part on purpose, and the trace that is itself the element (ULX3S's 433 MHz) has none under it.
    const isAnt = (p: Part) => /^(AE|ANT)\d/i.test(p.ref) || /ANTENNA|(^|[^A-Z])ANT([^A-Z]|$)/i.test(`${p.lib} ${p.value}`);
    // Or one or two matching parts (an L, C or 0 Ω in series) away from it, with the gap within 8 mm of the antenna.
    const nearAnt = () => {
      if (!at) return false;
      const reach = new Set(f.nets);
      for (let k = 0; k < 2; k++) for (const p of b.parts) {
        if (!/^(L|C|R|FB|Z)\d/i.test(p.ref) || !p.pads.some((q) => reach.has(q.net))) continue;
        const ns = p.pads.map((q) => q.net).filter(Boolean);
        if (ns.length === 2 && !ns.some((n) => GND.test(base(n)))) for (const n of ns) reach.add(n);
      }
      return b.parts.some((p) => isAnt(p) && p.pads.some((q) => reach.has(q.net) && dist(q.at, at!) < 8));
    };
    // Tracks that end nowhere, on a net with one pad, are the antenna itself, drawn in copper.
    const drawn = f.nets.length === 1 && b.parts.reduce((k, p) => k + p.pads.filter((q) => q.net === f.nets[0]).length, 0) === 1;
    const antenna = f.role.kind === 'rf' && (drawn || b.parts.some((p) => isAnt(p) && p.pads.some((q) => f.nets.includes(q.net))) || (over >= 1 && nearAnt()));
    if (over >= 1 && antenna) { out.push({ rule: 'gaps', severity: 'info', title: `${f.name}: ${over.toFixed(1)} mm over cleared copper at its antenna`, detail: 'The ground is kept away from an antenna and its radiating trace on purpose. Check that only the antenna end runs without a plane under it: the feedline from the radio to the antenna should stay over solid ground, at its impedance.', nets: f.nets, layer: layerAt, at }); continue; }
    const sp = split[2];
    const spIso = !!sp && f.role.kind === 'ethernet' && b.parts.some((p) => isIsolation(p) && dist(p.at, sp.at) < 15);
    if (over < 1 && sp) {
      const long = sp.ext >= 15 ? 'over 15' : sp.ext.toFixed(0);
      const brk = atBreakout(sp.at);
      // A fix at multi-gigabit rates (USB 3, PCIe, SATA, HDMI, DisplayPort); slower links such as MIPI, USB 2.0
      // and Ethernet usually still work across one (a 1 Gb/s DSI clock lane over a split does), with less margin.
      out.push({ rule: 'gaps', severity: spIso || brk || fullSpeed(f.role) || guessed(f) ? 'info' : f.role.rate >= 2.5e9 && sp.ext >= 10 ? 'fail' : 'warn', title: `${f.name}: crosses a split in its reference plane`, detail: `On ${sp.layer} it crosses a gap in the plane on ${sp.plane} that runs ${long} mm across the trace. However narrow the split, the return current cannot cross it: it detours around the end of the split, and the loop it makes raises impedance, crosstalk and radiation. Route around the split, or bridge it with a stitching capacitor right next to the crossing.${spIso ? ' Near the RJ45 and magnetics the planes are usually cleared on purpose, for isolation: check it is only that.' : brk ? ' It is right at the pair\'s breakout from its pads or vias, or along a connector\'s pin row, where planes are often cut back: check the gap is no longer than that.' : ''}${fullSpeed(f.role) ? ' At USB full speed (12 Mb/s) this is mostly an emissions concern, not a signal one.' : ''}`, nets: f.nets, layer: sp.layer, at: sp.at });
      continue;
    }
    if (over < 1 && (half >= 2 || (split[1] && !atBreakout(split[1].at)))) {
      const s1 = split[1];
      if (!halfAt && s1) { halfAt = s1.at; halfLayer = s1.layer; halfPlane = s1.plane; halfOther = b.copper.filter((l) => Math.abs(b.copper.indexOf(l) - b.copper.indexOf(s1.layer)) === 1 && l !== s1.plane)[0] ?? ''; }
      // A single-ended memory line whose nearer plane stays whole, with the gap in the farther one (a split
      // power plane under DDR, the other side ground): most of its return current never left the near plane.
      const farOnly = isSE(f.role.kind) && f.role.rate < 2.5e9 && halfPlane !== refFor(halfLayer);
      out.push({ rule: 'gaps', severity: farOnly ? 'info' : 'warn', title: half >= 2 ? `${f.name}: ${half.toFixed(1)} mm over a gap in one of its two planes` : `${f.name}: crosses a split in one of its two planes`, detail: `On ${halfLayer} it crosses a gap in the plane on ${halfPlane}. The pour on ${halfOther}, on its other side, still carries part of the return current, so the impedance bumps rather than breaks there.${farOnly ? ` ${halfOther} is the nearer plane and carries most of it, so at ${f.role.label}${/speed$/.test(f.role.label) ? "" : " speeds"} the bump is small.` : ' Route around the gap or fill the plane under it.'}`, nets: f.nets, layer: halfLayer, at: halfAt });
      continue;
    }
    if (over < 1) out.push({ rule: 'gaps', severity: 'pass', title: `${f.name}: solid reference plane all the way`, detail: 'No part of it runs over a gap or void in the plane it is referenced to.', nets: f.nets });
    // A generic pair's speed is a guess (an FPGA bank's P/N pins may run at 50 MHz): a check at most.
    else out.push({ rule: 'gaps', severity: fullSpeed(f.role) || guessed(f) ? 'info' : over > 2 && f.role.rate >= 1e9 && f.role.kind !== 'pair' ? 'fail' : 'warn', title: `${f.name}: ${over.toFixed(1)} mm over a gap in its reference plane`, detail: `On ${layerAt} it crosses a gap in the plane on ${planeAt}, where there is no copper under it for its return current. That raises impedance, crosstalk and radiation. Route around the gap or fill the plane under it.${fullSpeed(f.role) ? ' At USB full speed (12 Mb/s) this is mostly an emissions concern, not a signal one.' : ''}`, nets: f.nets, layer: layerAt, at });
  }
  return out;
}

// ---------- rule 5: pair gap changes and uncoupled length ----------

export function pairCoupling(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  for (const pair of intent.pairs) {
    const { sections, total, coupled } = pairSections(b, pair);
    if (!sections.length) {
      // Never side by side at all: the halves are routed apart (or one is missing).
      if (total >= 10) out.push({ rule: 'coupling', severity: fullSpeed(pair.role) || guessed(pair) ? 'info' : pair.role.rate >= 2.5e9 ? 'fail' : 'warn', title: `${pair.name}: the two halves take separate routes`, detail: `None of its ${total.toFixed(1)} mm runs side by side with its partner. Apart, they are two single-ended lines with no differential impedance, they pick up noise differently, and their lengths and delays drift. Route them together with KiCad's differential pair router (6).`, nets: [pair.p, pair.n] });
      continue;
    }
    const main = sections[0];
    const short = shortFor(pair.role.rate);
    // A stretch at another width as well is a neckdown (to pass between pins): the impedance rule solves it.
    const off = sections.filter((s) => s.layer === main.layer && Math.abs(s.w - main.w) < 0.005 && Math.abs(s.gap - main.gap) / main.gap > 0.3 && s.length >= short / 2);
    const loose = total - coupled;
    const fast = pair.role.rate >= 1e9 && !guessed(pair);
    const layersP = new Set(b.tracks.filter((t) => t.net === pair.p).map((t) => t.layer)), layersN = new Set(b.tracks.filter((t) => t.net === pair.n).map((t) => t.layer));
    const apart = [...layersP].filter((l) => !layersN.has(l)).concat([...layersN].filter((l) => !layersP.has(l)));
    // A fix at multi-gigabit rates; a 1 Gb/s MIPI lane routed loosely over 20 mm still works (HomeDeck's
    // camera and display do), with less margin.
    if (total >= Math.max(10, short) && coupled / total < 0.5) {
      out.push({ rule: 'coupling', severity: fullSpeed(pair.role) || guessed(pair) ? 'info' : pair.role.rate >= 2.5e9 ? 'fail' : 'warn', title: `${pair.name}: the two halves take separate routes`, detail: `Only ${coupled.toFixed(1)} of ${total.toFixed(1)} mm run side by side${apart.length ? `, and they are on different layers (${apart.join(', ')} carries one half only)` : ''}. Apart, they are two single-ended lines with no differential impedance, they pick up noise differently, and their lengths and delays drift. Route them together with KiCad's differential pair router (6), keeping the gap constant and both halves on the same layers.`, nets: [pair.p, pair.n] });
      continue;
    }
    if (total < 5 && !off.length) { out.push({ rule: 'coupling', severity: 'pass', title: `${pair.name}: short connection, ${total.toFixed(1)} mm`, detail: 'Too short for its coupling to matter.', nets: [pair.p, pair.n] }); continue; }
    if (!off.length && loose < short) { out.push({ rule: 'coupling', severity: 'pass', title: `${pair.name}: gap held at ${main.gap} mm`, detail: `${coupled.toFixed(1)} of ${total.toFixed(1)} mm run as a coupled pair${loose >= 1 ? `; the ${loose.toFixed(1)} mm apart (breakouts) is short against the ${short.toFixed(0)} mm that matters at ${pair.role.label}${/speed$/.test(pair.role.label) ? "" : " speeds"}` : ''}.`, nets: [pair.p, pair.n] }); continue; }
    const parts = [
      ...(off.length ? [`Its gap changes to ${off.map((s) => `${s.gap} mm for ${s.length.toFixed(1)} mm`).join(', ')} against the usual ${main.gap} mm, which changes its impedance there.`] : []),
      ...(loose >= short ? [`${loose.toFixed(1)} mm of each trace runs apart from its partner (breakouts and detours), against about ${short.toFixed(0)} mm that starts to matter at ${pair.role.label}${/speed$/.test(pair.role.label) ? "" : " speeds"}.`] : []),
    ];
    out.push({ rule: 'coupling', severity: fast ? 'warn' : 'info', title: `${pair.name}: ${off.length ? 'gap changes along the route' : `${loose.toFixed(1)} mm uncoupled`}`, detail: `${parts.join(' ')} ${fast ? 'Keep the gap constant and the uncoupled stretches short.' : `At ${pair.role.label}${/speed$/.test(pair.role.label) ? "" : " speeds"} a few millimetres like this are harmless.`}`, nets: [pair.p, pair.n], layer: main.layer });
  }
  return out;
}

// ---------- rule 6: decoupling capacitors close to IC power pins ----------

const POWER = /^(\+?\d+V\d*|\+?\d+V\d+|V(CC|DD|DDA|DDIO|DDQ|IO|CORE|BAT|IN|SYS|3V3|5V|1V8|1V2)[A-Z0-9_]*|\+[0-9A-Z_.]+|[0-9]+V[0-9]*_?[A-Z]*)$/i;
export const GND = /^(GND|AGND|DGND|PGND|SGND|CGND|GNDA|GNDD|GNDREF|GNDPWR|GND_?ISO|VSS|VSSA|VSSQ|GROUND|EARTH|0V|\w*[A-Z]_0V)$/i;

// Rails named with a prefix or suffix around the voltage: PS_3V3, PL_1V8, 3V3_AUX, VDD_1P8, P1V2.
// The voltage leads the name, after at most a short prefix: not a signal named for its level (I2C_SDA_3V3).
// A control or status line named for its rail (5V_ENABLE, 3V3_PG, VDD_SENSE) is a signal, not the rail.
const RAIL_SIGNAL = /(^|_|\d)(EN|ENA|ENABLE|PG|PGOOD|POK|PWRGD|GOOD|OK|FAULT|FLT|ALERT|SENSE|SNS|FB|MON|DET|CTRL)\d?$|^(LED|IND|SIG|MON|DET|EN|PG[PN]?|SENSE|RGB|PIX|NEO)_|_EN_\d+V|^(V?BATT?|VBUS|VIN|VSYS)\d?_?(ADC|DIV|MEAS|AIN|SENS)\d?$|^ADC_\d+V\d*_DIV$|^V?BATT?_?(N|NEG|MINUS)$|(^|_)(BUTTON|BTN)\d*$|(^|_)(SDA|SCL|SDI|SDO|SCK|SCLK|MOSI|MISO)_\d+V/i;
export const isPower = (n: string) => !RAIL_SIGNAL.test(n) && (POWER.test(n) || /^([A-Z]{1,4}_?|[A-Z]+\d[A-Z0-9]*_)?\d{1,2}V\d{0,2}(_[A-Z0-9]+)*$/i.test(n) || /^([A-Z]{1,4}_?)?\d{1,2}P\d{1,2}V?(_[A-Z0-9]+)*$/i.test(n));

const boardNorm = new WeakMap<Board, number>();
export function decoupling(b: Board, intent?: Intent): Finding[] {
  const out: Finding[] = [];
  // A capacitor joins two nets, one of them ground. Pads without a net (paste or mask openings some
  // footprints carry) don't count, and a 4-terminal part on the same two nets is still a capacitor.
  // A chip's own ground pin on a net of its own (an iCE40's GNDPLL, an ADC's AGND before the star point) is
  // ground for the capacitor across that chip's supply pin too.
  // Older files carry no pin names: a net named for a PLL's ground (GNDPLL0, PLL_GND) is that ground too.
  const ownGnd = new Set([...b.parts.flatMap((p) => p.pads.filter((q) => q.net && /^(A|D|P|S)?(GND|VSS)\w*$/i.test((q.fn ?? '').trim()) && (!q.type || /power|passive/.test(q.type))).map((q) => q.net)),
    ...b.nets.filter((n) => /^(GND|VSS)_?PLL\d*$|^PLL_?(GND|VSS)\d*$/i.test(base(n)))]);
  // Capacitors by reference, and by a descriptive one with a capacitance for a value (C_byp3, 100nF).
  // So is the zero of an isolated or floating side (a gate driver's COM_LS, a CAN transceiver's CAN_GND).
  const zero = returns(b);
  const caps = b.parts.filter((p) => isCap(p) && new Set(p.pads.filter((q) => q.net).map((q) => q.net)).size === 2 && p.pads.some((q) => GND.test(base(q.net)) || ownGnd.has(q.net) || zero.has(q.net)))
    .map((p) => ({ ...p, pads: p.pads.filter((q) => q.net) }));
  // Regulators, modules (decoupled inside) and ESD arrays are left out.
  // Regulators and power-path parts (eFuses, hot-swap, PoE controllers, DC/DC bricks) are fed and
  // filtered by their own power design, not decoupled like a logic IC: left out, by name or by a pin on a
  // switching node.
  // Load switches (SLG59, TPS22, AP22, NCP45, FPF, SiP32, TCK1, RT974x, AOZ13) switch a rail on, too.
  const POWER_PART = /MAX4020\d|LM6620|LTC441\d|IDEAL.?DIODE|SLG59|SY628\d|TPSM\d|LMZ\d|MPM\d|RPM\d|LTM\d|TPS22|AP22\d|NCP45|FPF\d|SIP32|TCK1\d|RT974|AOZ13|MIC20\d\d|REG|LDO|BUCK|BOOST|DC-?DC|AMS1117|LM317|TPS6|TPS7|TLV7|LP59|LP38|LT1\d{3}|LT3\d{3}|MIC5|ADP1|ADP7|NCP1|XC62|RT9|AP21|LD11|SPX|TPS2[0-9]{3}|TPS25|LTC4|LT8|LM5|MP[0-9]{4}|SIC4|ISL8|RT[0-9]{4}|^ULS|^ULE|^UWE|^R-78|TRACO|EFUSE|HOT.?SWAP|POE|WROOM|WROVER|MODULE|-MINI|ESD|TVS|TPD\d|SRV0|USBLC|PESD|RCLAMP|SP05|PRTR|NUP\d|ESDA|IP42|BM13\d\d|ULN2[08]\d\d|TBD62[03]\d\d|(^|[^A-Z0-9])(4N[23]\d|MOC30\d\d|CNY17|SFH61\d|PC8[1-4]\d|LTV-?8\d\d|EL8\d\d|TLP(18[1-9]|28\d|29\d|521|621|785)|ILQ\d|ILD\d)/i;
  // Also one named for the rail it makes: SW3V3, 1V0SW, LX_1V8.
  const SWITCH_NODE = /(^|_)(SW|LX|PHASE|BOOT|BST)\d?(_|$)|^(SW|LX)_?\d+V\d*$|\d+V\d*_?(SW|LX)$/i;
  // A signal named for its polarity (an amplifier's +OUT_L, an op-amp's -IN) is not a rail, whatever its '+'.
  const PIN_NET = /(^|_)(SW|LX|PHASE|BOOT|BST|FB|EN|PG|PGOOD|SENSE|SNS|COMP|SS|ILIM|ISET|IREF|RSET|RT|CS|TRK|MODE|ADJ)\d?(_|$)|^[+-]_?(OUT|IN|SPK|SPEAKER|HP|LINE|MIC|AUDIO|SIG)/i;
  // A switching node drives an inductor; a net only named _SW (a load switch's output, P1_SW) does not.
  const onInductor = new Set(b.parts.filter((p) => /^L\d+/.test(p.ref)).flatMap((p) => p.pads.map((q) => q.net)));
  // A switching regulator drives an inductor from a pin that is not a rail: its switch node, often an
  // unnamed net (Net-(U11-SW)).
  // An unnamed net on an inductor with a capacitor to ground on it is a supply fed through a ferrite bead
  // (a PHY's analog supply, say), not a switch node, which carries no capacitor to ground.
  const capped = new Set(b.parts.filter((p) => isCap(p) && p.pads.some((q) => GND.test(base(q.net)))).flatMap((p) => p.pads.map((q) => q.net)));
  const switcher = (p: Part) => p.pads.some((q) => q.net && onInductor.has(q.net) && (SWITCH_NODE.test(base(q.net)) || (!isPower(base(q.net)) && !GND.test(base(q.net)) && /^NET-\(/i.test(base(q.net)) && !capped.has(q.net))));
  // Connectors and module sockets with a U reference (a SoM connector) are not ICs to decouple.
  // Dev boards and modules soldered on (Pi Pico, Pro Micro, NodeMCU, XIAO, a W5500 or nRF24 breakout, an
  // Adafruit or SparkFun board, a LoRa, Bluetooth or u-blox GNSS module, a Tang Nano) carry their own decoupling.
  // An MQ gas sensor is a heater and a sensing resistor, with nothing to decouple. A chip's name on one row of
  // holes is a breakout board too (an ADS1115 on ten pins).
  // The footprint's name, and its library's only where that is one of KiCad's (Connector_*, RF_Module): a
  // project library named CM5CarrierV2 or core_parts says nothing about each part.
  const notIc = (p: Part) => /^\d{8,10}(\s|$)|(^|[^A-Z])STAMP([^A-Z]|$)|CONN|SOCKET|RJ-?45|MAGJACK|8P8C|HR911|HEADER|SODIMM|DIMM|SIMM|(^|[^A-Z])SIM-?(30|72)([^0-9]|$)|SOM|MODULE|HOLYIOT|(^|[^A-Z0-9])E(73|104|22|28|32)-\d+[GM]\d*|RECEPTACLE|BREAKOUT|RPI_PICO|(^|[^A-Z])PICO([^A-Z]|$)|PRO_?MICRO|ELITE-?C|NICE.?NANO|NODEMCU|DEVKIT|RP2040-ZERO|XIAO|XAIO|VOCORE|(^|[^A-Z])FK\d{3}M\d|TTGO|LILYGO|T-DISPLAY|WEMOS|D1.?MINI|ARDUINO|TEENSY|FEATHER|QT.?PY|KB2040|BLACK.?PILL|BLUE.?PILL|ADAFRUIT|SPARKFUN|POLOLU|WAVESHARE|SUPER_? ?-?MINI|TRINKET|NUCLEO|CY8CKIT|LAUNCHXL|DAISY|LP-MSPM|MEGA_?2560_?PRO|ESP32-[A-Z]\d-ZERO|(^|[^A-Z])RA-0\d|(^|[^A-Z])BE-\d{3}|LEVEL.?(SHIFT|CONV)|TM1637|NICERF|LORA1[12]\d\d|FSC-|FEASYCOM|MAX-M\d|NEO-M\d|SAM-M\d|ZOE-M\d|QUECTEL|(^|[^A-Z])L(C)?(7[06]|8[06]|29|96)[A-Z]{0,6}([^A-Z0-9]|$)|EBYTE|E22-|E220-|HOPERF|RFM9\d|TANG.?NANO|TANG.?PRIMER|(^|[^A-Z])MQ-?(\d+|X+)([^A-Z0-9]|$)|[-_]MINI([^A-Z]|$)|(^|[^A-Z])CORE([^A-Z]|$)|BOARD([^A-Z]|$)|[-_]BOB([^A-Z]|$)/i.test(`${p.value} ${p.lib.split(':').pop()} ${/^(Connector|Socket|Module|RF_Module|MCU_Module)/i.test(p.lib) ? p.lib.split(':')[0] : ''}`) || (strip(p) && !/SIP|SIL|MPX|URB\d/i.test(`${p.value} ${p.lib}`)) || converterBoard(p) || /^(BSC\d{3}[NP]|BSZ\d{3}|CSD[1-8]\d{4}|IRF|IRL[A-Z]*\d|SI\d{4}[A-Z]{0,2}D[SYNPV]|AO\d{4}|PSMN|NTMFS)/i.test(p.value);
  // A pin's name, without KiCad's pad suffix (A_2 on pad 2); none when it is only the pad's number.
  const pinName = (q: Pad) => { const t = (q.fn ?? '').trim().replace(new RegExp(`_${q.num}$`), ''); return t === q.num ? '' : t; };
  const OWN_SUPPLY = /^(A|D|P)?V_?\{?(CC|DD|S)|^V\+$|^\+V|^V$|^VS\+$/i;
  const LIKE_SUPPLY = /V|PWR|POWER|SUPPLY|BAT|LDO|REG|DCDC|^OUT|^\+?\d+(\.\d+)?V/i;
  const PLAIN_RAIL = /^\+?\d+(\.\d+)?V\d*$|^\+?\d+V\d+$|^\+?(A|D|P|IO|O)?V_?(CC|DD)|^\+?V(BUS|BAT|BATT|IN|SYS|IO)$|^\+/i;
  // A module soldered on by the pads along its edges (1.1 mm apart or more, on three sides, 14 mm across): it has
  // capacitors of its own inside, so a far one is a check. A PLCC has the same pitch and none.
  const soldered = (p: Part) => {
    const q = p.pads.filter((x) => x.net && !x.drill);
    if (q.length < 16 || /PLCC|QFP|LCC-?\d/i.test(p.lib)) return false;
    const xs = q.map((x) => x.at.x), ys = q.map((x) => x.at.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (Math.max(x1 - x0, y1 - y0) < 14) return false;
    const gaps = q.map((x) => Math.min(...q.filter((y) => y !== x).map((y) => dist(x.at, y.at)))).sort((x, y) => x - y);
    const sides = [q.filter((x) => x.at.x - x0 < 1), q.filter((x) => x1 - x.at.x < 1), q.filter((x) => x.at.y - y0 < 1), q.filter((x) => y1 - x.at.y < 1)].filter((s) => s.length >= 5).length;
    return gaps[Math.floor(gaps.length / 2)] >= 1.05 && sides >= 3 && q.length < 120;
  };
  // The fix is for ICs on fast nets or big ones (FPGAs, SoCs, memories); a level shifter or a slow
  // controller with a distant capacitor is a check.
  const fastNet = new Set(intent ? [...intent.pairs.filter((x) => x.role.rate >= 1e9).flatMap((x) => [x.p, x.n]), ...intent.singles.map((x) => x.net)] : []);
  // Counted without ground pads: a QFN's exposed pad is often split into a dozen paste and via pads.
  const big = (p: Part) => p.pads.filter((q) => !GND.test(base(q.net))).length >= 49 || p.pads.some((q) => fastNet.has(q.net));
  // A signal named for the voltage it was shifted to (RI_3V3 beside RI, its other side) is not a supply.
  const bases = new Set(b.nets.map(base));
  const shifted = (n: string) => { const m = base(n).match(/^(.+?)_\d+V\d*$/); return !!m && bases.has(m[1]); };
  const zonesOf = new Map<string, Board['zones']>();
  for (const z of b.zones) zonesOf.set(z.net, [...(zonesOf.get(z.net) ?? []), z]);
  // The board's own habit: the median, over its ICs fed by traces, of the distance from each to its nearest
  // capacitor on each rail. Under 2 mm, the designer places one at every chip.
  {
    const ds: number[] = [];
    for (const ic of b.parts.filter((p) => /^(U|IC)\d+/.test(p.ref) && p.pads.length >= 5 && !POWER_PART.test(p.value) && !notIc(p) && !switcher(p))) {
      for (const net of new Set(ic.pads.filter((q) => q.net && isPower(base(q.net)) && !GND.test(base(q.net))).map((q) => q.net))) {
        const cp = caps.flatMap((c) => c.pads.filter((q) => q.net === net).map((q) => q.at));
        if (!cp.length) continue;
        ds.push(Math.min(...ic.pads.filter((q) => q.net === net).flatMap((q) => cp.map((c) => dist(c, q.at)))));
      }
    }
    ds.sort((x, y) => x - y);
    if (ds.length >= 5) boardNorm.set(b, ds[Math.floor(ds.length / 2)]);
  }
  // A big chip with a switcher of its own (a LAN7800's 1.2 V) still needs its other rails decoupled.
  // An LDO's capacitors are checked by the regulator rule (design.ts), which would otherwise report the same one twice.
  for (const ic of b.parts.filter((p) => /^(U|IC)\d+/.test(p.ref) && p.pads.length >= 5 && !POWER_PART.test(p.value) && !notIc(p) && !LDO.test(p.value) && (!switcher(p) || p.pads.length >= 40))) {
    const byNet = new Map<string, Pt[]>();
    // KiCad 6 and later write each pin's electrical type: a rail-named net on a logic input or output (an
    // LED_1V2 indicator line into a gate, an OE pin tied high) is not this chip's supply.
    // A pin named as a supply (VCC, VDD, VIO, AVDD, VCCB_0) is one whatever its type, as custom symbols
    // often mark supplies as passive or bidirectional.
    const SUPPLY_PIN = /^(A|D|P|IO)?V(CC|DD|IO|BAT|IN|REF|DDIO|DDA|DDQ|CCIO|CCA|CORE)|^(VCC|VDD|PWR|POWER|SUPPLY|VS|VP)\d*([_.]|$)/i;
    // A power output stays: a chip's own regulator output (a USB PHY's VDD33) needs its capacitor to be stable.
    // An analog input named VIN (a codec's VIN1P, VINL) is a signal, not a supply.
    const ANALOG_IN = /^A?VIN\d*[PNLRM+-]$|^VIN[LR]\d*$/i;
    // A divider's tap into one pin of the chip (ADC_5V, measuring the 5 V rail): only resistors and capacitors feed it.
    const tap = (n: string) => { const on = b.parts.flatMap((p) => p.pads.filter((q) => q.net === n).map(() => p)).filter((p) => !/^(C|TP)\d/.test(p.ref)); return on.length >= 3 && on.filter((p) => p === ic).length === 1 && on.filter((p) => /^R\d/.test(p.ref)).length === on.length - 1 && /ADC|MEAS|SENS|MON|DIV/i.test(n); };
    // The pin's only feed is a resistor of 470 Ω or more, with a filter capacitor: a voltage it measures (Vin on an ADC pin), not a supply.
    const measured = (q: Pad) => {
      if (/^power/.test(q.type ?? '') || SUPPLY_PIN.test(q.fn ?? '')) return false;
      const on = b.parts.flatMap((p) => p.pads.filter((x) => x.net === q.net).map(() => p)).filter((p) => !/^(C|TP)\d/.test(p.ref));
      return on.length === 2 && on.includes(ic) && on.some((p) => /^R\d/.test(p.ref) && (ohms(p.value) ?? 0) >= 470) && !b.zones.some((z) => z.net === q.net);
    };
    const notSupply = (q: Pad) => tap(q.net) || measured(q) || !!q.type && (!SUPPLY_PIN.test(q.fn ?? '') || ANALOG_IN.test(q.fn ?? '')) && /^(input|output|bidirectional|tri_state|open_collector|open_emitter|no_connect|free)$/.test(q.type);
    // A supply pin by name and type (VDD, AVDDH, VCCIO: power_in or untyped) on a net not named as a rail
    // (AVDDH, VBUS, PWR_PIR) is a supply too, when a capacitor to ground sits somewhere on that net.
    // Not a reference input (VREF), which draws no switching current; and the capacitor has to be a plain
    // two-terminal one (a three-terminal feed-through filter on VDDA is the filter, not a missing capacitor).
    const byPin = (q: Pad) => !!q.fn && SUPPLY_PIN.test(q.fn) && !/REF/i.test(q.fn) && (!q.type || q.type === 'power_in' || q.type === 'passive') && caps.some((c) => c.pads.some((x) => x.net === q.net)) && !/^unconnected-/i.test(q.net);
    // A Hall current sensor's primary (IP+ and IP−, pads 4 and 5 of an ACS758, 1 to 4 of an ACS712) carries the
    // measured current, not the chip's supply.
    const primary = (q: Pad) => /^IP[+-]?\d?$/i.test((q.fn ?? '').trim()) || (!q.fn && ((/ACS7(58|70|72|80)/i.test(ic.value) && /^[45]$/.test(q.num)) || (/ACS7(1\d|2\d)/i.test(ic.value) && /^[1-4]$/.test(q.num))));
    // A SIM's supply (an nRF91's SIM_1V8, a modem's VSIM or USIM_VDD) is the chip's output to the card, decoupled at
    // the holder. A backup supply (an STM32's VBAT, VBAT_RTC, V_BCKP) draws microamps from a coin cell or supercap.
    const aside = (q: Pad) => { const f = (q.fn ?? '').toUpperCase().replace(/_\d+$/, ''), n = base(q.net).toUpperCase(); return [f, n].some((t) => /^(V_?SIM\d?|U?SIM\d?_?(VDD|VCC|1V8|3V0?|PWR)|((HDMI|RX|TX|DDC)\d?_?)+5V|UIM_?(VCC|PWR)|VDD_?SIM|VUSIM\d?|VBAT_?(RTC|BKP|BAK)|RTC_?VBAT|V_?BCKP|V_?BACKUP|VBAK|VRTC)$/.test(t)) || (/^(VBAT|VBATT|VBACKUP)$/.test(f) && /STM32|GD32|AT32|LPC\d|ATSAM|SAM[DEL]\d|EFM32|EFR32|DS3[12]\d\d|DS13\d\d|PCF85\d\d|PCF2\d{3}|RV-?\d{4}|M41T|MCP79\d|ISL12\d\d|AB\d{4}|BQ32\d/i.test(ic.value)); };
    // A regulator's or sequencer's control pin (EN, PG, FB, SW) on a net named like a rail (PG5V, a power-good
    // line into an enable) is not a supply.
    const ctrlPin = (q: Pad) => { const t = pinNames(q); return t.length > 0 && t.every((x) => /^(EN|ENABLE|PG|PGOOD|PWRGD|POK|FB|VFB|SW|LX|PH|PHASE|BOOT|BST|CB|SS|TR|RT|COMP|ILIM|MODE|SYNC|ADJ)$/.test(x)); };
    // Nor is a port pin that measures a rail (an STM32's PB0 on VBAT).
    const portPin = (q: Pad) => { const t = pinNames(q); return t.length > 0 && /^(P[A-K]\d{1,2}|GPIO\d+|IO\d+)$/.test(t[0]); };
    // Where the chip names its own supply pin, another of its pins on the rail is an input tied high (a gate's A, an
    // op-amp's IN+, a current sensor's IN-, an enable), whatever its type says: custom symbols leave it passive.
    const own = ic.pads.some((q) => OWN_SUPPLY.test(pinName(q)));
    const tied = (q: Pad) => own && !!pinName(q) && !/^power/.test(q.type ?? '') && !LIKE_SUPPLY.test(pinName(q));
    // A pin without a supply's name, on a net named for a voltage and something else (CLK_5V, 12V_ON, M1V), with no
    // capacitor and only a few parts: a signal. And a reference into one is an input.
    const signal = (q: Pad) => !/^power/.test(q.type ?? '') && !LIKE_SUPPLY.test(pinName(q)) && ((!PLAIN_RAIL.test(base(q.net)) && !caps.some((c) => c.pads.some((x) => x.net === q.net)) && b.parts.filter((p) => p.pads.some((x) => x.net === q.net)).length <= 4) || /^V?REF/i.test(base(q.net)));
    const opamp = opampSupplies(ic);
    for (const pad of ic.pads) if (pad.net && !primary(pad) && !aside(pad) && !ctrlPin(pad) && !portPin(pad) && (!opamp || opamp.has(pad.num)) && (isPower(base(pad.net)) || byPin(pad)) && !GND.test(base(pad.net)) && !PIN_NET.test(base(pad.net)) && !notSupply(pad) && !shifted(pad.net) && !tied(pad) && !signal(pad)) byNet.set(pad.net, [...(byNet.get(pad.net) ?? []), pad.at]);
    const xs = ic.pads.map((q) => q.at.x), ys = ic.pads.map((q) => q.at.y);
    const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    // Inner pads that are not ground: a QFN's exposed pad, split into a dozen paste and via pads, is ground.
    // A flat pack set at 45° has its pads inside a square box too: it is no grid.
    const grid = !/QFP|QFN|PLCC|TQ\d{2,3}\b/i.test(`${ic.lib} ${ic.value}`) && !((ic.pads[0]?.rot ?? 0) % 90) && ic.pads.filter((q) => q.net && !GND.test(base(q.net)) && Math.min(q.at.x - box.x0, box.x1 - q.at.x, q.at.y - box.y0, box.y1 - q.at.y) > 1.5).length >= 16;
    for (const [net, pins] of byNet) {
      let cap = '';
      let capPads = caps.flatMap((c) => c.pads.filter((q) => q.net === net).map((q) => ({ ref: c.ref, at: q.at })));
      // A reference that dislikes a bare capacitor (a TL431) has it behind a few ohms.
      if (!capPads.length) capPads = b.parts.filter((r) => /^R\d/.test(r.ref) && r.pads.length === 2 && r.pads.some((q) => q.net === net) && (ohms(r.value) ?? 99) <= 10).flatMap((r) => { const n = r.pads.find((q) => q.net !== net)?.net, on = n ? b.parts.filter((p) => p !== r && p.pads.some((q) => q.net === n)) : []; return on.length && on.every((p) => caps.some((c) => c.ref === p.ref)) ? on.map((c) => ({ ref: c.ref, at: c.pads.find((q) => q.net === n)!.at })) : []; });
      if (!capPads.length) { out.push({ rule: 'decoupling', severity: 'warn', title: `${ic.ref} ${base(net)}: no decoupling capacitor`, detail: `No capacitor to ground sits on ${base(net)}, which powers ${ic.ref} (${ic.value}).`, nets: [net], at: pins[0] }); continue; }
      const nearest = (pin: Pt) => capPads.reduce((m, c) => (dist(c.at, pin) < m.d ? { d: dist(c.at, pin), ref: c.ref } : m), { d: Infinity, ref: '' });
      // Fed from a plane (a pour of this net under most of these pins): the plane spreads the current over
      // the package, and what counts is a capacitor at the chip, as Xilinx's and Lattice's layouts put them
      // under or beside a BGA, not one beside every ball. Fed by traces: each pin needs its own.
      // A ball grid (pads inside its outline, not just round it): its capacitors go under it on the other side
      // or in a ring at its edge, and the far balls reach them through the grid's own power copper. What
      // counts is the capacitor's distance from the package, not from the farthest ball.
      if (grid) {
        let d = Infinity; cap = '';
        for (const c of capPads) { const dx = Math.max(box.x0 - c.at.x, 0, c.at.x - box.x1), dy = Math.max(box.y0 - c.at.y, 0, c.at.y - box.y1), e = Math.hypot(dx, dy); if (e < d) { d = e; cap = c.ref; } }
        const sev: Severity = d <= 5 ? 'pass' : d <= 10 ? 'warn' : big(ic) && !soldered(ic) ? 'fail' : 'warn';
        if (sev !== 'pass') out.push({ rule: 'decoupling', severity: sev, title: `${ic.ref} ${base(net)}: nearest capacitor ${d.toFixed(1)} mm from the package`, detail: `${ic.ref} (${ic.value}) is a ball grid, and its closest ${base(net)} capacitor, ${cap}, sits ${d.toFixed(1)} mm outside it. Put the small capacitors under the grid on the other side or right at its edge, with their vias straight into the ball fan-out, so every ball is a short path from one.`, nets: [net], at: pins[0] });
        continue;
      }
      const pours = (zonesOf.get(net) ?? []).flatMap((z) => z.polys);
      const plane = pours.length > 0 && pins.filter((q) => pours.some((poly) => inPoly(q, poly))).length >= pins.length / 2;
      let worst = plane ? Infinity : 0;
      for (const pin of pins) {
        const near = nearest(pin);
        if (plane ? near.d < worst : near.d > worst) { worst = near.d; cap = near.ref; }
      }
      // A small, slow IC 5 to 10 mm from its capacitor is a check, not a fault.
      let sev: Severity = worst <= 5 ? 'pass' : big(ic) && !soldered(ic) ? (worst <= 10 ? 'warn' : 'fail') : worst <= 10 ? 'info' : 'warn';
      // Against the designer's own pattern: where a capacitor sits beside nearly every supply pin, a pin left
      // without one stands out. Pins within 1.5 mm share a capacitor, so they count as one group. With three
      // or more groups whose median nearest capacitor is within 2 mm, a group over 4 mm and over 2.5 times
      // that median (at most a third of the groups) has lost its capacitor, plane or not. A small chip over
      // 7 mm away, on a board whose ICs have theirs within 2 mm, is a check too.
      let lone: { d: number; ref: string } | null = null;
      if (sev !== 'fail') {
        // A footprint with alternative pads (an SOIC and a DFN on one land pattern) repeats a pin number: each
        // pin counts once, at its pad nearest a capacitor.
        const byNum = new Map<string, Pt>();
        for (const q of ic.pads.filter((x) => x.net === net)) { const k = q.num || `${q.at.x},${q.at.y}`, o = byNum.get(k); if (!o || nearest(q.at).d < nearest(o).d) byNum.set(k, q.at); }
        const groups: Pt[][] = [];
        for (const pin of [...byNum.values()]) { const g = groups.find((x) => x.some((y) => dist(y, pin) <= 1.5)); if (g) g.push(pin); else groups.push([pin]); }
        if (groups.length >= 3) {
          const gd = groups.map((g) => g.map(nearest).reduce((m, x) => (x.d < m.d ? x : m)));
          const sorted = gd.map((x) => x.d).sort((x, y) => x - y), med = sorted[Math.floor((sorted.length - 1) / 2)];
          const outl = gd.filter((x) => x.d > Math.max(4, 2 * med));
          if (med <= 2.5 && outl.length && outl.length <= groups.length / 3) { lone = outl.reduce((m, x) => (x.d > m.d ? x : m)); sev = 'warn'; }
        } else if (groups.length === 2 && ic.pads.filter((x) => x.net === net).every((x) => SUPPLY_PIN.test(x.fn ?? ''))) {
          // Two supply pins apart, one with its capacitor at the pin and the other three times as far and more:
          // the second has lost its own (a PHY's two AVDDH pins, each with its 100 nF). Both named as supplies:
          // an address or clear pin tied to the rail (an EEPROM's A0, a 74HC595's SRCLR) is not one.
          const gd = groups.map((g) => g.map(nearest).reduce((m, x) => (x.d < m.d ? x : m))).sort((x, y) => x.d - y.d);
          if (gd[0].d <= 2 && gd[1].d > Math.max(4.5, 3 * gd[0].d)) { lone = gd[1]; sev = 'warn'; }
        }
        if (!lone && !plane && sev === 'info' && (boardNorm.get(b) ?? Infinity) <= 2 && worst > Math.max(7, 3.5 * boardNorm.get(b)!)) sev = 'warn';
      }
      if (lone) {
        out.push({ rule: 'decoupling', severity: 'warn', title: `${ic.ref} ${base(net)}: a supply pin ${lone.d.toFixed(1)} mm from its nearest capacitor`, detail: `${ic.ref} (${ic.value}) has a capacitor within about 2 mm of most of its ${base(net)} pins, but one pin's closest, ${lone.ref}, is ${lone.d.toFixed(1)} mm away: its own capacitor looks missing or moved. Each supply pin draws its switching current from the nearest capacitor, through the trace or plane between them; put a 100 nF beside it, as the others have.`, nets: [net], at: pins[0] });
        continue;
      }
      // Its nearest capacitor belongs to another part: the one beside that part's pin, at under half the
      // distance, two thirds or less (a regulator's output capacitor, the next chip's 100 nF, a capacitor at the
      // connector or the supply's diode). This chip has none of its own.
      // Not for parts that draw no switching current: ESD clamps' reference pin, pass-FET translators (LSF,
      // PCA9306), sequencers and supervisors; nor ideal diodes, power muxes and load switches, which sit in
      // series on the rail and pass its current through (LM66100, TPS2116, TPS22918): the rail's own
      // capacitors are theirs.
      const QUIET = /MG20\d\d|TPD\d|ESD|USBLC|PESD|SRV05|LSF0|NTB0|PCA930[46]|GTL200|LM3880|TPS38\d|APX80\d|MAX80\d|TLV80\d|MCP1(00|01|30)|STM6\d\d|TS3A|TMUX|SN74CBT|FSA\d|LM66[12]00|TPS211[0-9]|TPS212[01]|TPS22\d{3}|LTC441[0-9]|MAX4020\d|LM7461\d|LM747\d\d|SIP32\d{3}|FPF2\d{3}|NCP45\d{3}|AP228\d|SLG59M/i;
      if (!big(ic) && worst > 4 && worst <= 10 && pins.length <= 2 && !QUIET.test(`${ic.value} ${ic.lib}`)) {
        const c = caps.find((x) => x.ref === cap)!, cp = c.pads.filter((q) => q.net === net);
        const owner = b.parts.filter((p) => p !== ic && /^(U|IC|VR|PS|Q|D|J|L|FB)\d/.test(p.ref) && !/LED/i.test(p.value)).flatMap((p) => p.pads.filter((q) => q.net === net).map((q) => ({ p, d: Math.min(...cp.map((x) => dist(x.at, q.at))) }))).reduce((m: { p: Part; d: number } | null, x) => (!m || x.d < m.d ? x : m), null);
        if (owner && owner.d * 1.5 < worst && owner.d <= 5) {
          out.push({ rule: 'decoupling', severity: 'warn', title: `${ic.ref} ${base(net)}: no capacitor of its own`, detail: `The closest capacitor to ${ic.ref} (${ic.value}) on ${base(net)}, ${cap}, is ${worst.toFixed(1)} mm from its pin and ${owner.d.toFixed(1)} mm from ${owner.p.ref} (${owner.p.value}): it was placed for ${owner.p.ref}. ${ic.ref} draws its switching current through that ${worst.toFixed(1)} mm of trace${/^(U|IC)\d/.test(owner.p.ref) ? `, and the noise it makes reaches ${owner.p.ref}` : ''}. Put a 100 nF beside its supply pin, with its ground via right at the pad.`, nets: [net], at: pins[0] });
          continue;
        }
      }
      if (sev === 'pass') continue;
      out.push(plane
        ? { rule: 'decoupling', severity: sev, title: `${ic.ref} ${base(net)}: nearest capacitor ${worst.toFixed(1)} mm from the chip`, detail: `${ic.ref} (${ic.value}) takes ${base(net)} from a plane, but its closest capacitor on it, ${cap}, is ${worst.toFixed(1)} mm from the nearest ${base(net)} pin. The plane spreads the current over the package, but the capacitor still has to be at the chip: put the small ones beside it or under it on the other side, with their vias straight into the plane.`, nets: [net], at: pins[0] }
        : { rule: 'decoupling', severity: sev, title: `${ic.ref} ${base(net)}: nearest capacitor ${worst.toFixed(1)} mm from a power pin`, detail: `The farthest ${base(net)} pin of ${ic.ref} (${ic.value}) has its closest capacitor, ${cap}, ${worst.toFixed(1)} mm away. The loop through a distant capacitor adds inductance, so it cannot supply fast current edges. Aim for under about 3 to 4 mm, with its vias right at the pads.`, nets: [net], at: pins[0] });
    }
  }
  // A radio or MCU module decouples itself inside, but not its input: Espressif, u-blox, Nordic and the
  // modem makers all ask for 10 µF or more at the module's supply pin. A module whose supply net has no
  // capacitor anywhere on the board gets a warning; one with a capacitor somewhere is left alone.
  const MODULE_IC = /WROOM|WROVER|ESP32-[A-Z0-9]+-(MINI|SUPERMINI|DEVKIT)|ESP-?(01|07|12)|ESP8266|NINA-|ANNA-|SARA-|LARA-|RAK\d|SIM\d{3,4}|QUECTEL|EC2\dU|BC6\d|BG9\d|MC60|EG9\d|NRF52\d*-?MOD|BL65\d|ISP17|MDBT|RYLR|RFM9\d|CC1101-MOD|HC-0\d|XBEE/i;
  const allCaps = new Set(b.parts.filter((p) => /^C(?!ON|N\d)[A-Z_]*\d/i.test(p.ref) && p.pads.some((q) => GND.test(base(q.net)))).flatMap((p) => p.pads.map((q) => q.net)));
  for (const m of b.parts.filter((p) => /^(U|IC|M|MOD)\d+/i.test(p.ref) && MODULE_IC.test(`${p.value} ${p.lib}`))) {
    const rails = [...new Set(m.pads.filter((q) => q.net && !GND.test(base(q.net)) && (q.type === 'power_in' || /^(3V3|VDD\d*|VCC\d*|VBAT|VIN|\+?3\.?3V)$/i.test(q.fn ?? '')) && isPower(base(q.net))).map((q) => q.net))];
    for (const net of rails.filter((n) => !allCaps.has(n))) out.push({ rule: 'decoupling', severity: 'warn', title: `${m.ref} ${base(net)}: no capacitor on the module's supply`, detail: `${m.ref} (${m.value}) is a module: it decouples itself inside, but its makers ask for bulk capacitance at its supply pin (Espressif: 10 µF and 0.1 µF at 3V3), as its radio draws bursts of hundreds of mA that the regulator alone does not follow. No capacitor to ground sits anywhere on ${base(net)}.`, nets: [net], at: m.pads.find((q) => q.net === net)!.at });
  }
  // Pass-FET translators and analog switches (PCA9306, LSF0102, NTB0104, TS3A, TMUX, SN74CBT) draw no switching
  // current: a distant capacitor on their VREF or EN pin is a note at most. So does an RFSW8006 RF switch (50 µA),
  // whose own application circuit has no capacitor on VDD.
  const PASS = /LSF0\d|NTB0\d|PCA930[46]|GTL200\d|TS3A\d|TMUX\d|SN74CBT|FSA\d|PI3USB|TS5A\d|RFSW\d/i;
  const quiet = new Set(b.parts.filter((p) => PASS.test(p.value)).map((p) => p.ref));
  return out.map((f) => (quiet.has(f.title.split(' ')[0]) && (f.severity === 'warn' || f.severity === 'fail') ? { ...f, severity: 'info' as Severity } : f));
}

/** Every rule, in report order. */
/** Whether a via's barrel passes through a copper layer (a through via passes them all). */
function viaSpans(b: Board, v: Via, layer: string): boolean {
  if (v.kind === 'through') return true;
  const i = b.copper.indexOf(layer), a = b.copper.indexOf(v.from), c = b.copper.indexOf(v.to);
  return i >= Math.min(a, c) && i <= Math.max(a, c);
}

// ---------- rule 9: EMC ----------

/**
 * Fast nets running near the edge of their reference plane (or of the board): the return current under a
 * trace spreads about the dielectric height to each side, and where the plane ends within that distance it
 * crowds onto the edge, which radiates. The UMR EMC Laboratory's guideline (Clemson CVEL FAQ): keep at least
 * the dielectric height between the trace edge and the plane edge. Stretches at the net's own pads and vias
 * and at connector pins (its breakout, which often has to reach the board edge) and under BGAs are left out;
 * a trace with no plane under it at all is the plane-gap rule's.
 */
export function planeEdge(b: Board, intent: Intent): Finding[] {
  const { planeNet } = boardLayers(b);
  const out: Finding[] = [];
  const polysOn = new Map<string, Pt[][]>();
  const pol = (l: string) => polysOn.get(l) ?? polysOn.set(l, b.zones.filter((z) => z.layer === l).flatMap((z) => z.polys)).get(l)!;
  const inside = (q: Pt, ps: Pt[][]) => ps.some((p) => inPolyFast(q, p));
  const fc = facesOf(b);
  const fields = bgaFields(b);
  const connPads = b.parts.filter(isConnector).flatMap((p) => p.pads.map((q) => ({ at: q.at, r: Math.max(q.w, q.h) / 2 })));
  for (const f of fastNets(intent)) {
    if (f.role.kind === 'rf' || /reference clock/.test(f.role.label)) continue;
    const mine = b.tracks.filter((t) => f.nets.includes(t.net));
    const own = [...b.vias.filter((v) => f.nets.includes(v.net)).map((v) => ({ at: v.at, r: v.size / 2 })), ...b.parts.flatMap((p) => p.pads).filter((q) => f.nets.includes(q.net)).map((q) => ({ at: q.at, r: Math.max(q.w, q.h) / 2 })), ...connPads];
    const breakout = (q: Pt) => own.some((o) => Math.abs(o.at.x - q.x) < o.r + 2 && Math.abs(o.at.y - q.y) < o.r + 2 && dist(o.at, q) < o.r + 2);
    let near = 0, at: Pt | undefined, layer = '', plane = '', hAt = 0, closest = Infinity;
    for (const t of mine) {
      const ref = refPlane(b, planeNet, t.layer);
      if (!ref || !fc[ref] || !fc[t.layer]) continue;
      const h = Math.min(Math.abs(fc[ref].top - fc[t.layer].bottom), Math.abs(fc[t.layer].top - fc[ref].bottom));
      if (!(h > 0)) continue;
      const ps = pol(ref);
      const L = len(t), n = Math.max(1, Math.floor(L / 0.25)), step = L / n;
      const ux = (t.b.x - t.a.x) / (L || 1), uy = (t.b.y - t.a.y) / (L || 1);
      for (let k = 0; k < n; k++) {
        const q = { x: t.a.x + ux * (k + 0.5) * step, y: t.a.y + uy * (k + 0.5) * step };
        if (breakout(q) || fields.some((r) => q.x > r.x0 && q.x < r.x1 && q.y > r.y0 && q.y < r.y1) || !inside(q, ps)) continue;
        const d = t.w / 2 + h;
        const side = (sg: number) => inside({ x: q.x - sg * uy * d, y: q.y + sg * ux * d }, ps);
        if (side(1) && side(-1)) continue;
        // How close: the plane edge within d of the trace edge, to 0.05 mm.
        let e = d;
        for (let o = t.w / 2 + 0.05; o < d; o += 0.05) if (!inside({ x: q.x - uy * o, y: q.y + ux * o }, ps) || !inside({ x: q.x + uy * o, y: q.y - ux * o }, ps)) { e = o; break; }
        near += step;
        if (e - t.w / 2 < closest) { closest = e - t.w / 2; at = q; layer = t.layer; plane = ref; hAt = h; }
      }
    }
    if (near < 3) continue;
    const sev: Severity = b.stackupFrom === 'assumed' ? 'info' : f.role.rate >= 1e9 && near >= 5 ? 'warn' : 'info';
    out.push({
      rule: 'emc', severity: sev,
      title: `${f.name}: ${near.toFixed(0)} mm along the edge of its reference plane`,
      detail: `On ${layer} the trace runs within ${hAt.toFixed(2)} mm (the dielectric height to ${plane}) of where the plane on ${plane} ends, ${Math.max(0, closest).toFixed(2)} mm from its edge at the closest. The return current spreads about that far to each side of the trace; where the plane ends inside it, the current crowds onto the edge, which radiates. Keep at least the dielectric height, and more where you can, between the trace and the plane edge or the board edge (UMR EMC Laboratory guideline).${b.stackupFrom === 'assumed' ? ' The file has no stackup of its own, so the height is assumed.' : ''}`,
      nets: f.nets, layer, at,
    });
  }
  return out;
}

function segPtDist(p: Pt, a: Pt, c: Pt): number {
  const dx = c.x - a.x, dy = c.y - a.y, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/**
 * Whether a pour polygon reaches a pin. A pin joined by a thermal relief has its centre in the clearance
 * round it, outside the fill: only the spokes reach into the pad. So a pin touches the pour if its centre is
 * in it, or a corner of the fill (a spoke's end) lies on the pad.
 */
function padTouches(poly: Pt[], bx: { x0: number; x1: number; y0: number; y1: number }): (q: Pad) => boolean {
  let grid: Map<string, Pt[]> | undefined;
  const C = 2;
  const key = (x: number, y: number) => `${Math.floor(x / C)},${Math.floor(y / C)}`;
  return (q) => {
    const r = Math.hypot(q.w, q.h) / 2;
    if (q.at.x < bx.x0 - r || q.at.x > bx.x1 + r || q.at.y < bx.y0 - r || q.at.y > bx.y1 + r) return false;
    if (inPolyFast(q.at, poly)) return true;
    if (!grid) {
      grid = new Map();
      for (const p of poly) { const k = key(p.x, p.y); const g = grid.get(k); if (g) g.push(p); else grid.set(k, [p]); }
    }
    const a = -((q.rot ?? 0) * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
    for (let i = Math.floor((q.at.x - r) / C); i <= Math.floor((q.at.x + r) / C); i++) for (let j = Math.floor((q.at.y - r) / C); j <= Math.floor((q.at.y + r) / C); j++) {
      for (const p of grid.get(`${i},${j}`) ?? []) {
        const dx = p.x - q.at.x, dy = p.y - q.at.y, u = dx * cs - dy * sn, v = dx * sn + dy * cs;
        if (Math.abs(u) < q.w / 2 && Math.abs(v) < q.h / 2) return true;
      }
    }
    return false;
  };
}

/**
 * Ground copper that is not tied down: a pour island with no via or through-hole pin of its net is
 * floating copper, and one held at a single point is a stub antenna (Howard Johnson; HyperLynx DRC's
 * metal-island rule). A pour is stitched to the ground below it with vias within a twentieth of a
 * wavelength of every point, taken at 1 GHz, the top of CISPR 32's radiated-emission range for most boards.
 */
export function pourStitching(b: Board): Finding[] {
  const out: Finding[] = [];
  const { planeNet } = boardLayers(b);
  const fc = facesOf(b);
  const holes = b.parts.flatMap((p) => p.pads.filter((q) => q.layers.includes('*.Cu')));
  const smd = b.parts.flatMap((p) => p.pads.filter((q) => !q.layers.includes('*.Cu')));
  // A via ties a pour down only if, on another layer it spans, it lands on copper of its net: a track, a
  // pour or a pin. One that reaches nothing there is the via KiCad's DRC calls unconnected.
  const viaReaches = (v: Via, layer: string) => b.copper.some((l) => l !== layer && viaSpans(b, v, l) && (
    b.tracks.some((t) => t.net === v.net && t.layer === l && segPtDist(v.at, t.a, t.b) <= (v.size + t.w) / 2 + 1e-3)
    || b.zones.some((z) => z.net === v.net && z.layer === l && z.polys.some((p) => inPolyFast(v.at, p)))
    || b.parts.some((p) => p.pads.some((q) => q.net === v.net && (q.layers.includes('*.Cu') || q.layers.includes(l)) && Math.hypot(q.at.x - v.at.x, q.at.y - v.at.y) <= (v.size + Math.min(q.w, q.h)) / 2))));
  const groundOn = (net: string, layer: string) => b.zones.some((z) => z.layer !== layer && GND.test(base(z.net)) && z.polys.some((p) => Math.abs(polyArea(p)) > 100)) || b.copper.length > 2 && Object.keys(planeNet).some((l) => l !== layer);
  const lambda20 = (l: string) => {
    // An outer pour radiates with the effective εr of a microstrip, about (εr + 1) / 2; an inner one with εr.
    const d = b.stackup.filter((x) => x.kind === 'dielectric');
    const er = d.length ? d.reduce((s, x) => s + x.er, 0) / d.length : 4.3;
    const outer = l === b.copper[0] || l === b.copper[b.copper.length - 1];
    return 299.8 / Math.sqrt(outer ? (er + 1) / 2 : er) / 20;
  };
  const tied = new Map<string, { n: number; worst: number; at: Pt; layer: string; area: number }>();
  let floating = 0, floatArea = 0, floatAt: Pt | undefined, floatLayer = '', floatDead = 0, floatElsewhere = true;
  let single = 0, singleAt: Pt | undefined, singleLayer = '', singleExt = 0, short = 0;
  for (const z of b.zones) {
    if (!GND.test(base(z.net))) continue;
    if (planeNet[z.layer] && b.copper.length > 2 && planeNet[z.layer] === z.net && z.polys.length === 1) continue;
    const lim = lambda20(z.layer);
    for (const poly of z.polys) {
      const bx = polyBox(poly), ext = Math.hypot(bx.x1 - bx.x0, bx.y1 - bx.y0), area = Math.abs(polyArea(poly));
      if (area < 4) continue;
      const touches = padTouches(poly, bx);
      const inside = b.vias.filter((v) => v.net === z.net && viaSpans(b, v, z.layer) && inPolyFast(v.at, poly));
      const live = inside.filter((v) => viaReaches(v, z.layer));
      const ties = [...live.map((v) => v.at), ...holes.filter((h) => h.net === z.net && touches(h)).map((h) => h.at)];
      // Surface-mount pins on it tie it to its parts, though not to the ground on other layers.
      const pins = smd.filter((q) => q.net === z.net && q.layers.includes(z.layer) && touches(q));
      // So do tracks of its net that reach into it.
      const tracked = !pins.length && b.tracks.some((t) => t.net === z.net && t.layer === z.layer && (inPolyFast(t.a, poly) || inPolyFast(t.b, poly)));
      if (!ties.length && !pins.length && !tracked) {
        if (area >= 25) { floating++; if (area > floatArea) { floatArea = area; floatAt = { x: (bx.x0 + bx.x1) / 2, y: (bx.y0 + bx.y1) / 2 }; floatLayer = z.layer; floatDead = inside.length; floatElsewhere = groundOn(z.net, z.layer); } }
        continue;
      }
      // Stitching only matters when there is ground on another layer to stitch it to.
      if (!groundOn(z.net, z.layer)) continue;
      // A stub's length is from its tie to its far end. Under an eighth of a wavelength (2.5 times the stitching rule's twentieth) it
      // is far from resonating anywhere below 1 GHz: worth knowing, not a mistake.
      if (ties.length === 1 && area >= 50 && ext > lim && Math.max(...poly.map((v) => dist(v, ties[0]))) < 2.5 * lim) { short++; continue; }
      if (ties.length <= 1 && ext > lim && area >= 50) { single++; if (ext > singleExt) { singleExt = ext; singleAt = ties[0] ?? pins[0]?.at ?? { x: (bx.x0 + bx.x1) / 2, y: (bx.y0 + bx.y1) / 2 }; singleLayer = z.layer; } continue; }
      if (!ties.length) continue;
      // Planes are stitched by the vias of everything that passes through them: the spacing note is for pours.
      if (planeNet[z.layer]) continue;
      // The farthest point of the pour from a stitching via, on a grid of at most ~2500 points.
      const stepG = Math.max(0.5, Math.sqrt(area / 2500));
      let worst = 0, wAt = ties[0];
      for (let x = bx.x0 + stepG / 2; x < bx.x1; x += stepG) for (let y = bx.y0 + stepG / 2; y < bx.y1; y += stepG) {
        const q = { x, y };
        if (!inPolyFast(q, poly)) continue;
        let m = Infinity;
        for (const t of ties) { const d = (t.x - x) ** 2 + (t.y - y) ** 2; if (d < m) m = d; }
        if (m > worst) { worst = m; wAt = q; }
      }
      worst = Math.sqrt(worst);
      if (worst > lim) {
        const k = z.layer;
        const e = tied.get(k);
        if (!e || worst > e.worst) tied.set(k, { n: (e?.n ?? 0) + 1, worst, at: wAt, layer: z.layer, area });
        else e.n++;
      }
    }
  }
  const ghzNote = 'a twentieth of a wavelength at 1 GHz, the top of CISPR 32\'s radiated-emission range for most boards';
  if (floating) {
    const dead = floatDead ? ` ${floatDead} ${floatDead === 1 ? 'via in it reaches' : 'vias in it reach'} no ground on another layer, so ${floatDead === 1 ? 'it ties' : 'they tie'} nothing down (KiCad's DRC reports such a via as unconnected).` : '';
    const fix = floatElsewhere ? 'Stitch it to the ground plane with vias, or let KiCad remove islands (zone properties).' : 'There is no ground on another layer for a via to reach: join it to a ground pin or to the rest of the pour on this layer, or let KiCad remove islands (zone properties).';
    out.push({ rule: 'emc', severity: 'warn', title: `${floating} ground pour ${floating === 1 ? 'island has' : 'islands have'} no via or pin`, detail: `The largest, ${floatArea.toFixed(0)} mm² on ${floatLayer}, is copper on a ground net with no via, pin or pad tying it to anything: floating copper picks up and re-radiates noise.${dead} ${fix}`, nets: [], layer: floatLayer, at: floatAt });
  }
  if (single) out.push({ rule: 'emc', severity: 'warn', title: `${single} ground pour ${single === 1 ? 'piece is' : 'pieces are'} tied at one point only`, detail: `The longest, ${singleExt.toFixed(0)} mm across on ${singleLayer}, has at most one via or through-hole pin to the ground on the other layers. Copper held at one point is a stub: from about an eighth of a wavelength (${(2.5 * lambda20(singleLayer)).toFixed(0)} mm here at 1 GHz, the top of CISPR 32's radiated-emission range for most boards) it starts to work as an antenna. Add stitching vias along it.`, nets: [], layer: singleLayer, at: singleAt });
  else if (short) out.push({ rule: 'emc', severity: 'info', title: `${short} small ground pour ${short === 1 ? 'piece is' : 'pieces are'} tied at one point only`, detail: `Each is longer than ${ghzNote}, and has one via or through-hole pin to the ground on the other layers. A second via at the far end makes it part of the ground instead of a stub.`, nets: [] });
  for (const e of tied.values()) out.push({ rule: 'emc', severity: 'info', title: `Ground pour on ${e.layer}: a point ${e.worst.toFixed(0)} mm from the nearest stitching via`, detail: `${e.n === 1 ? 'One piece of the pour' : `${e.n} pieces of the pour`} on ${e.layer} ${e.n === 1 ? 'has' : 'have'} copper farther from a via to ground than ${ghzNote} (about ${lambda20(e.layer).toFixed(0)} mm here). Between vias the pour can resonate; stitch it on a grid that spacing or finer, and along the board edge.`, nets: [], layer: e.layer, at: e.at });
  return out;
}

// ---------- rule 10: power integrity ----------

/** Inductance per mm (nH) of a trace of a width on a layer over its plane, from the trace model: Z0·√εeff / c. */
function lineInductance(b: Board): (layer: string, w: number) => number {
  const { layers } = boardLayers(b);
  const memo = new Map<string, number>();
  return (layer, w) => {
    const key = `${layer}|${Math.round(w / 0.025)}`;
    if (memo.has(key)) return memo.get(key)!;
    const id = layers.findIndex((l) => l.name === layer);
    const stack = id >= 0 ? traceStackIn(layers, id) : null;
    let l = NaN;
    if (stack) { try { const r = solveTraceStack({ stack, w: Math.max(w, 0.05) * 1e-3, t: layers[id].t }); l = (r.z * Math.sqrt(r.eeff) / C0) * 1e-3 * 1e9; } catch { /* no plane */ } }
    memo.set(key, l);
    return l;
  };
}

/**
 * The copper route from a pad to the nearest via of its net (or to a pin of a given part, when it runs there
 * directly), along the tracks on the pad's layer: its length and narrowest width. Null when the pad sits in
 * a pour of its net or has a via in or at it (no trace to speak of), or when no route is found within 15 mm.
 */
function padRoute(b: Board, layer: string, pad: Pad, to?: Part): { d: number; w: number } | null {
  if (b.zones.some((z) => z.net === pad.net && z.layer === layer && z.polys.some((p) => inPolyFast(pad.at, p)))) return null;
  const r = Math.max(pad.w, pad.h) / 2;
  if (b.vias.some((v) => v.net === pad.net && dist(v.at, pad.at) <= r + v.size / 2)) return null;
  const tr = b.tracks.filter((t) => t.net === pad.net && t.layer === layer);
  const ends = (q: Pt) => tr.filter((t) => dist(t.a, q) < 0.02 || dist(t.b, q) < 0.02);
  const goal = (q: Pt) => b.vias.some((v) => v.net === pad.net && dist(v.at, q) <= v.size / 2 + 0.02) || (!!to && to.pads.some((p) => p.net === pad.net && dist(p.at, q) <= Math.max(p.w, p.h) / 2 + 0.02));
  const start = tr.filter((t) => dist(t.a, pad.at) <= r + t.w / 2 || dist(t.b, pad.at) <= r + t.w / 2);
  if (!start.length) return null;
  const best = new Map<string, number>();
  const queue: { q: Pt; d: number; w: number }[] = [];
  for (const t of start) for (const [a, e] of [[t.a, t.b], [t.b, t.a]] as const) if (dist(a, pad.at) <= r + t.w / 2) queue.push({ q: e, d: Math.max(0, len(t) - r), w: t.w });
  while (queue.length) {
    queue.sort((x, y) => x.d - y.d);
    const cur = queue.shift()!;
    const k = `${cur.q.x.toFixed(3)}|${cur.q.y.toFixed(3)}`;
    if ((best.get(k) ?? Infinity) <= cur.d) continue;
    best.set(k, cur.d);
    if (goal(cur.q)) return { d: cur.d, w: cur.w };
    if (cur.d > 15) return null;
    for (const t of ends(cur.q)) { const e = dist(t.a, cur.q) < 0.02 ? t.b : t.a; queue.push({ q: e, d: cur.d + len(t), w: Math.min(cur.w, t.w) }); }
  }
  return null;
}

/**
 * How each decoupling capacitor reaches its planes. A capacitor's mounting inductance (its pads, the trace
 * to each via and the vias) dominates its own ESL (Intel's PDN guide: 0.5 to 3.5 nH, by size and layout;
 * TI's AM65x PDN guide asks for vias at the pads, or in them). The trace from a pad to its via, or to the
 * IC's pin when it goes there directly, is solved with the trace model as a line over the plane below
 * it: L = Z0·√εeff / c per metre. A check when it adds more than 1 nH on a capacitor of an IC on a fast net
 * or with 49 pins or more, about as much as a whole good mounting.
 */
export function capMounting(b: Board, intent?: Intent): Finding[] {
  const out: Finding[] = [];
  const { layers, planeNet } = boardLayers(b);
  const fastNet = new Set(intent ? [...intent.pairs.filter((x) => x.role.rate >= 1e9).flatMap((x) => [x.p, x.n]), ...intent.singles.map((x) => x.net)] : []);
  const ics = b.parts.filter((p) => /^(U|IC)\d+/.test(p.ref) && (p.pads.length >= 49 || p.pads.some((q) => fastNet.has(q.net))));
  if (!ics.length) return out;
  const caps = b.parts.filter((p) => /^C\d+/.test(p.ref) && p.pads.filter((q) => q.net).length === 2 && p.pads.some((q) => GND.test(base(q.net))) && p.pads.some((q) => isPower(base(q.net)) && !GND.test(base(q.net))));
  const inductance = lineInductance(b);
  type Hit = { ref: string; ic: string; net: string; nh: number; len: number; w: number; layer: string; at: Pt };
  const hits: Hit[] = [];
  for (const c of caps) {
    const pads = c.pads.filter((q) => q.net);
    const pwr = pads.find((q) => !GND.test(base(q.net)))!;
    const ic = ics.find((u) => u.pads.some((q) => q.net === pwr.net && dist(q.at, pwr.at) < 6));
    if (!ic) continue;
    const layer = c.side === 'B' ? b.copper[b.copper.length - 1] : b.copper[0];
    let worst: Hit | null = null;
    for (const pad of pads) {
      const found = padRoute(b, layer, pad, pad.net === pwr.net ? ic : undefined);
      if (!found || found.d < 0.3) continue;
      const l = inductance(layer, found.w);
      if (!isFinite(l)) continue;
      const nh = l * found.d;
      if (!worst || nh > worst.nh) worst = { ref: c.ref, ic: ic.ref, net: pwr.net, nh, len: found.d, w: found.w, layer, at: pad.at };
    }
    if (worst && worst.nh > 1) hits.push(worst);
  }
  // One finding per IC rail, naming its worst capacitor.
  const byRail = new Map<string, Hit[]>();
  for (const h of hits) byRail.set(`${h.ic}|${h.net}`, [...(byRail.get(`${h.ic}|${h.net}`) ?? []), h]);
  for (const g of byRail.values()) {
    const w = g.reduce((m, x) => (x.nh > m.nh ? x : m));
    out.push({
      // Under 2 nH it stays within what a good mounting has anyway.
      rule: 'pdn', severity: b.stackupFrom === 'assumed' || w.nh < 2 ? 'info' : 'warn',
      title: `${w.ic} ${base(w.net)}: ${w.ref} reaches its via through ${w.len.toFixed(1)} mm of trace (+${w.nh.toFixed(1)} nH)`,
      detail: `${g.length === 1 ? w.ref : `${g.length} of its capacitors, worst ${w.ref},`} ${g.length === 1 ? 'connects' : 'connect'} to the plane through a trace: ${w.len.toFixed(1)} mm of ${w.w.toFixed(2)} mm on ${w.layer}, which works out to ${w.nh.toFixed(1)} nH over the plane below it. A whole capacitor mounting is 0.5 to 3.5 nH (Intel's PDN guide), so this trace alone can double the inductance between the capacitor and ${w.ic}, and it stops supplying fast current edges. Put the vias at the pads, or in them (TI's PDN guide), with short wide traces.${b.stackupFrom === 'assumed' ? ' The file has no stackup of its own, so the height to the plane is assumed.' : ''}`,
      nets: [w.net], layer: w.layer, at: w.at,
    });
  }
  return out;
}

/**
 * The supply rails of a BGA (100 balls or more), each spread as a plane or pour under the part: how far its
 * copper is from the nearest ground plane. Plane-pair spreading inductance is μ0·h per square (TI's PDN
 * guide puts power planes right next to ground for this; Intel's guide gives the same form): a rail 1 mm
 * from its ground has ten times the inductance of one 0.1 mm away, and it is the path every capacitor feeds
 * the ball field through. A rail spread over no copper at all, only traces, is worse still.
 */
export function railPlanes(b: Board): Finding[] {
  const out: Finding[] = [];
  const { planeNet } = boardLayers(b);
  const fc = facesOf(b);
  const groundPlanes = Object.entries(planeNet).filter(([, n]) => GND.test(base(n))).map(([l]) => l);
  // Ground pours count too where they cover the rail's area on the next layer.
  const gndPolys = (l: string) => b.zones.filter((z) => z.layer === l && GND.test(base(z.net))).flatMap((z) => z.polys);
  const bga = b.parts.filter((p) => /^(U|IC)\d+/.test(p.ref) && p.pads.length >= 100 && median(p.pads.map((q) => Math.max(q.w, q.h))) <= 0.8);
  for (const u of bga) {
    const byNet = new Map<string, Pt[]>();
    for (const q of u.pads) if (q.net && isPower(base(q.net)) && !GND.test(base(q.net))) byNet.set(q.net, [...(byNet.get(q.net) ?? []), q.at]);
    for (const [net, pins] of byNet) {
      if (pins.length < 4) continue;
      const cx = pins.reduce((s, q) => s + q.x, 0) / pins.length, cy = pins.reduce((s, q) => s + q.y, 0) / pins.length;
      // The layers whose copper of this net spreads under the part: under a quarter of its balls or more (a rail
      // split across the ball field, like a transceiver supply on two sides of the part, still counts).
      const layersWith = b.copper.filter((l) => b.zones.some((z) => z.net === net && z.layer === l && (pins.filter((q) => z.polys.some((p) => inPolyFast(q, p))).length * 4 >= pins.length || z.polys.some((p) => inPolyFast({ x: cx, y: cy }, p)))));
      if (!layersWith.length) {
        if (pins.length >= 8) out.push({ rule: 'pdn', severity: b.stackupFrom === 'assumed' ? 'info' : 'warn', title: `${u.ref} ${base(net)}: ${pins.length} balls fed by traces, no plane or pour`, detail: `${base(net)} reaches its ${pins.length} balls on ${u.ref} (${u.value}) only through traces: no copper area of the rail spreads under the part. Traces are far more inductive than a plane or pour, and every capacitor then feeds the balls through them. Give the rail a pour under the part, on a layer right next to a ground plane.`, nets: [net], at: { x: cx, y: cy } });
        continue;
      }
      let best = Infinity, bestL = '', bestG = '';
      for (const l of layersWith) {
        if (!fc[l]) continue;
        for (const g of b.copper) {
          if (g === l || !fc[g]) continue;
          const isPlane = groundPlanes.includes(g) || gndPolys(g).some((p) => inPolyFast({ x: cx, y: cy }, p));
          if (!isPlane) continue;
          const h = Math.min(Math.abs(fc[g].top - fc[l].bottom), Math.abs(fc[l].top - fc[g].bottom));
          if (h < best) { best = h; bestL = l; bestG = g; }
        }
      }
      // Across a 4-layer board's core (about 1 mm and more), not a prepreg: the case that needs a different stackup.
      if (!isFinite(best) || best <= 1) continue;
      out.push({
        rule: 'pdn', severity: b.stackupFrom === 'assumed' ? 'info' : 'warn',
        title: `${u.ref} ${base(net)}: its copper is ${best.toFixed(2)} mm from the nearest ground`,
        detail: `${base(net)} spreads under ${u.ref} (${u.value}) on ${layersWith.join(' and ')}; the nearest ground, ${bestG}, is ${best.toFixed(2)} mm from ${bestL}. The rail and its ground form a plane pair whose spreading inductance is μ0·h, ${(1.2566 * best).toFixed(1)} nH per square here against about 0.1 to 0.2 nH for a rail on the layer right next to its ground, and every capacitor feeds the balls through it. Move the rail next to a ground plane: on four layers that usually means six, or a ground pour right beside it.${b.stackupFrom === 'assumed' ? ' The file has no stackup of its own, so the spacing is assumed.' : ''}`,
        nets: [net], layer: bestL, at: { x: cx, y: cy },
      });
    }
  }
  return out;
}

// ---------- rule 11: ESD protection placement ----------

/** ESD and TVS protection parts, by reference, footprint and value. */
const TVS_PART = /ESD|TVS|TPD\d|PESD|USBLC|RCLAMP|SP0[0-9]|SP3\d{3}|PRTR|IP4\d{3}|SRV05|NUP\d|ECMF|ESDA|PUSB|SM712|SMAJ|SMBJ|SMF\d|LXES|AZ\d{4}|D3V3|TVS\d|ESD\d|CDSOD|PGB\d|ULC\d|SZESD|SEMTECH(?!.*(SX|LR|LLCC)1)/i;

/**
 * Protection diodes on lines that leave the board. TI's ESD layout guide (SLVA680): place the TVS as near
 * to the connector as design rules allow, keep the protected IC much farther from the TVS than the TVS is
 * from the connector, and minimise the inductance from the TVS to ground, since an IEC 61000-4-2 8 kV
 * strike rises at about 30 A in 0.8 ns and every nanohenry then adds V = L·di/dt, some 37 V, on top of the
 * diode's clamp. Distances are along the copper, across series parts; the ground path is the trace from the
 * diode's ground pin to its via, solved with the trace model.
 */
export function esdPlacement(b: Board): Finding[] {
  const out: Finding[] = [];
  const tvs = b.parts.filter((p) => (/^(D|U|TVS|ESD|IC|Z)\d/i.test(p.ref)) && TVS_PART.test(`${p.lib} ${p.value}`) && p.pads.some((q) => GND.test(base(q.net))));
  if (!tvs.length) return out;
  const inductance = lineInductance(b);
  const quiet = (n: string) => GND.test(base(n)) || isPower(base(n));
  for (const d of tvs) {
    // A supply on the array's VBUS pin (DS1_VBUS, CONTROL_5V, V_OUT) is held by its capacitors: where the strike goes is set by the signal lines.
    const supply = (n: string) => (railVolts(n) ?? 0) !== 0 || /(^|_)(VBUS|V_?OUT|V_?IN|VREF|VCC|VDD|VBATT?)(_|\d|$)/.test(base(n));
    const lines = [...new Set(d.pads.map((q) => q.net).filter((n) => n && !quiet(n) && !supply(n)))];
    let worstPlace: { net: string; conn: number; ic: number; cref: string; iref: string } | null = null;
    let near: { net: string; d: number; ref: string } | null = null, chip: { d: number; ref: string } | null = null, both = false;
    for (const net of lines) {
      // This net's own route, every part on it an end (the diode included, which the bus-length walk skips).
      const map = laneLengths(b, net, quiet, true);
      let conn = Infinity, cref = '', ic = Infinity, iref = '';
      for (const [k, v] of map) {
        const [a, c] = k.split('|');
        if (a !== d.ref && c !== d.ref) continue;
        const other = b.parts.find((p) => p.ref === (a === d.ref ? c : a));
        if (!other) continue;
        if (isConnector(other) && v < conn) { conn = v; cref = other.ref; }
        else if (/^(U|IC)\d/i.test(other.ref) && !TVS_PART.test(`${other.lib} ${other.value}`) && v < ic) { ic = v; iref = other.ref; }
      }
      if (isFinite(conn) && !isFinite(ic) && (!near || conn < near.d)) near = { net, d: conn, ref: cref };
      if (!isFinite(conn) && isFinite(ic) && (!chip || ic < chip.d)) chip = { d: ic, ref: iref };
      if (!isFinite(conn) || !isFinite(ic)) continue;
      both = true;
      // Clearly nearer the IC: over twice as far from the connector, and 10 mm or more from it. (On Ethernet the
      // diode often sits on the PHY side of the magnetics, about midway: that is left alone.)
      if (conn > 2 * ic && conn >= 10 && (!worstPlace || conn - ic > worstPlace.conn - worstPlace.ic)) worstPlace = { net, conn, ic, cref, iref };
    }
    // An array the lines run through (a USBLC6 with the connector on one side and the chip on the other) has them on two nets.
    if (!both && near && chip && near.d > 2 * chip.d && near.d >= 12) worstPlace = { net: near.net, conn: near.d, ic: chip.d, cref: near.ref, iref: chip.ref };
    if (worstPlace) out.push({
      rule: 'esd', severity: 'warn',
      title: `${d.ref}: ${worstPlace.conn.toFixed(0)} mm from ${worstPlace.cref}, ${worstPlace.ic.toFixed(0)} mm from ${worstPlace.iref}`,
      detail: `On ${base(worstPlace.net)} the protection diode ${d.ref} (${d.value}) is closer to the part it protects, ${worstPlace.iref}, than to the connector the strike comes in on, ${worstPlace.cref}. The strike then reaches ${worstPlace.iref} through a shorter path than through ${d.ref}, and the long trace to the connector radiates onto its neighbours. TI's ESD layout guide: place the TVS as near the connector as design rules allow, with the protected IC much farther from it.`,
      nets: [worstPlace.net], at: d.pads[0].at,
    });
    // The ground path. A power TVS (SMBJ, P6KE) is there for load dumps and surges, which rise over microseconds: a nanohenry adds nothing to those.
    const surge = /SM[ABCDF]J\d|SM[ABC]F?\d|P[46]KE|1\.5KE|SMDJ|SM8S|SM[56]S/i.test(d.value);
    const layer = d.side === 'B' ? b.copper[b.copper.length - 1] : b.copper[0];
    let gw: { nh: number; d: number; w: number; at: Pt } | null = null;
    for (const pad of d.pads.filter((q) => GND.test(base(q.net)))) {
      const r = padRoute(b, layer, pad);
      if (!r || r.d < 0.3) continue;
      const l = inductance(layer, r.w);
      if (!isFinite(l)) continue;
      if (!gw || l * r.d > gw.nh) gw = { nh: l * r.d, d: r.d, w: r.w, at: pad.at };
    }
    if (gw && gw.nh >= 1) out.push({
      rule: 'esd', severity: b.stackupFrom === 'assumed' || surge ? 'info' : 'warn',
      title: `${d.ref}: ${gw.d.toFixed(1)} mm of trace to its ground via (+${gw.nh.toFixed(1)} nH)`,
      detail: `${d.ref} (${d.value}) reaches ground through ${gw.d.toFixed(1)} mm of ${gw.w.toFixed(2)} mm trace on ${layer}, about ${gw.nh.toFixed(1)} nH. An IEC 61000-4-2 8 kV strike rises at about 30 A in 0.8 ns (TI), so that inductance adds about ${(gw.nh * 37.5).toFixed(0)} V to the diode's clamp voltage at the protected pin. Put a ground via at the diode's ground pad, or in it.${b.stackupFrom === 'assumed' ? ' The file has no stackup of its own, so the height to the plane is assumed.' : ''}`,
      nets: [], layer, at: gw.at,
    });
  }
  return out;
}

// ---------- rule 12: thermal vias under exposed pads ----------

/**
 * Parts with an exposed (thermal) pad: a pad at least four times the median pad of the part and 2 mm² or
 * more. TI's QFN/SON attachment note (SLUA271) puts thermal vias on a pitch of about 1.0 mm with 0.3 mm
 * drills, so the pad holds about one via per square millimetre. A check when a power part (regulator,
 * driver, amplifier) has fewer than half of that; a note when another part's pad of 4 mm² or more has none.
 */
export function thermalVias(b: Board): Finding[] {
  const out: Finding[] = [];
  const hot = /REG|LDO|BUCK|BOOST|DC-?DC|TPS[2567]\d|TLV7|LT[CM]?\d{4}|MP[1-9]\d{3}|AP\d{4}|RT\d{4}|SY8\d|LM[235]\d{3}|SIC\d|TX41\d\d|DRV\d|DRIVER|TPA\d|PAM\d|MAX98|TMC\d|A49\d{2}|\bL6\d{3}|MOSFET|FET|BRIDGE|CHARG|BQ\d|IP5\d{3}|TP4056|EFUSE|HOT.?SWAP/i;
  const onInductor = new Set(b.parts.filter((p) => /^L\d+/.test(p.ref)).flatMap((p) => p.pads.map((q) => q.net)));
  const notPart = /CONN|SOCKET|HEADER|SODIMM|DIMM|USB|MICRO.?SD|SD.?CARD|SIM|HDMI|RJ45|JACK|MODULE|WROOM|WROVER|SHIELD|Bus_/i;
  for (const p of b.parts) {
    if (p.pads.length < 3 || !/^(U|IC|Q|VR|PS)\d/i.test(p.ref) || notPart.test(`${p.lib} ${p.value}`)) continue;
    // Pads of one number make one pad (an exposed pad drawn as several pieces).
    const byNum = new Map<string, Pad[]>();
    // Copper pads only: paste apertures (no number, no copper) are not pads.
    for (const q of p.pads) if (q.num && q.layers.some((l) => l.endsWith('.Cu'))) byNum.set(q.num, [...(byNum.get(q.num) ?? []), q]);
    const groups = [...byNum.values()];
    const areas = groups.map((g) => g.reduce((s, q) => s + q.w * q.h, 0));
    const med = median(areas);
    let ep: Pad[] | undefined, epArea = 0;
    groups.forEach((g, i) => { if (areas[i] > epArea) { epArea = areas[i]; ep = g; } });
    if (!ep || epArea < 2 || epArea < 4 * med || byNum.size < 3) continue;
    const net = ep[0].net;
    // Left unconnected: on a part that makes heat (a regulator, driver, amplifier), or one whose symbol names
    // the pad as ground (GND, VSS), that is the heat path and often the ground lost. Elsewhere it may
    // be mechanical.
    if (!net || /^unconnected-/i.test(net)) {
      // Named as ground (not just EP or PAD: on flash, logic and level shifters the pad is often optional).
      const named = ep.some((q) => /^(GND|VSS|PGND|AGND|DGND)(_?\d+)?$/i.test((q.fn ?? '').replace(/_\d+$/, '')));
      if (named || hot.test(p.value)) out.push({ rule: 'thermal', severity: 'warn', title: `${p.ref} (${p.value}): exposed pad not connected`, detail: `The large pad under ${p.ref}${named ? `, ${ep[0].fn?.replace(/_\d+$/, '')} in its symbol,` : ''} is on no net, so it goes nowhere on the board. For most packages with one it is the main path for heat${named ? ' and a ground connection' : ''}: left open, the chip runs hot or misbehaves. Connect it (in the schematic, to the net its datasheet gives, usually ground) with vias under it into the plane, unless the datasheet says to leave it floating.`, nets: [], at: ep[0].at });
      continue;
    }
    const x0 = Math.min(...ep.map((q) => q.at.x - q.w / 2)), x1 = Math.max(...ep.map((q) => q.at.x + q.w / 2));
    const y0 = Math.min(...ep.map((q) => q.at.y - q.h / 2)), y1 = Math.max(...ep.map((q) => q.at.y + q.h / 2));
    // One pad in pieces covers its outline; pins of one number spread round a package (a hot-rod QFN's
    // ground pins) do not, and are not an exposed pad.
    if ((x1 - x0) * (y1 - y0) > 2.5 * epArea) continue;
    const under = b.vias.filter((v) => v.at.x > x0 && v.at.x < x1 && v.at.y > y0 && v.at.y < y1 && (v.net === net || !v.net)).length
      // Through-hole pads of the footprint inside the exposed pad are thermal vias too: those of the pad's own
      // number (KiCad's ThermalVias footprints), and those numbered apart on the pad's net (vendor footprints
      // number them 22, 23 ... after the exposed pad's 21).
      + p.pads.filter((q) => (q.layers.includes('*.Cu') || q.drill !== undefined) && q.w * q.h < 1
        && (q.num === ep![0].num || (q.net === net && q.at.x > x0 && q.at.x < x1 && q.at.y > y0 && q.at.y < y1))).length;
    // A pad in a pour of its net on its layer also sheds heat through the pour to the vias around it,
    // within 2 mm of the pad: they count at half weight (TI: vias under the pad do most of the work).
    const layer = p.side === 'B' ? b.copper[b.copper.length - 1] : b.copper[0];
    const inPour = b.zones.some((z) => z.net === net && z.layer === layer && z.polys.some((poly) => inPolyFast({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, poly)));
    const around = inPour ? b.vias.filter((v) => v.net === net && v.at.x > x0 - 2 && v.at.x < x1 + 2 && v.at.y > y0 - 2 && v.at.y < y1 + 2 && !(v.at.x > x0 && v.at.x < x1 && v.at.y > y0 && v.at.y < y1)).length : 0;
    const have = under + around / 2;
    // TI's array is about one via per square millimetre of pad; datasheet arrays rarely go past 4 × 4.
    const want = Math.min(16, Math.max(1, Math.floor(x1 - x0) * Math.floor(y1 - y0)));
    // A power part by its name, or a switching regulator by a switch node (SW, LX, PHASE) on an inductor.
    // A radio's or a microcontroller's small internal converter, a headphone amplifier or a battery monitor makes little heat. A transistor
    // makes it where it switches, on an inductor or a motor phase: as a reverse-battery diode or a load switch it only carries current.
    const cool = /RP2(040|35\d)|SX12\d\d|LR11\d\d|LLCC68|STM32|NRF5|CC1[23]\d\d|CC26\d\d|TPS6390\d|TPS6303\d|TPS6274\d|TPA613\d|BQ769\d\d/i.test(p.value)
      || (/^Q\d/i.test(p.ref) && !p.pads.some((q) => q.net && (onInductor.has(q.net) || /(^|[-_/(])(SW|LX|PH|PHASE|MOT(OR)?|HB)(_?[A-Z0-9])?([-_)]|$)/i.test(base(q.net)))));
    const power = !cool && (hot.test(`${p.value} ${p.lib}`) || p.pads.some((q) => q.net && onInductor.has(q.net) && /(^|[-_(])(SW|LX|PHASE)\d?([-_)]|$)/i.test(base(q.net))));
    // Its own layer's copper takes the heat too when there is enough of it: a tab package's datasheet counts on 3 cm² or more.
    const pool = Math.max(0, ...b.zones.filter((z) => z.net === net && z.layer === layer).flatMap((z) => z.polys.filter((poly) => inPolyFast({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, poly)).map((poly) => Math.abs(polyArea(poly)))));
    const spread = pool >= (/TO-?2(52|63|20|68)|D2?PAK|SOT-?(223|89|127P706)/i.test(p.lib) ? 300 : 1000);
    const size = `${(x1 - x0).toFixed(1)} × ${(y1 - y0).toFixed(1)} mm`;
    const at = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    if (power && have < want / 2) out.push({
      rule: 'thermal', severity: spread ? 'info' : 'warn',
      title: `${p.ref}: ${under} ${under === 1 ? 'via' : 'vias'} under its ${size} exposed pad`,
      detail: `${p.ref} (${p.value}) sheds its heat through its exposed pad, and the pad reaches the inner and bottom copper only through vias. TI's QFN/SON attachment note puts thermal vias on a pitch of about 1.0 mm with 0.3 mm drills: about ${want} here${around ? `; the ${around} vias in the pour around the pad count for half` : ''}. ${spread ? `The ${pool.toFixed(0)} mm² of copper around it on its own layer takes much of the heat; vias to the other side take more.` : "With fewer the part runs hotter than its datasheet's thermal resistance, which assumes the full array."}`,
      nets: [net], layer, at,
    });
    else if (!power && under === 0 && !around && epArea >= 4) out.push({
      rule: 'thermal', severity: 'info',
      title: `${p.ref}: no vias under its ${size} exposed pad`,
      detail: `${p.ref} (${p.value}) has an exposed pad with no via to the copper below, and none in a pour around it. If the part dissipates more than a little, give it the via array its datasheet shows (TI's QFN/SON note: about 1.0 mm pitch, 0.3 mm drills).`,
      nets: [net], layer, at,
    });
  }
  return out;
}

// ---------- rule 13: DDR length matching ----------

/** A DDR signal's role from its name: data bit, mask, address/command/control, or not one of these. */
export function ddrRole(n: string): { kind: 'dq' | 'dm' | 'ca'; i: number } | null {
  const s = base(n).toUpperCase().replace(/^(DDR\d?|LPDDR\d?|MEM|DRAM|SDRAM|M\d?)_?/, '');
  let m = s.match(/(?:^|_)DQ_?(\d+)$/) ?? s.match(/(?:^|_)D(\d+)$/);
  if (m && !/DQS/.test(s)) return { kind: 'dq', i: Number(m[1]) };
  m = s.match(/(?:^|_)(?:DM|DQM|DMI|DBI)_?(\d*)[LU]?$/);
  if (m) return { kind: 'dm', i: m[1] ? Number(m[1]) : /U$/.test(s) ? 1 : 0 };
  if (/(?:^|_)(A\d+|BA\d|BG\d|CA\d+|CS\d?(_?N)?|CS_?N\d?|RAS(_?N)?|CAS(_?N)?|WE(_?N)?|CKE\d?|ODT\d?|ACT(_?N)?|PAR(ITY)?)$/.test(s)) return { kind: 'ca', i: 0 };
  return null;
}

/**
 * DDR delay matching, in time: each byte lane's DQ and DM against its DQS, and each address, command and
 * control line against CK, at every memory chip. Delays are the routed length (via barrels included) times
 * √εeff / c for the layer it is on, from the trace model (Intel and TI both ask for matching in time, not
 * length). Limits differ widely between controllers (Intel's DDR4 guide: DQ to DQS within ±3.5 ps and
 * address to CK within ±20 ps; Micron and Intel for DDR3: DQ to DQS within 20 ps; AMD's Versal, with
 * per-bit deskew: ±100 ps), so a check is over 20 ps and a fix over 100 ps, past what any of them allows.
 */
export function ddrMatching(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  const dram = b.parts.filter((p) => p.pads.length >= 60 && !/^(J|P|CN|X|CON)\d/i.test(p.ref) && !/DIMM|SOCKET|Bus_|CONN/i.test(p.lib)
    && /DDR[34]|LPDDR|SDRAM|MT4[01]K|MT40A|MT53|AS4C\d+M\d+D[34]|K4[AB]\d|H5(TQ|AN)|NT5(CC|AD)|IS4[36](TR|QR)|W63|W97/i.test(`${p.lib} ${p.value}`));
  if (!dram.length) return out;
  const { layers } = boardLayers(b);
  const quiet = (n: string) => GND.test(base(n)) || isPower(base(n));
  // √εeff per layer, from the trace model at the median width of the layer's DDR traces.
  const eeffOn = new Map<string, number>();
  const eeff = (layer: string, w: number) => {
    if (eeffOn.has(layer)) return eeffOn.get(layer)!;
    const id = layers.findIndex((l) => l.name === layer);
    const stack = id >= 0 ? traceStackIn(layers, id) : null;
    let e = 3.6;
    if (stack) { try { e = solveTraceStack({ stack, w: w * 1e-3, t: layers[id].t }).eeff; } catch { /* keep the guess */ } }
    eeffOn.set(layer, e);
    return e;
  };
  // ps per mm for a net: its tracks' layers weighted by length.
  const psPerMm = (net: string) => {
    const tr = b.tracks.filter((t) => t.net === net);
    const L = tr.reduce((s, t) => s + trackLength(t), 0);
    if (!L) return Math.sqrt(3.6) / C0 * 1e9;
    return tr.reduce((s, t) => s + trackLength(t) * Math.sqrt(eeff(t.layer, t.w)), 0) / L / C0 * 1e9;
  };
  const isCtl = (r: string) => { const p = b.parts.find((x) => x.ref === r); return !!p && /^(U|IC)\d/i.test(r) && !dram.includes(p) && p.pads.length >= 60; };
  // The delay of a net from the controller to one memory chip (ps), and the controller's reference.
  const delayTo = (net: string, chip: string) => {
    const m = laneLengths(b, net, quiet);
    let best = Infinity;
    for (const [k, v] of m) { const [a, c] = k.split('|'); if ((a === chip && isCtl(c)) || (c === chip && isCtl(a))) best = Math.min(best, v); }
    return isFinite(best) ? best * psPerMm(net) : NaN;
  };
  const pairs = intent.pairs.filter((x) => x.role.kind === 'ddr' || /DQS|CK|CLK/i.test(base(x.p)));
  for (const u of dram) {
    const sig = [...new Set(u.pads.map((q) => q.net))].filter((n) => n && u.pads.filter((q) => q.net === n).length === 1);
    const dqs = pairs.filter((x) => /DQS/i.test(base(x.p)) && u.pads.some((q) => q.net === x.p)).sort((x, y) => base(x.p).localeCompare(base(y.p), undefined, { numeric: true }));
    const ck = pairs.find((x) => /(^|_)(CK|CLK)(_?T|0|_?P)?([^A-Z]|$)/i.test(base(x.p)) && !/DQS/i.test(base(x.p)) && u.pads.some((q) => q.net === x.p));
    const roles = sig.map((n) => ({ n, r: ddrRole(n) })).filter((x) => x.r) as { n: string; r: { kind: 'dq' | 'dm' | 'ca'; i: number } }[];
    // Byte lanes: the chip's DQs in groups of eight by bit number, matched in order to its DQS pairs.
    const dq = roles.filter((x) => x.r.kind === 'dq').sort((x, y) => x.r.i - y.r.i);
    const groups = new Map<number, string[]>();
    for (const x of dq) groups.set(Math.floor(x.r.i / 8), [...(groups.get(Math.floor(x.r.i / 8)) ?? []), x.n]);
    const lanes = [...groups.entries()].sort((x, y) => x[0] - y[0]);
    const dms = roles.filter((x) => x.r.kind === 'dm').sort((x, y) => base(x.n).localeCompare(base(y.n), undefined, { numeric: true }));
    if (lanes.length && lanes.length === dqs.length) {
      lanes.forEach(([k, nets], i) => {
        const s = dqs[i];
        const ds = delayTo(s.p, u.ref);
        if (!isFinite(ds)) return;
        const members = [...nets, ...(dms[i] ? [dms[i].n] : [])];
        let worst = 0, wn = '';
        for (const n of members) { const d = delayTo(n, u.ref); if (isFinite(d) && Math.abs(d - ds) > Math.abs(worst)) { worst = d - ds; wn = n; } }
        if (!wn) return;
        const sev: Severity = Math.abs(worst) > 100 ? 'fail' : Math.abs(worst) > 20 ? 'warn' : 'pass';
        out.push({
          rule: 'ddr', severity: sev,
          title: `${u.ref} byte ${k}: ${base(wn)} ${worst >= 0 ? '+' : ''}${worst.toFixed(0)} ps from ${base(s.p).replace(/_?(P|T|\+)$/, '')}`,
          detail: `The worst of ${members.length} data and mask lines in the byte against its strobe, in time (√εeff of each layer from its stackup, via barrels included): ${(worst / psPerMm(wn)).toFixed(1)} mm of difference. ${sev === 'pass' ? 'Within 20 ps (Micron and Intel for DDR3).' : sev === 'warn' ? 'Over 20 ps, the DDR3 limit from Micron and Intel.' : 'Over 100 ps, past even a controller with per-bit deskew (AMD Versal: ±100 ps).'} Controllers differ a lot: Intel's DDR4 guide asks for ±3.5 ps and TI's AM62x for 2 ps, so match to your controller's own guide.`,
          nets: [wn, s.p, s.n], at: u.pads.find((q) => q.net === wn)?.at,
        });
      });
    }
    // Address, command and control against CK at this chip.
    if (ck) {
      const dc = delayTo(ck.p, u.ref);
      if (isFinite(dc)) {
        let worst = 0, wn = '', n = 0;
        for (const x of roles.filter((y) => y.r.kind === 'ca')) { const d = delayTo(x.n, u.ref); if (!isFinite(d)) continue; n++; if (Math.abs(d - dc) > Math.abs(worst)) { worst = d - dc; wn = x.n; } }
        if (wn) {
          const sev: Severity = Math.abs(worst) > 100 ? 'fail' : Math.abs(worst) > 20 ? 'warn' : 'pass';
          out.push({
            rule: 'ddr', severity: sev,
            title: `${u.ref} address/command: ${base(wn)} ${worst >= 0 ? '+' : ''}${worst.toFixed(0)} ps from ${base(ck.p).replace(/_?(P|T|\+)$/, '')}`,
            detail: `The worst of ${n} address, command and control lines against the clock at ${u.ref}, from the controller, in time: ${(worst / psPerMm(wn)).toFixed(1)} mm of difference. ${sev === 'pass' ? 'Within ±20 ps (Intel\'s DDR3 and DDR4 guides).' : `Over ${sev === 'fail' ? '100' : '20'} ps; Intel's DDR3 and DDR4 guides ask for ±20 ps to each chip.`} Your controller's guide may be tighter (TI's AM62x: 3 ps).`,
            nets: [wn, ck.p, ck.n], at: u.pads.find((q) => q.net === wn)?.at,
          });
        }
      }
    }
  }
  return out;
}

// ---------- rule 7: length matching inside a pair ----------

/** A track's length (mm): straight, or along the arc through its mid point. */
export function trackLength(t: Track): number {
  if (!t.mid) return len(t);
  const { a, mid: m, b } = t;
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-12) return len(t);
  const ux = ((a.x ** 2 + a.y ** 2) * (m.y - b.y) + (m.x ** 2 + m.y ** 2) * (b.y - a.y) + (b.x ** 2 + b.y ** 2) * (a.y - m.y)) / d;
  const uy = ((a.x ** 2 + a.y ** 2) * (b.x - m.x) + (m.x ** 2 + m.y ** 2) * (a.x - b.x) + (b.x ** 2 + b.y ** 2) * (m.x - a.x)) / d;
  const r = Math.hypot(a.x - ux, a.y - uy);
  const ang = (q: Pt) => Math.atan2(q.y - uy, q.x - ux);
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  // The sweep from a to b that passes through the mid point.
  const ab = norm(ang(b) - ang(a)), am = norm(ang(m) - ang(a));
  return r * (am <= ab ? ab : 2 * Math.PI - ab);
}

/** Largest length difference between the halves of a pair (mm), and where the limit comes from. */
const SKEW: Partial<Record<DiffPair['role']['kind'], { mm: number; from: string }>> = {
  usb2: { mm: 1.27, from: "TI's layout guideline of 50 mil" },
  usb3: { mm: 0.127, from: "TI's layout guideline of 5 mil" },
  pcie: { mm: 0.127, from: "TI's layout guideline of 5 mil" },
  sata: { mm: 0.127, from: "TI's layout guideline of 5 mil" },
  hdmi: { mm: 0.127, from: "TI's layout guideline of 5 mil" },
  dp: { mm: 0.127, from: "TI's layout guideline of 5 mil" },
  ethernet: { mm: 1.27, from: 'the usual 50 mil of Ethernet PHY layout guides' },
  lvds: { mm: 0.254, from: 'the usual 10 mil of LVDS layout guides' },
  mipi: { mm: 0.254, from: 'the usual 10 mil of MIPI layout guides' },
};

/**
 * The two halves of each pair, routed length against routed length. A difference turns part of the
 * signal into common mode, which radiates and eats eye margin. Check: over the interface's layout-guide
 * limit; fix: over ten times it. Net by net, so a pair split by AC coupling capacitors is matched on each
 * side, as layout guides ask: a net's track length plus its via barrels, or for branched halves their
 * paths between the same two parts, so the branches are left out.
 */
export function pairLength(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  const diel = b.stackup.filter((l) => l.kind === 'dielectric');
  const er = diel.reduce((s, l) => s + l.er * l.t, 0) / Math.max(diel.reduce((s, l) => s + l.t, 0), 1e-12) || 4.2;
  const psPerMm = Math.sqrt(er * 0.85) / 0.2998; // about: between microstrip and stripline
  const total = (net: string) => b.tracks.filter((t) => t.net === net).reduce((s, t) => s + trackLength(t), 0);
  const quiet = (n: string) => !n || GND.test(base(n)) || isPower(base(n));
  // The net's main route: the longest pad-to-pad path along its copper (vias included), so branches to
  // a second connector pin or an unfitted resistor and dangling stubs are left out. A net that never
  // joins two of its pads by copper falls back to its total track length.
  const padCount = new Map<string, number>();
  for (const p of b.parts) for (const q of p.pads) if (q.net) padCount.set(q.net, (padCount.get(q.net) ?? 0) + 1);
  // Both halves' lengths: a net with two pads is one route, its track length. When a half is branched
  // (a second connector pin, an unfitted resistor, a test pad), both are measured along their copper
  // between the same two parts, the pair the halves run furthest between; if they share no such pair of
  // parts, or the path search misses a joint, the track lengths again.
  // A via's barrel between the layers the net uses on it is length too (TI: count the vias, and give both
  // halves the same number).
  const fcs = facesOf(b);
  const zMid = (l: string) => { const f = fcs[l]; return f ? (f.top + f.bottom) / 2 : 0; };
  const barrels = (net: string) => b.vias.filter((v) => v.net === net).reduce((m, v) => { const ls = viaLayers(b, v); return m + (ls.length >= 2 ? Math.abs(zMid(ls[ls.length - 1]) - zMid(ls[0])) : 0); }, 0);
  const halves = (p: DiffPair): [number, number, string?] => {
    const tp = total(p.p) + barrels(p.p), tn = total(p.n) + barrels(p.n);
    // Two pads each: one route, its copper. (The path search can cut across a tight serpentine.)
    if ((padCount.get(p.p) ?? 0) <= 2 && (padCount.get(p.n) ?? 0) <= 2) return [tp, tn];
    const ends = [...oneSocket(laneLengths(b, p.p, quiet, true), laneLengths(b, p.n, quiet, true)).values()];
    if (!ends.length) return [tp, tn];
    const { lp, ln, how } = ends.sort((x, y) => y.lp + y.ln - x.lp - x.ln)[0]!;
    return lp >= 0.5 * tp && ln >= 0.5 * tn ? [lp, ln, how] : [tp, tn];
  };
  for (const p of intent.pairs) {
    const lim = SKEW[p.role.kind];
    if (!lim) continue;
    const [lp, ln, how = ''] = halves(p);
    // A segment of a few millimetres (connector to ESD part, a capacitor's pads) is matched along the
    // whole path, not on its own: its pin-offset difference says nothing.
    if (lp < 5 || ln < 5) continue;
    const d = Math.abs(lp - ln), longer = lp > ln ? p.p : p.n;
    // Over the guide's limit is worth fixing; it breaks a link only once the skew is a real share of a bit
    // (5% of the unit interval) as well: 3 mm on a 1 Gb/s LVDS lane is 20 ps of a 1000 ps bit.
    const ps = d * psPerMm, ui = 1e12 / p.role.rate;
    // Over the guide by a sliver of a bit (under 1.5% of the unit interval: 1.7 mm on 1 Gb/s Ethernet, 4 mm on USB
    // 2.0) moves the eye by nothing measurable: a note, not a check. The guides' 5 and 50 mil are margins.
    const slight = d > lim.mm && ps < 0.015 * ui;
    const sev: Severity = d > 10 * lim.mm && ps > 0.05 * ui ? 'fail' : d > lim.mm ? (fullSpeed(p.role) || slight ? 'info' : 'warn') : 'pass';
    const mm = (x: number) => (x < 1 ? x.toFixed(3) : x.toFixed(2));
    out.push({
      rule: 'length', severity: sev,
      title: sev === 'pass' ? `${p.name}: halves matched within ${mm(d)} mm` : `${p.name}: halves differ by ${mm(d)} mm`,
      detail: `${base(p.p)} runs ${lp.toFixed(2)} mm and ${base(p.n)} ${ln.toFixed(2)} mm${how}, ${mm(d)} mm apart (about ${ps.toFixed(1)} ps). The limit for ${fullSpeed(p.role) ? 'USB 2.0 high speed' : p.role.label} is ${mm(lim.mm)} mm, from ${lim.from}.${sev === 'info' && fullSpeed(p.role) ? FS_NOTE : sev === 'info' ? ` That is ${(100 * ps / ui).toFixed(1)}% of a ${ui < 1000 ? ui.toFixed(0) : (ui / 1000).toFixed(2) + ' ns'}${ui < 1000 ? ' ps' : ''} bit at ${p.role.label}${/speed$/.test(p.role.label) ? '' : ' speeds'}, too little to move the eye: match it if it is easy, but it will not stop the link.` : sev === 'pass' ? '' : ` Lengthen ${base(longer === p.p ? p.n : p.p)} with a small serpentine near the end where the two halves part, so the difference does not travel along the pair.`}`,
      nets: [p.p, p.n],
    });
  }
  return out;
}

// ---------- rule 8: lane-to-lane skew inside a bus ----------

/**
 * Both halves of a pair between every two parts, with the two rows of a USB-C socket (ends J4.A and J4.B of laneLengths) as one
 * end. The link from row to row adds to one half with the plug one way up and to the other half with it turned, and no
 * serpentine takes both away: the mean of the rows is the difference one can. A link of 20 mm is no hop between two
 * pads, though: then the worse way up counts. Where a row is found on one half only, the nearest row of each half.
 */
function oneSocket(mp: Map<string, number>, mn: Map<string, number>): Map<string, { lp: number; ln: number; how: string }> {
  const out = new Map<string, { lp: number; ln: number; how: string }>();
  const whole = (k: string) => k.replace(/\.[AB](?=\||$)/, ''), of = (m: Map<string, number>, w: string) => [...m].filter(([k]) => whole(k) === w);
  for (const w of new Set([...mp.keys()].map(whole))) {
    const ps = of(mp, w), ns = of(mn, w);
    if (!ns.length) continue;
    const rows = ps.filter(([k]) => mn.has(k)).map(([k, lp]) => ({ lp, ln: mn.get(k)! }));
    if (rows.length < 2) { out.set(w, { lp: Math.min(...ps.map(([, v]) => v)), ln: Math.min(...ns.map(([, v]) => v)), how: '' }); continue; }
    const [x, y] = rows.sort((r, q) => Math.abs(q.lp - q.ln) - Math.abs(r.lp - r.ln)) as [{ lp: number; ln: number }, { lp: number; ln: number }];
    out.set(w, Math.abs(x.lp - x.ln - y.lp + y.ln) > 20 ? { ...x, how: ' with the plug the worse way up' } : { lp: (x.lp + y.lp) / 2, ln: (x.ln + y.ln) / 2, how: " (the mean of the socket's two rows)" });
  }
  return out;
}

/** Series parts a lane passes through: resistors, AC capacitors, ferrites, chokes, and arrays of them. */
const SERIES = /^(R|RN|RA|RP|C|CN|L|FB|FL|CMC)\d/i;
/** Parts on a lane that are not where it starts or ends: ESD and TVS diodes, test points. */
const SIDE = (p: Part) => /^(D|TVS|ESD|TP)\d/i.test(p.ref) || /ESD|TVS|TPD\d/i.test(`${p.lib} ${p.value}`);
const polarity = (n: string) => (/(_?P|\+|_?p)$/.test(base(n)) ? 'p' : /(_?N|-|_?n)$/.test(base(n)) ? 'n' : '');

/**
 * Route length (mm) of one half of a lane between every two parts it joins, following it through series
 * parts (0 Ω links, AC capacitors, ferrites, resistor arrays) onto the next net. Tracks, arcs and the via
 * barrels between the layers it uses all count; the length across a series part is pad centre to pad
 * centre. Keyed by the two parts' references, sorted.
 */
export function laneLengths(b: Board, start: string, quiet: (n: string) => boolean, own = false): Map<string, number> {
  const faces = facesOf(b);
  const z = (l: string) => { const f = faces[l]; return f ? (f.top + f.bottom) / 2 : 0; };
  const adj = new Map<string, [string, number][]>();
  const edge = (a: string, c: string, w: number) => {
    if (a === c) return;
    (adj.get(a) ?? adj.set(a, []).get(a)!).push([c, w]);
    (adj.get(c) ?? adj.set(c, []).get(c)!).push([a, w]);
  };
  const key = (l: string, q: Pt) => `${l}|${Math.round(q.x * 1e3)}|${Math.round(q.y * 1e3)}`;
  const ends: { node: string; ref: string; part: string }[] = [];
  const seen = new Set<string>([start]);
  const todo = [start];
  const parts = new Map(b.parts.map((p) => [p.ref, p]));
  while (todo.length && seen.size <= 8) {
    const net = todo.shift()!;
    const tr = b.tracks.filter((t) => t.net === net);
    const pts: { l: string; q: Pt; w: number }[] = [];
    for (const t of tr) {
      edge(key(t.layer, t.a), key(t.layer, t.b), trackLength(t));
      pts.push({ l: t.layer, q: t.a, w: t.w }, { l: t.layer, q: t.b, w: t.w });
    }
    // An end that lands on the side of another track (a T) joins it there.
    for (const e of pts) for (const t of tr) {
      if (t.layer !== e.l || t.mid) continue;
      const dx = t.b.x - t.a.x, dy = t.b.y - t.a.y, L2 = dx * dx + dy * dy;
      if (L2 < 1e-9) continue;
      const s = ((e.q.x - t.a.x) * dx + (e.q.y - t.a.y) * dy) / L2;
      if (s <= 1e-3 || s >= 1 - 1e-3) continue;
      if (Math.hypot(t.a.x + s * dx - e.q.x, t.a.y + s * dy - e.q.y) > t.w / 2) continue;
      const L = Math.sqrt(L2);
      edge(key(e.l, e.q), key(t.layer, t.a), s * L); edge(key(e.l, e.q), key(t.layer, t.b), (1 - s) * L);
    }
    b.vias.forEach((v, i) => {
      if (v.net !== net) return;
      const near = (e: { q: Pt; w: number }) => dist(e.q, v.at) <= v.size / 2 + e.w / 2 + 1e-3;
      const i0 = b.copper.indexOf(v.from), i1 = b.copper.indexOf(v.to);
      const ls = i0 < 0 || i1 < 0 ? b.copper : b.copper.slice(Math.min(i0, i1), Math.max(i0, i1) + 1);
      for (const e of pts) if (ls.includes(e.l) && near(e)) edge(key(e.l, e.q), `V${i}|${e.l}`, dist(e.q, v.at));
      for (let k = 1; k < ls.length; k++) edge(`V${i}|${ls[k - 1]}`, `V${i}|${ls[k]}`, Math.abs(z(ls[k]) - z(ls[k - 1])));
    });
    for (const p of b.parts) for (const pad of p.pads) {
      if (pad.net !== net) continue;
      const node = `P|${p.ref}|${pad.num}`;
      const r = Math.max(pad.w, pad.h) / 2 + 1e-3;
      const on = (l: string) => pad.layers.includes(l) || pad.layers.includes('*.Cu');
      // A track may stop at the pad's edge rather than its centre.
      for (const e of pts) if (on(e.l) && dist(e.q, pad.at) <= r + e.w / 2) edge(node, key(e.l, e.q), 0);
      b.vias.forEach((v, i) => { if (v.net === net && dist(v.at, pad.at) <= r + v.size / 2) for (const l of b.copper) if (on(l) && adj.has(`V${i}|${l}`)) edge(node, `V${i}|${l}`, dist(v.at, pad.at)); });
      // own: this net alone, every part on it an end, for the length of its own route between two parts;
      // a part the net passes through on two pads (flow-through ESD, a connector's paired pins) is not an end.
      // Of a USB-C socket's two rows of contacts, each is an end of its own: a plug uses one row.
      if (own) { const row = /^([AB])[67]$/.exec(pad.num)?.[1]; if (row || p.pads.filter((x) => x.net === net).length === 1) ends.push({ node, ref: row ? `${p.ref}.${row}` : p.ref, part: p.ref }); continue; }
      if (!SERIES.test(p.ref)) { if (!SIDE(p)) ends.push({ node, ref: p.ref, part: p.ref }); continue; }
      // Across the part to the pad on the far side: the other pad of a two-pad part; on an array or a
      // choke, the far pad of the same polarity, or the mirror-numbered one (1 to 8, 2 to 7) if that is unclear.
      const others = p.pads.filter((o) => o !== pad && o.net && o.net !== net && !quiet(o.net));
      let far = p.pads.length === 2 ? others[0] : undefined;
      if (!far && p.pads.length > 2) {
        const same = others.filter((o) => polarity(o.net) === polarity(net) && !seen.has(o.net));
        const mirror = p.pads.find((o) => Number(o.num) === p.pads.length + 1 - Number(pad.num));
        far = same.length === 1 ? same[0] : mirror && others.includes(mirror) ? mirror : undefined;
      }
      if (!far) continue;
      edge(node, `P|${p.ref}|${far.num}`, dist(pad.at, far.at));
      if (!seen.has(far.net)) { seen.add(far.net); todo.push(far.net); }
    }
  }
  const out = new Map<string, number>();
  for (const s of ends) {
    // Dijkstra from this end; graphs are a few hundred nodes, so a plain scan is enough.
    const d = new Map<string, number>([[s.node, 0]]);
    const done = new Set<string>();
    for (;;) {
      let u: string | undefined, du = Infinity;
      for (const [k, v] of d) if (!done.has(k) && v < du) { u = k; du = v; }
      if (u === undefined) break;
      done.add(u);
      for (const [w, c] of adj.get(u) ?? []) if (du + c < (d.get(w) ?? Infinity)) d.set(w, du + c);
    }
    for (const t of ends) {
      if (t.part === s.part || !d.has(t.node)) continue;
      const k = [s.ref, t.ref].sort().join('|');
      out.set(k, Math.min(out.get(k) ?? Infinity, d.get(t.node)!));
    }
  }
  return out;
}

/**
 * The lane a pair is in its bus, from its name: D0, TX2, LANE1, DATA3 are data lanes and CLK, CK, C, TXC
 * the clock. The bus is the name with that part taken out, so CSI1_D0, CSI1_D1 and CSI1_CLK are one bus.
 */
export function laneOf(pair: DiffPair): { bus: string; lane: string; clock: boolean; dir: string } | undefined {
  const full = base(pair.p).replace(/(_?P|\+|_?p)$/, '');
  const path = pair.p.includes('/') ? pair.p.slice(0, pair.p.lastIndexOf('/') + 1) : '';
  const toks = full.split(/[_.\s-]+/);
  const isData = (t: string) => /^((TX|RX)D?|(TX|RX)?(D|DATA|DAT|LANE|LN|CH))\d{1,2}$/i.test(t);
  const CLOCK = /^(TX|RX)?(CLK|CK|CLOCK|C)$/i;
  // A bare C is the clock (DSI0_C) only when nothing else in the name is a lane: TMDS_D1_C is lane D1
  // after its AC capacitor.
  const isClock = (t: string) => { const c = CLOCK.exec(t); return !!c && (c[2].toUpperCase() !== 'C' || !!c[1] || !toks.some((x) => isData(x) || (x !== t && CLOCK.test(x)))); };
  // The last lane word names the lane: DP1_TXD0_HDMI_TX2 is HDMI lane TX2 on DisplayPort lane 0's pins.
  let lane: string | undefined, clock = false, dir = '';
  const out: string[] = [];
  toks.forEach((t) => {
    const data = isData(t);
    if (!data && !isClock(t)) { out.push(t.toUpperCase()); return; }
    lane = t; clock = !data;
    dir = /^(TX|RX)/i.exec(t)?.[1].toUpperCase() ?? dir;
    // TX_CLK: the direction is a word of its own.
    if (!data && /^(TX|RX)$/i.test(out[out.length - 1] ?? '')) dir = out.pop()!.toUpperCase();
    out.push('#');
  });
  if (!lane) return undefined;
  return { bus: path + out.join('_'), lane, clock, dir };
}

/** How far a lane may be from its clock (or from the other lanes, without one), by interface. */
const LANE_SKEW: Partial<Record<DiffPair['role']['kind'], { mm?: number; ps?: number; from: string; fails: boolean }>> = {
  mipi: { mm: 1.27, from: "the loosest of the vendor guides, Intel's ±50 mil (TI and Microchip ask for 25 and 20 mil)", fails: true },
  lvds: { ps: 40, from: "the ±40 ps inter-lane skew of TI's FPD-Link inputs (DLPC7540)", fails: true },
  hdmi: { mm: 3, from: "ADI's HDMI layout guideline of ±3 mm", fails: false },
};

/**
 * Lanes of one clock-forwarded bus (MIPI D-PHY, LVDS display links, HDMI) against their clock: the
 * receiver samples every data lane on the clock's edge, so a lane that arrives late or early eats the
 * setup and hold margin. Lengths run end to end between the same two parts, through series parts on
 * the way. Check: over the interface's guide; fix: over a tenth of a bit at the interface's rate, when
 * the bus has a clock lane (HDMI receivers deskew, so never a fix there). PCIe, USB 3, SATA and
 * DisplayPort lanes carry their own clocks and are deskewed by the receiver, so they are left out.
 */
export function laneSkew(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  const quiet = (n: string) => !n || GND.test(base(n)) || isPower(base(n));
  const diel = b.stackup.filter((l) => l.kind === 'dielectric');
  const er = diel.reduce((s, l) => s + l.er * l.t, 0) / Math.max(diel.reduce((s, l) => s + l.t, 0), 1e-12) || 4.2;
  const psPerMm = Math.sqrt(er * 0.85) / 0.2998;
  const buses = new Map<string, { pair: DiffPair; lane: string; clock: boolean; dir: string }[]>();
  for (const pair of intent.pairs) {
    if (!LANE_SKEW[pair.role.kind]) continue;
    const l = laneOf(pair);
    if (!l) continue;
    const k = `${pair.role.kind}|${l.bus}`;
    buses.set(k, [...(buses.get(k) ?? []), { pair, lane: l.lane, clock: l.clock, dir: l.dir }]);
  }
  // A bus with lanes both ways (TX0..2 and RX0..2) is two buses; a lane with no direction joins both.
  for (const [k, g] of [...buses]) {
    const dirs = [...new Set(g.map((m) => m.dir).filter(Boolean))];
    if (dirs.length < 2) continue;
    buses.delete(k);
    for (const d of dirs) buses.set(`${k}|${d}`, g.filter((m) => !m.dir || m.dir === d));
  }
  const covered: Set<string>[] = [];
  // Buses with a clock first, then the largest: a bus seen again after a mux (the same lanes under
  // other names) is reported once.
  const order = [...buses.values()].filter((g) => g.length >= 2).sort((x, y) => Number(y.some((m) => m.clock)) - Number(x.some((m) => m.clock)) || y.length - x.length);
  for (const g of order) {
    const lanes = g.map((m) => {
      const lp = laneLengths(b, m.pair.p, quiet), ln = laneLengths(b, m.pair.n, quiet);
      const len = new Map<string, number>();
      for (const [k, v] of lp) { const w = ln.get(k); if (w !== undefined) len.set(k, (v + w) / 2); }
      return { ...m, len };
    });
    // The two parts every lane runs between; of those, the pair the lanes run furthest between.
    const keys = [...lanes[0].len.keys()].filter((k) => lanes.every((l) => l.len.has(k)));
    if (!keys.length) continue;
    const mean = (k: string) => lanes.reduce((s, l) => s + l.len.get(k)!, 0) / lanes.length;
    const at = keys.sort((x, y) => mean(y) - mean(x))[0];
    if (mean(at) < 5) continue;
    const nets = new Set(g.flatMap((m) => [m.pair.p, m.pair.n]));
    if (covered.some((c) => [...nets].every((n) => c.has(n)))) continue;
    const kind = g[0].pair.role.kind, lim = LANE_SKEW[kind]!, rate = g[0].pair.role.rate;
    const clk = lanes.find((l) => l.clock);
    const ref = clk ? clk.len.get(at)! : Math.min(...lanes.map((l) => l.len.get(at)!));
    const data = lanes.filter((l) => l !== clk);
    const worst = data.reduce((w, l) => (Math.abs(l.len.get(at)! - ref) > Math.abs(w.len.get(at)! - ref) ? l : w));
    const d = Math.abs(worst.len.get(at)! - ref), ps = d * psPerMm, ui = 1e12 / rate;
    const limMm = lim.mm ?? lim.ps! / psPerMm;
    const sev: Severity = d <= limMm ? 'pass' : lim.fails && clk && ps > 0.1 * ui ? 'fail' : 'warn';
    const [ra, rb] = at.split('|');
    const names = lanes.map((l) => `${l.lane} ${l.len.get(at)!.toFixed(2)}`).join(', ');
    const vs = clk ? `its clock ${clk.lane}` : `the shortest lane`;
    covered.push(new Set([...nets, ...lanes.flatMap((l) => [...laneNets(b, l.pair.p, quiet), ...laneNets(b, l.pair.n, quiet)])]));
    out.push({
      rule: 'skew', severity: sev,
      title: sev === 'pass' ? `${busLabel(worst.pair, worst.lane)}: ${lanes.length} lanes matched within ${d.toFixed(2)} mm` : `${worst.pair.name}: ${d.toFixed(2)} mm ${worst.len.get(at)! > ref ? 'longer' : 'shorter'} than ${vs}`,
      detail: `From ${ra} to ${rb}, in mm: ${names}. ${worst.lane} is ${d.toFixed(2)} mm (about ${ps.toFixed(0)} ps) off ${vs}; the limit for ${g[0].pair.role.label} is ${limMm.toFixed(2)} mm, from ${lim.from}.${sev === 'fail' ? ` That is more than a tenth of a ${ui.toFixed(0)} ps bit at ${(rate / 1e9).toFixed(1)} Gb/s, which the receiver's setup and hold margin cannot absorb.` : ''}${sev === 'pass' ? '' : ` Add a serpentine to the shorter ${clk ? 'one' : 'lanes'} so the lanes arrive together.${clk ? '' : ' No clock lane was found in the names, so this compares the data lanes with each other.'}`}`,
      nets: [...nets],
    });
  }
  return out;
}

/** A bus's name for a title: CSI1_D0_P/N without its lane is CSI1. */
function busLabel(pair: DiffPair, lane: string): string {
  const i = pair.name.lastIndexOf(lane);
  const s = (i < 0 ? pair.name : pair.name.slice(0, i) + pair.name.slice(i + lane.length)).replace(/(_?P\/N|±|\+|_?P)$/, '').replace(/[_.]{2,}/g, '_').replace(/[_.]+$/, '');
  return s && !s.endsWith('/') ? s : `${pair.role.label} bus`;
}

/** The nets one half of a lane runs on, through its series parts. */
function laneNets(b: Board, start: string, quiet: (n: string) => boolean): string[] {
  const seen = new Set([start]), todo = [start];
  while (todo.length && seen.size <= 8) {
    const net = todo.shift()!;
    for (const p of b.parts) if (SERIES.test(p.ref)) for (const pad of p.pads) {
      if (pad.net !== net) continue;
      for (const o of p.pads) if (o.net && !quiet(o.net) && !seen.has(o.net) && (p.pads.length === 2 || polarity(o.net) === polarity(net))) { seen.add(o.net); todo.push(o.net); }
    }
  }
  return [...seen];
}

// ---------- rule 9: AC coupling capacitors ----------

/** A capacitor's value in nF from its value field: 220n, 0.1uF, 100nF/16V, 2u2, 10000pF. */
export function capNF(v: string): number | undefined {
  const s = v.replace(/µ/g, 'u');
  const m = /(\d*[.,]?\d+)\s*([pnu])\s*(\d*)/i.exec(s);
  if (!m) return undefined;
  const x = Number(m[1].replace(',', '.') + (m[3] && !/[.,]/.test(m[1]) ? `.${m[3]}` : ''));
  return x * ({ p: 1e-3, n: 1, u: 1e3 } as Record<string, number>)[m[2].toLowerCase()];
}

/** The EIA (inch) case size of a two-pad part from its footprint name: C_0402_1005Metric is 0402. */
const caseOf = (lib: string) => /(?:^|[^0-9])(01005|0201|0402|0603|0805|1206|1210)(?:[^0-9]|$)/.exec(lib)?.[1];
const CASE_ORDER = ['01005', '0201', '0402', '0603', '0805', '1206', '1210'];

/** Allowed AC capacitor values (nF) by interface, from the specs as layout guides quote them. */
const AC_VALUE: Partial<Record<DiffPair['role']['kind'], { lo: number; hi: number; from: string }>> = {
  usb3: { lo: 75, hi: 265, from: 'the USB 3 specification (75 to 265 nF)' },
  sata: { lo: 0, hi: 12, from: 'the SATA and SAS specifications (12 nF at most)' },
};

/**
 * The series capacitors on a fast pair (AC coupling on PCIe, USB 3, SATA, DisplayPort lanes): both halves'
 * caps the same size and side by side, 0402 or smaller (TI: 0603 at most), at one end of the route rather
 * than in its middle, and a value inside the interface's range. A capacitor is in series when its two pads
 * sit on the pair's net and on another signal net.
 */
export function acCaps(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  const quiet = (n: string) => !n || GND.test(base(n)) || isPower(base(n));
  const series = (net: string) => b.parts.filter((p) => /^C\d/i.test(p.ref) && p.pads.length === 2 && p.pads.some((q) => q.net === net) && p.pads.every((q) => q.net && !quiet(q.net)) && p.pads[0].net !== p.pads[1].net);
  const routed = (net: string) => b.tracks.filter((t) => t.net === net).reduce((s, t) => s + trackLength(t), 0);
  const seen = new Set<string>();
  // Sidebands (DisplayPort AUX, USB-C SBU) are slow, whatever their connector.
  for (const pair of intent.pairs.filter((p) => p.role.rate >= 1e9 && !guessed(p) && !/(^|[^A-Z])(AUX|SBU)/i.test(base(p.p)))) {
    const cp = series(pair.p), cn = series(pair.n);
    if (!cp.length || !cn.length) continue;
    // One cap per half; a pair is checked once though both its sides' nets are pairs of their own.
    const P = cp[0], N = cn.find((c) => !cp.includes(c)) ?? cn[0];
    if (P === N || seen.has(P.ref) || seen.has(N.ref)) continue;
    seen.add(P.ref); seen.add(N.ref);
    const issues: { sev: Severity; short: string; text: string }[] = [];
    const fastLink = pair.role.rate >= 5e9 && pair.role.kind !== 'pair';
    // Size.
    const sz = [caseOf(P.lib), caseOf(N.lib)];
    const big = sz.map((x) => (x ? CASE_ORDER.indexOf(x) : -1)).reduce((m, i) => Math.max(m, i), -1);
    if (big > CASE_ORDER.indexOf('0603')) issues.push({ sev: fastLink ? 'fail' : 'warn', short: `AC capacitors are ${CASE_ORDER[big]}`, text: `They are ${CASE_ORDER[big]}: TI allows 0603 at most on these lanes and strongly recommends 0402 or smaller, because a bigger pad is a bigger capacitive dip in the impedance.` });
    else if (big === CASE_ORDER.indexOf('0603')) issues.push({ sev: pair.role.rate >= 8e9 ? 'warn' : 'info', short: 'AC capacitors are 0603', text: 'They are 0603, the largest size TI allows on these lanes; it strongly recommends 0402 or smaller, whose pads disturb the impedance less.' });
    if (sz[0] && sz[1] && sz[0] !== sz[1]) issues.push({ sev: 'warn', short: 'AC capacitors of two sizes', text: `${P.ref} is ${sz[0]} and ${N.ref} ${sz[1]}: use the same size on both halves, so they see the same discontinuity.` });
    // Side by side: the same side of the board, and no stagger along the route.
    const axis = (c: Part) => { const dx = c.pads[1].at.x - c.pads[0].at.x, dy = c.pads[1].at.y - c.pads[0].at.y, L = Math.hypot(dx, dy) || 1; return { x: dx / L, y: dy / L, L }; };
    const ua = axis(P), ub = axis(N);
    const stagger = Math.abs((N.at.x - P.at.x) * ua.x + (N.at.y - P.at.y) * ua.y);
    const parallel = Math.abs(ua.x * ub.x + ua.y * ub.y) > 0.94;
    if (P.side !== N.side) issues.push({ sev: 'warn', short: 'AC capacitors on opposite sides', text: `${P.ref} and ${N.ref} are on opposite sides of the board: put both halves' capacitors side by side on one side, so the halves stay symmetric.` });
    else if (!parallel || stagger > Math.max(0.3, ua.L / 2)) issues.push({ sev: pair.role.rate >= 2.5e9 && pair.role.kind !== 'pair' ? 'warn' : 'info', short: 'AC capacitors not side by side', text: `${P.ref} and ${N.ref} are ${!parallel ? 'turned to different angles' : `${stagger.toFixed(2)} mm apart along the route`}, not side by side: place them next to each other, pads aligned, with symmetric fan-in and fan-out (TI, Intel).` });
    // Where along the route: near one end, not in the middle (Intel).
    const sideA = routed(P.pads[0].net), sideB = routed(P.pads[1].net), tot = sideA + sideB;
    if (tot > 0 && Math.min(sideA, sideB) > 10 && Math.min(sideA, sideB) > 0.25 * tot) issues.push({ sev: pair.role.rate >= 8e9 ? 'warn' : 'info', short: 'AC capacitors in the middle of the route', text: `${P.ref} sits ${Math.min(sideA, sideB).toFixed(0)} mm from the nearer end of a ${tot.toFixed(0)} mm route: Intel asks for AC capacitors at the device end or the connector end, not in the middle of the routing.` });
    // TI (and its redriver datasheets for PCIe Gen 3 and later) recommends voiding the reference plane under
    // the capacitors' pads, which cancels most of their extra capacitance. A note from 8 Gb/s.
    if (pair.role.rate >= 8e9) {
      const li = P.side === 'F' ? 1 : b.copper.length - 2, plane = b.copper[li];
      const under = (c: Part) => c.pads.reduce((m, q) => {
        const pts = [-0.35, 0, 0.35].flatMap((u) => [-0.35, 0, 0.35].map((v) => ({ x: q.at.x + u * q.w, y: q.at.y + v * q.h })));
        return m + pts.filter((p) => b.zones.some((z) => z.layer === plane && z.polys.some((pp) => inPolyFast(p, pp)))).length / pts.length;
      }, 0) / c.pads.length;
      const cov = (under(P) + under(N)) / 2;
      if (plane && b.copper.length > 2 && cov > 0.5) issues.push({ sev: 'info', short: 'Plane not voided under the AC capacitor pads', text: `The ${plane} copper runs solid under ${P.ref} and ${N.ref}'s pads: TI recommends voiding the reference plane under them at these speeds, so the wide pads do not dip the impedance.` });
    }
    // Value.
    const nf = [capNF(P.value), capNF(N.value)];
    const isClk = /CLK/i.test(pair.name);
    // PCIe: 75 to 265 nF at Gen 1 and 2, 176 to 265 nF from Gen 3. The generation is known only when the
    // name says it (PCIE_GEN4_TX0): otherwise 100 nF is only a note, as most such boards run Gen 1 or 2.
    const genKnown = /GEN_?[1-6](?![0-9])/i.test(`${pair.name} ${pair.p}`);
    const lim = isClk ? undefined : pair.role.kind === 'pcie' ? { lo: 75, hi: 265, from: 'the PCIe specification (75 to 265 nF)' } : AC_VALUE[pair.role.kind];
    for (const [c, v] of [[P, nf[0]], [N, nf[1]]] as const) {
      if (!lim || v === undefined) continue;
      if (v < lim.lo || v > lim.hi) issues.push({ sev: 'warn', short: 'AC capacitor value outside the specification', text: `${c.ref} is ${c.value}, outside ${lim.from}.` });
      else if (pair.role.kind === 'pcie' && v < 176 && (pair.role.rate >= 8e9 || !genKnown)) issues.push({ sev: genKnown ? 'warn' : 'info', short: `${Math.round(v)} nF AC capacitors: PCIe Gen 1 and 2 only`, text: `${c.ref} is ${c.value}: right for PCIe Gen 1 and 2, but Gen 3 and later ask 176 to 265 nF (220 nF suits every generation).` });
    }
    if (nf[0] !== undefined && nf[1] !== undefined && Math.abs(nf[0] - nf[1]) > 0.01 * Math.max(nf[0], nf[1])) issues.push({ sev: 'warn', short: 'AC capacitors of different values', text: `${P.ref} is ${P.value} and ${N.ref} ${N.value}: the two halves need the same value.` });
    const order: Record<Severity, number> = { pass: 0, info: 1, warn: 2, fail: 3 };
    const sev = issues.reduce<Severity>((m, i) => (order[i.sev] > order[m] ? i.sev : m), 'pass');
    out.push({
      rule: 'accap', severity: sev,
      title: sev === 'pass' ? `${pair.name}: ${P.ref} and ${N.ref} side by side${sz[0] ? `, ${sz[0]}` : ''}` : `${pair.name}: ${issues.find((i) => i.sev === sev)!.short}`,
      detail: sev === 'pass' ? `${P.ref} and ${N.ref}${P.value !== 'x' ? ` (${P.value})` : ''} are the same size, side by side and near one end of the route${lim ? `, with a value inside ${lim.from}` : ''}.` : [...new Set(issues.map((i) => i.short))].map((sh) => issues.find((i) => i.short === sh)!.text).join(' '),
      nets: [pair.p, pair.n], at: P.at,
    });
  }
  // The same finding on three or more pairs (every lane of one link) is one finding.
  const groups = new Map<string, Finding[]>();
  for (const f of out) if (f.severity !== 'pass') { const k = `${f.severity}|${f.title.slice(f.title.indexOf(': ') + 2)}`; groups.set(k, [...(groups.get(k) ?? []), f]); }
  for (const [k, g] of groups) {
    if (g.length < 3) continue;
    for (const f of g) out.splice(out.indexOf(f), 1);
    const names = g.map((f) => f.title.slice(0, f.title.indexOf(': ')));
    out.push({ ...g[0], title: `${g.length} pairs: ${k.split('|')[1]}`, detail: `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}. ${g[0].detail}`, nets: g.flatMap((f) => f.nets) });
  }
  return out;
}

/**
 * Saturated near-end crosstalk between two equal traces, (Z0e − Z0o) / 2(Z0e + Z0o), as a fit to
 * Impedora's 2D field solver: within 12% (microstrip) and 13% (stripline) over w/H 0.7 to 2, D/H 1.5 to 6
 * and εr 3.7 to 4.4. D is the centre spacing, H the height to the nearest plane. Over a plane it falls
 * as a power of D/H; between two planes, exponentially.
 */
export function nextCoupling(d: number, h: number, w: number, stripline: boolean): number {
  const x = d / h, wh = w / h;
  return stripline ? 1.015 * Math.max(0.3, 1 + 1.138 * (wh - 1)) * Math.exp(-1.341 * x) : 0.584 * Math.max(0.3, 1 + 0.555 * (wh - 1)) / (1 + x * x) ** 1.088;
}

/**
 * Rule: crosstalk from other signals running beside a fast pair. A pair only hears the difference
 * between what each half picks up, so an aggressor beside one half counts as its coupling to that half
 * minus its coupling to the other, and a differential aggressor's two halves cancel in part. The noise
 * grows with the length run side by side until that length reaches half the rise time in flight (rise
 * time taken as 30% of a bit), then holds. Far-end crosstalk on outer layers, which grows with length,
 * is not counted.
 */
/** Height from a copper layer to its nearest reference plane (mm), from the stackup. */
export function heightToPlane(b: Board, layer: string): number | undefined {
  const { planeNet } = boardLayers(b), fc = facesOf(b), ref = refPlane(b, planeNet, layer), me = fc[layer], pl = ref ? fc[ref] : undefined;
  return me && pl ? Math.max(0.03, Math.min(Math.abs(pl.top - me.bottom), Math.abs(me.top - pl.bottom))) : undefined;
}

// Control and status lines that switch rarely and slowly: no aggressors.
const SLOW = /(^|_|~|\{)(N?EN|ENABLE|PWR_?EN|WAKE|N?RST|RESET|PRSNT|PRESENT|ALERT|INT|IRQ|LED|PG|PGOOD|PWRGD|ADDR|SEL|DET|DETECT|HPD|CEC|SDA|SCL|I2C|SMB|SMBUS|ALERT|BOOT|STRAP|CFG|MODE|GPIO|BTN|KEY|SW|OE|WP|CD|FAULT|OC|VBUS|ID)\d*(_?N|#|\})?(_|$)/i;

/** Far-end delay tables by cross-section, kept between runs: re-checking a board after a change reuses them. */
const FEXT_TABLES = new Map<string, number[]>();

export function crosstalk(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  const { planeNet } = boardLayers(b);
  const fc = facesOf(b);
  const quiet = (n: string) => !n || GND.test(base(n)) || isPower(base(n));
  // Each pair's halves, and their sign: a differential aggressor's halves carry opposite edges.
  const pairOf = new Map<string, { id: string; sign: number; pair: DiffPair }>();
  for (const p of intent.pairs) { pairOf.set(p.p, { id: p.name, sign: 1, pair: p }); pairOf.set(p.n, { id: p.name, sign: -1, pair: p }); }
  // Which way a pair's signal runs, where its name or interface says. Near-end crosstalk travels back to
  // the driver, so a neighbour driven the same way (the other lanes of one HDMI or camera link) sends its
  // NEXT to its own source, where the termination absorbs it: only lanes running the other way (a USB 3
  // TX beside its RX) or signals of unknown direction count.
  const dir = (p: DiffPair) => {
    const n = p.name.toUpperCase();
    if (/C2M/.test(n)) return 'c2m';
    if (/M2C/.test(n)) return 'm2c';
    if (/(^|[^A-Z])(SS)?TX|PET[PN]?\d|(^|[^A-Z])TD([^A-Z]|$)/.test(n)) return 'tx';
    if (/(^|[^A-Z])(SS)?RX|PER[PN]?\d|(^|[^A-Z])RD([^A-Z]|$)/.test(n)) return 'rx';
    if (p.role.kind === 'mipi') return /DSI/.test(n) ? 'dsi' : /CSI|CAM/.test(n) ? 'csi' : undefined;
    if (p.role.kind === 'hdmi' || p.role.kind === 'dp') return /IN([^A-Z]|$)/.test(n) ? undefined : 'out';
    return undefined;
  };
  const together = (a: DiffPair, v: DiffPair) => { const d = dir(v); return !!d && d === dir(a) && a.role.kind === v.role.kind; };
  // Far-end crosstalk travels with the aggressor's signal, so it reaches the victim's receiver only from a
  // neighbour driven the same way: a lane running the other way sends it back to the victim's driver.
  const OPP: Record<string, string> = { tx: 'rx', rx: 'tx', c2m: 'm2c', m2c: 'c2m' };
  const opposite = (a: DiffPair, v: DiffPair) => { const da = dir(a), dv = dir(v); return !!da && !!dv && OPP[da] === dv; };
  // Far end, outer layers: the even and odd modes of two traces travel at different speeds over a plane
  // with air above (between two planes they do not), and the noise is half the difference in delay over
  // the aggressor's rise time. The delay difference per mm, from the trace model with the solder mask,
  // at edge gaps of 0.5, 1, 2 and 4 heights, per layer and width; interpolated in its logarithm.
  const FX = [0.5, 1, 2, 4];
  const fext = FEXT_TABLES, fextBy = new Map<string, number[]>();
  const { layers: LY } = boardLayers(b);
  const tauAt = (layer: string, w: number, h: number, gapEdge: number) => {
    // Width to 25 µm (the delay difference moves a few percent across that); keyed by the cross-section,
    // so top and bottom of a symmetric board share one table.
    const rw = Math.max(0.05, Math.round(w / 0.025) * 0.025);
    const fast = `${layer}|${rw}|${h}`;
    let tb = fextBy.get(fast);
    if (!tb) { tb = tableFor(layer, rw, h); fextBy.set(fast, tb); }
    const x = Math.max(FX[0], gapEdge / h);
    if (x > 6) return 0;
    let k = FX.findIndex((v) => v >= x);
    if (k <= 0) k = k === 0 ? 1 : FX.length - 1;
    const x0 = FX[k - 1], x1 = FX[k], l0 = Math.log(tb[k - 1]), l1 = Math.log(tb[k]);
    return Math.exp(l0 + ((l1 - l0) * (x - x0)) / (x1 - x0));
  };
  function tableFor(layer: string, rw: number, h: number): number[] {
    const id = LY.findIndex((l) => l.name === layer);
    const stack = id >= 0 ? traceStackIn(LY, id) : null;
    const side = layer === b.copper[0] ? b.mask.F : b.mask.B;
    const mask = side ? { t: side.t * 1e-3, tBase: 2 * side.t * 1e-3, er: side.er, tanD: 0.025 } : undefined;
    const sx = stack ? (({ names: _n, ...x }) => x)(stack) : null;
    const key = `${rw}|${h.toFixed(4)}|${id >= 0 ? LY[id].t : 0}|${JSON.stringify(sx)}|${JSON.stringify(mask ?? null)}`;
    let tb = fext.get(key);
    if (!tb) {
      tb = FX.map((x) => {
        if (!stack) return 0;
        // The coarse grid alone: within 1% of the extrapolated solve for this difference, at an eighth of the work.
        const g = traceGeometry({ stack, w: rw * 1e-3, t: LY[id].t, s: x * h * 1e-3, mask }).g;
        return Math.max(1e-6, (Math.sqrt(solveTraceModeCoarse(g, 'even').eeff) - Math.sqrt(solveTraceModeCoarse(g, 'odd').eeff)) / 0.299792458); // ps per mm
      });
      fext.set(key, tb);
    }
    return tb;
  }
  // Tracks by layer in 2 mm cells.
  const C = 2, cells = new Map<string, Track[]>();
  const segs = b.tracks.filter((t) => !quiet(t.net)).flatMap(chords);
  for (const t of segs) {
    for (let ix = Math.floor(Math.min(t.a.x, t.b.x) / C); ix <= Math.floor(Math.max(t.a.x, t.b.x) / C); ix++)
      for (let iy = Math.floor(Math.min(t.a.y, t.b.y) / C); iy <= Math.floor(Math.max(t.a.y, t.b.y) / C); iy++) {
        const k = `${t.layer}|${ix}|${iy}`;
        (cells.get(k) ?? cells.set(k, []).get(k)!).push(t);
      }
  }
  const near = (layer: string, q: Pt, r: number) => {
    const seen = new Set<Track>();
    for (let ix = Math.floor((q.x - r) / C); ix <= Math.floor((q.x + r) / C); ix++)
      for (let iy = Math.floor((q.y - r) / C); iy <= Math.floor((q.y + r) / C); iy++) for (const t of cells.get(`${layer}|${ix}|${iy}`) ?? []) seen.add(t);
    return seen;
  };
  const distTo = (q: Pt, t: Track) => {
    const L = len(t), vx = (t.b.x - t.a.x) / (L || 1), vy = (t.b.y - t.a.y) / (L || 1);
    const s = Math.max(0, Math.min(L, (q.x - t.a.x) * vx + (q.y - t.a.y) * vy));
    return Math.hypot(q.x - (t.a.x + vx * s), q.y - (t.a.y + vy * s));
  };

  // A pair by its name (which may hold a sheet path), a net by its own name.
  const label = (id: string) => (intent.pairs.some((p) => p.name === id) ? id.replace(/^.*\/(?=[^/]*\/[^/]*$)/, '') : base(id));
  for (const pair of intent.pairs.filter((p) => p.role.rate >= 1e9)) {
    const P = b.tracks.filter((t) => t.net === pair.p).flatMap(chords), N = b.tracks.filter((t) => t.net === pair.n).flatMap(chords);
    if (!P.length || !N.length) continue;
    // At its own pads (a connector's pins, a BGA ball) the pinout sets who sits next to whom.
    const own = b.parts.flatMap((p) => p.pads).filter((q) => q.net === pair.p || q.net === pair.n).map((q) => ({ at: q.at, r: Math.max(q.w, q.h) / 2 + 1.5 }));
    const atPins = (q: Pt) => own.some((o) => Math.abs(o.at.x - q.x) < o.r && Math.abs(o.at.y - q.y) < o.r && dist(o.at, q) < o.r);
    // The noise saturates once the coupled length reaches half the aggressor's rise time in flight: a
    // pair's from its bit rate, a single-ended signal's taken as 1 ns (a typical CMOS edge).
    // A SerDes link's reference clock (PCIE_CLK, REFCLK) edges in a few hundred picoseconds (HCSL), not at
    // the link's bit rate: taken as 200 ps.
    const refclk = (q: DiffPair) => /reference clock/.test(q.role.label);
    const lsatOf = (id: string) => { const q = intent.pairs.find((x) => x.name === id); return q && !refclk(q) ? shortFor(q.role.rate) : 0.5 * (q ? 200 : 1000) * (300 / 1.85) / 1000; };
    // Per aggressor (a net, or a pair as one), the noise summed along the route: Σ k × step, and length.
    const acc = new Map<string, { sum: number; len: number; at: Pt; layer: string; d: number }>();
    // Far end: the signed delay difference summed along the route (ps), which adds up coherently.
    const accF = new Map<string, { dt: number; len: number; at: Pt; layer: string; d: number }>();
    for (const t of P) {
      const ref = refPlane(b, planeNet, t.layer), me = fc[t.layer], pl = ref ? fc[ref] : undefined;
      if (!me || !pl) continue;
      const h = Math.max(0.03, Math.min(Math.abs(pl.top - me.bottom), Math.abs(me.top - pl.bottom)));
      const strip = t.layer !== b.copper[0] && t.layer !== b.copper[b.copper.length - 1];
      const Kb = (d: number) => nextCoupling(d, h, t.w, strip);
      const L = len(t);
      if (L < 1e-6) continue;
      const ux = (t.b.x - t.a.x) / L, uy = (t.b.y - t.a.y) / L;
      const n = Math.max(1, Math.ceil(L / 0.2)), step = L / n;
      const Nl = N.filter((u) => u.layer === t.layer);
      for (let k = 0; k < n; k++) {
        const q = { x: t.a.x + ux * (k + 0.5) * step, y: t.a.y + uy * (k + 0.5) * step };
        // Where the other half is: the nearest point of N beside this one.
        let qn: Pt | null = null, dn = Infinity;
        for (const u of Nl) { const d = distTo(q, u); if (d < dn) { dn = d; const M = len(u), vx = (u.b.x - u.a.x) / (M || 1), vy = (u.b.y - u.a.y) / (M || 1), s2 = Math.max(0, Math.min(M, (q.x - u.a.x) * vx + (q.y - u.a.y) * vy)); qn = { x: u.a.x + vx * s2, y: u.a.y + vy * s2 }; } }
        if (!qn || dn > 1.5) continue; // not running as a pair here: the coupling rule covers it
        if (atPins(q)) continue;
        const groups = new Map<string, number>(), gap = new Map<string, number>(), groupsF = new Map<string, number>();
        for (const a of near(t.layer, q, 6 * h + 1)) {
          if (a.net === pair.p || a.net === pair.n) continue;
          const M = len(a);
          if (M < 0.05 || Math.abs(ux * (a.b.x - a.a.x) / M + uy * (a.b.y - a.a.y) / M) < 0.94) continue; // within 20° of parallel
          const dP = distTo(q, a), dN = distTo(qn, a);
          if (Math.min(dP, dN) > 6 * h) continue;
          const g = pairOf.get(a.net), id = g?.id ?? a.net, sign = g?.sign ?? 1;
          if (!g && SLOW.test(base(a.net))) continue;
          const key = `${id}|${a.net}`;
          // Keep the nearest stretch of each aggressor net at this point.
          if (!(g && together(g.pair, pair))) {
            const kk = sign * (Kb(dP) - Kb(dN));
            if (!groups.has(key) || Math.abs(kk) > Math.abs(groups.get(key)!)) groups.set(key, kk);
          }
          if (!strip && !(g && opposite(g.pair, pair))) {
            // Its direction along the victim decides the sign: a trace drawn the other way is the same wire.
            const kf = sign * (tauAt(t.layer, t.w, h, dP - (t.w + a.w) / 2) - tauAt(t.layer, t.w, h, dN - (t.w + a.w) / 2));
            if (!groupsF.has(key) || Math.abs(kf) > Math.abs(groupsF.get(key)!)) groupsF.set(key, kf);
          }
          gap.set(id, Math.min(gap.get(id) ?? Infinity, Math.min(dP, dN) - (t.w + a.w) / 2));
        }
        const byId = new Map<string, number>();
        for (const [key, kk] of groups) { const id = key.split('|')[0]; byId.set(id, (byId.get(id) ?? 0) + kk); }
        for (const [id, kk] of byId) {
          const v = Math.abs(kk);
          if (v < 0.005) continue;
          const e = acc.get(id) ?? acc.set(id, { sum: 0, len: 0, at: q, layer: t.layer, d: Infinity }).get(id)!;
          e.sum += v * step; e.len += step;
          e.d = Math.min(e.d, gap.get(id) ?? Infinity);
        }
        const byIdF = new Map<string, number>();
        for (const [key, kf] of groupsF) { const id = key.split('|')[0]; byIdF.set(id, (byIdF.get(id) ?? 0) + kf); }
        for (const [id, kf] of byIdF) {
          if (Math.abs(kf) < 1e-4) continue;
          const e = accF.get(id) ?? accF.set(id, { dt: 0, len: 0, at: q, layer: t.layer, d: Infinity }).get(id)!;
          // Signed by which side of the victim's halves it sits: it adds up only while it stays there.
          e.dt += kf * step; e.len += step;
          e.d = Math.min(e.d, gap.get(id) ?? Infinity);
        }
      }
    }
    let worst: { id: string; next: number; len: number; at: Pt; layer: string; d: number; far?: boolean } | null = null;
    for (const [id, e] of acc) {
      // Mean coupling where they run together, scaled up to saturation by the length.
      const next = (e.sum / e.len) * Math.min(1, e.len / lsatOf(id));
      if (!worst || next > worst.next) worst = { id, next, len: e.len, at: e.at, layer: e.layer, d: e.d };
    }
    // The aggressor's rise time (ps): 30% of a pair's bit, 1 ns for a single-ended CMOS edge.
    const trOf = (id: string) => { const q = intent.pairs.find((x) => x.name === id); return q ? (refclk(q) ? 200 : 0.3e12 / q.role.rate) : 1000; };
    for (const [id, e] of accF) {
      const fx = 0.5 * Math.min(1, Math.abs(e.dt) / trOf(id));
      if (!worst || fx > worst.next) worst = { id, next: fx, len: e.len, at: e.at, layer: e.layer, d: e.d, far: true };
    }
    if (!worst || worst.next < 0.03) { out.push({ rule: 'crosstalk', severity: 'pass', title: `${pair.name}: no signal close beside it`, detail: worst ? `The closest neighbour, ${label(worst.id)}, adds about ${(worst.next * 100).toFixed(1)}% ${worst.far ? 'far' : 'near'}-end crosstalk.` : 'No other signal runs beside it within six times its height above the plane.', nets: [pair.p, pair.n] }); continue; }
    const pct = (worst.next * 100).toFixed(1);
    // Far-end crosstalk is a fix from 12%: Raspberry Pi's own CM4 IO board, whose HDMI works, runs its pairs at 7 to 8%.
    const sev: Severity = b.stackupFrom === 'assumed' ? 'info' : worst.next >= (worst.far ? 0.12 : 0.06) && pair.role.rate >= 2.5e9 && pair.role.kind !== 'pair' ? 'fail' : 'warn';
    out.push({ rule: 'crosstalk', severity: sev, title: `${pair.name}: ${label(worst.id)} runs ${worst.d.toFixed(2)} mm beside it`, detail: `On ${worst.layer}, ${label(worst.id)} runs beside it for ${worst.len.toFixed(1)} mm, ${worst.d.toFixed(2)} mm from its edge, close against the height to the plane. That couples about ${pct}% of its edges into the pair as ${worst.far ? 'far-end crosstalk, which grows with the length run together on an outer layer, where the trace sits under air and mask' : 'near-end crosstalk'} (above about 3% eats into the eye). Move it away to about three times the height to the plane, or put a ground pour with vias between them.${b.stackupFrom === 'assumed' ? ' The file has no stackup of its own, so the height to the plane is assumed.' : ''}`, nets: [pair.p, pair.n], layer: worst.layer, at: worst.at });
  }
  return out;
}

/**
 * Broadside coupling: a fast pair on an inner layer with a signal on the next copper layer running right
 * over or under it, and no pour between them there. Two signal layers closer to each other than to their
 * planes couple strongly; the trace model models one layer at a time, so this is a check on the
 * geometry rather than a percentage: layers under 0.5 mm apart, for half the length that matters at the
 * pair's speed or more (at least 3 mm), laterally within the layer spacing plus the trace width.
 */
export function broadside(b: Board, intent: Intent): Finding[] {
  const out: Finding[] = [];
  const { planeNet } = boardLayers(b);
  const fc = facesOf(b);
  const quiet = (n: string) => !n || GND.test(base(n)) || isPower(base(n));
  const segs = b.tracks.filter((t) => !quiet(t.net) && !t.mid);
  const zonesOn = new Map<string, Pt[][]>();
  for (const z of b.zones) zonesOn.set(z.layer, [...(zonesOn.get(z.layer) ?? []), ...z.polys]);
  const covered = (l: string, q: Pt) => (zonesOn.get(l) ?? []).some((p) => inPolyFast(q, p));
  const gapTo = (a: string, c: string) => { const A = fc[a], C = fc[c]; return A && C ? Math.min(Math.abs(C.top - A.bottom), Math.abs(A.top - C.bottom)) : Infinity; };
  for (const pair of intent.pairs.filter((p) => p.role.rate >= 1e9)) {
    const mine = new Set([pair.p, pair.n]);
    const acc = new Map<string, { len: number; layer: string; at: Pt; dz: number; h: number }>();
    for (const t of b.tracks.filter((x) => x.net === pair.p && !x.mid)) {
      const li = b.copper.indexOf(t.layer);
      if (li <= 0 || li >= b.copper.length - 1) continue;
      const ref = refPlane(b, planeNet, t.layer);
      const h = ref ? gapTo(t.layer, ref) : Infinity;
      const L = len(t);
      if (L < 1e-6) continue;
      const ux = (t.b.x - t.a.x) / L, uy = (t.b.y - t.a.y) / L;
      for (const l2 of [b.copper[li - 1], b.copper[li + 1]]) {
        if (planeNet[l2]) continue;
        const dz = gapTo(t.layer, l2);
        // Only where the other layer is nearer than the plane: otherwise the plane holds the field.
        if (!(dz < h) || dz > 0.5) continue;
        const cand = segs.filter((a) => a.layer === l2 && !mine.has(a.net));
        const n = Math.max(1, Math.ceil(L / 0.25)), step = L / n;
        for (let k = 0; k < n; k++) {
          const q = { x: t.a.x + ux * (k + 0.5) * step, y: t.a.y + uy * (k + 0.5) * step };
          if (covered(l2, q)) continue;
          for (const a of cand) {
            const M = len(a);
            if (M < 0.05) continue;
            const vx = (a.b.x - a.a.x) / M, vy = (a.b.y - a.a.y) / M;
            if (Math.abs(ux * vx + uy * vy) < 0.94) continue;
            const s = Math.max(0, Math.min(M, (q.x - a.a.x) * vx + (q.y - a.a.y) * vy));
            const dx = Math.hypot(q.x - (a.a.x + vx * s), q.y - (a.a.y + vy * s));
            if (dx > dz + (t.w + a.w) / 2) continue;
            const e = acc.get(a.net) ?? acc.set(a.net, { len: 0, layer: l2, at: q, dz, h }).get(a.net)!;
            e.len += step;
            break;
          }
        }
      }
    }
    const lim = Math.max(3, shortFor(pair.role.rate) / 2);
    const worst = [...acc.entries()].filter(([n]) => !intent.pairs.some((x) => x !== pair && (x.p === n || x.n === n) && x.name === pair.name)).sort((x, y) => y[1].len - x[1].len)[0];
    if (!worst || worst[1].len < lim) continue;
    const [net, e] = worst;
    const agg = intent.pairs.find((x) => x.p === net || x.n === net)?.name ?? base(net);
    out.push({
      rule: 'crosstalk', severity: b.stackupFrom === 'assumed' ? 'info' : 'warn',
      title: `${pair.name}: ${agg} runs over it on ${e.layer} for ${e.len.toFixed(1)} mm`,
      detail: `On the next layer, ${e.layer}, ${agg} runs right over or under the pair for ${e.len.toFixed(1)} mm with no copper between them. The two layers are ${e.dz.toFixed(3)} mm apart, ${Number.isFinite(e.h) ? `closer than the ${e.h.toFixed(3)} mm to the pair's plane, ` : ''}so they couple broadside, more strongly than traces side by side on one layer. Route them crossing at right angles, offset them sideways, or put a ground pour or plane between the two layers.${b.stackupFrom === 'assumed' ? ' The file has no stackup of its own, so the layer spacing is assumed.' : ''}`,
      nets: [pair.p, pair.n], layer: e.layer, at: e.at,
    });
  }
  return out;
}

/**
 * A memory bus is dozens of nets routed the same way: the same finding on three or more of them is one
 * finding, naming them, rather than a page of copies.
 */
export function groupSingles(fs: Finding[], intent: Intent): Finding[] {
  const label = new Map(intent.singles.filter((x) => isSE(x.role.kind)).map((x) => [x.net, x.role.label]));
  const groups = new Map<string, Finding[]>();
  for (const f of fs) {
    if (f.rule === 'impedance' || f.nets.length !== 1 || !label.has(f.nets[0])) continue;
    const rest = f.title.startsWith(`${f.nets[0]}: `) ? f.title.slice(f.nets[0].length + 2) : null;
    if (rest === null) continue;
    const k = `${f.rule}|${f.severity}|${label.get(f.nets[0])}|${rest.replace(/[\d.]+/g, '#')}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  const drop = new Set<Finding>(), add: Finding[] = [];
  for (const [k, g] of groups) {
    if (g.length < 3) continue;
    g.forEach((f) => drop.add(f));
    const names = g.map((f) => base(f.nets[0]));
    add.push({ ...g[0], title: `${g.length} ${k.split('|')[2]} nets, such as ${g[0].title}`, detail: `${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}. ${g[0].detail}`, nets: g.flatMap((f) => f.nets) });
  }
  return [...fs.filter((f) => !drop.has(f)), ...add];
}

/**
 * Parts marked "do not populate" are options: the pads are there, the part is not. One of them can neither
 * cause a mistake (two 0 Ω links that would cross SDA and SCL) nor be the wrong part (a crystal nobody fits).
 * What is only true with them fitted becomes a note. What only shows once they are gone is not told: a
 * pull-up left off was left off on purpose.
 */
export function unlessUnfitted(all: Finding[], fitted: Finding[]): Finding[] {
  const titles = new Set(fitted.map((f) => f.title));
  return all.map((f) => {
    if ((f.severity !== 'fail' && f.severity !== 'warn') || titles.has(f.title)) return f;
    // The same finding with another number or another part in it: the nearest capacitor is the unfitted one.
    const same = fitted.find((g) => g.rule === f.rule && (g.severity === 'fail' || g.severity === 'warn') && g.title.split(':')[0] === f.title.split(':')[0] && g.nets.join() === f.nets.join());
    if (same) return f;
    return { ...f, severity: 'info' as const, detail: `Only if the parts marked "do not populate" are fitted: ${f.detail}` };
  });
}

export function checkBoard(b: Board, intent: Intent): Finding[] {
  // Copper rules see every pad. Circuit rules hold only for the parts that will be on the board.
  const fitted = b.parts.some((p) => p.dnp) ? { ...b, parts: b.parts.filter((p) => !p.dnp) } : null;
  const fit = (rule: (x: Board) => Finding[]) => guard(() => (fitted ? unlessUnfitted(rule(b), rule(fitted)) : rule(b)));
  const once = new Set<string>();
  const first = (f: Finding) => { const k = `${f.severity}|${f.title}|${f.detail}|${f.at?.x},${f.at?.y}`; return !once.has(k) && !!once.add(k); };
  // One mistake seen by two rules is one finding: an enable ("EN is not connected", "EN left floating"), and the
  // pad under a chip ("exposed pad not connected", "power pin GND is not connected", at the same spot).
  const openPin = (fs: Finding[]) => {
    const said = new Set(fs.flatMap((f) => (/ is not connected$/.test(f.title) ? [f.title.replace(/ is not connected$/, '')] : [])));
    const who = (f: Finding) => `${f.severity}|${f.title.split(': ')[0]}`;
    const pads = new Set(fs.filter((f) => /: exposed pad not connected$/.test(f.title)).map(who));
    // A regulator with nothing on its input or output, said by the check that reads its pins and by the one that reads its nets.
    const bare = new Set(fs.flatMap((f) => (/: no (input|output) capacitor on /.test(f.title) ? [f.title.replace(/: no (input|output) capacitor on /, ': no capacitor on ')] : [])));
    const padded = new Set<string>();
    // A diode or transistor the wrong way round, said by the check that goes by supply names and by the one that goes by what is beside it.
    const turned = new Map<string, Finding>();
    for (const f of fs) { const ref = f.rule === 'wiring' && /reversed|source and drain|one-way TVS with its band|: cathode on /.test(f.title) ? f.title.split(/[ :]/)[0]! : ''; if (ref && !turned.has(ref)) turned.set(ref, f); }
    const twice = (f: Finding) => f.rule === 'wiring' && /reversed|source and drain swapped$/.test(f.title) && (turned.get(f.title.split(/[ :]/)[0]!) ?? f) !== f;
    return fs.filter((f) => !twice(f) && !(/: exposed pad not connected$/.test(f.title) && (padded.has(f.title) || !padded.add(f.title))) && !bare.has(f.title) && !(/ left floating$/.test(f.title) && said.has(f.title.replace(/ left floating$/, ''))) && !(/: power pin \S+ is not connected$/.test(f.title) && pads.has(who(f))));
  };
  return weighDoubt(b, groupSingles(openPin(unlessReordered([...guard(() => copperOpen(b)), ...fit(supplyOnSignal), ...fit(nanoAnalogOnly), ...fit(overLimit), ...fit(gateLimit), ...guard(() => pairImpedance(b, intent)), ...guard(() => singleImpedance(b, intent)), ...guard(() => insertionLoss(b, intent)), ...guard(() => viaStubs(b, intent)), ...guard(() => returnVias(b, intent)), ...guard(() => planeGaps(b, intent)), ...guard(() => pairCoupling(b, intent)), ...guard(() => crosstalk(b, intent)), ...guard(() => broadside(b, intent)), ...guard(() => pairLength(b, intent)), ...guard(() => laneSkew(b, intent)), ...fit((x) => acCaps(x, intent)), ...fit((x) => decoupling(x, intent)), ...fit((x) => capMounting(x, intent)), ...guard(() => railPlanes(b)), ...guard(() => planeEdge(b, intent)), ...guard(() => pourStitching(b)), ...fit(esdPlacement), ...guard(() => thermalVias(b)), ...guard(() => ddrMatching(b, intent)), ...fit(usbC), ...fit(crystals), ...guard(() => antennas(b)), ...fit(regulators), ...fit(mcuPins), ...fit(programming), ...fit(strapping), ...fit(basics), ...fit(capRatings), ...fit(feedbackDividers), ...guard(() => mainsSpacing(b)), ...fit(traceCurrent), ...guard(() => traceWidths(b, intent, b.widths)), ...fit(wiring), ...fit(values), ...guard(() => fabLimits(b)), ...fit(protection), ...fit(ioLevels), ...fit(feeds), ...fit(vcaps), ...fit(opamps), ...fit(ownCaps), ...fit(sameAddress), ...fit(deadPullups), ...fit(openEnds), ...fit(autoReset), ...fit(partNumbers), ...fit(orderedAs), ...fit(packages), ...guard(() => connectorEdges(b)), ...fit(modules), ...fit(crossed), ...fit(levels), ...fit(sharedLines), ...fit(families), ...fit(radio), ...fit(silent), ...fit(backwards), ...fit(pinOrder)].filter(first))), intent));
}
