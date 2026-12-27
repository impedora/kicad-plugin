// Footprints drawn as a mirror image. Seen from the top, a chip's pins are numbered anticlockwise: pin 1 at a
// corner, down one side, along the bottom and back up the other. A footprint drawn from a bottom-view drawing, or
// flipped by a script that wrote the board, numbers them clockwise instead. Every net then reaches the right pad
// number, so nothing in the netlist looks wrong, but the real chip cannot be soldered to it: each pin sits over
// the pad of its mirror partner. The check walks the numbered pads in order around the part and looks at which
// way they turn. Bosch and other LGA sensors that number clockwise on purpose, and grid arrays, are left out.
// A footprint named for a standard package (SOIC-8, SOT-23) leaves no doubt, so there it fails. Two more drawings of
// that kind have no turn to look at: a SOT-23's three pads with 1 and 2 swapped, and two rows both numbered from the
// same end (5 across from 1, where 8 belongs), as a script that counts row by row draws them.
import type { Board, Part, Pad, Pt } from './board';
import type { Finding } from './rules';

/** Footprints whose real parts number clockwise, or whose pins are not in one ring. */
const SKIP = /LGA|Clockwise|-CW\b|Reverse|BGA|WLCSP|CSP|Array|Socket|Breakout|Module_Header|PinHeader|PinSocket|CONN|TO-?220|PLCC.*Plug|Mirrored|(?:^|:)(?:Hirose|BM\d+B\()/i;
/** Sensors whose pins run clockwise in the maker's drawing (and in KiCad's footprints), under any footprint name. */
const CLOCKWISE = /^(?:BM[EPIAGX]\d{3}|DPS3\d\d|VL53L|VL6180|APDS-?9960)/i;
/** A footprint named for a standard package, whose pins always run anticlockwise. */
const STANDARD = /^(?:(?:Texas|TI|Diodes|Analog|Infineon|Onsemi|Nexperia|Microchip|ST|Vishay)_(?:[A-Z]+\d+[A-Z]?_)?)?(?:P?DIP|SOIC|SOP|SO|SOJ|H?T?SSOP|H?[MV]SSOP|MSOP|[LT]?QFP|[VWUT]?QFN|[VWUT]?DFN|[VWUX]?SON|T?SOT-?23|SOT-?3[256]3|SC-?70)-?\d*(?:[-_]|$)/i;
const THREE = /^(?:T?SOT-?23(?:-3)?|SOT-?323(?:_SC-?70)?|SC-?70(?:-3)?)(?:_HandSoldering)?$/i;

/** The turn of pads 1..N around the part, seen from the top: below -0.3 anticlockwise, above +0.3 clockwise, between unclear. */
export function winding(p: Part): number | undefined {
  const num = new Map<number, Pad>();
  const c = centre(p.pads.map((q) => q.at));
  const dist = (q: Pad) => Math.hypot(q.at.x - c.x, q.at.y - c.y);
  for (const q of p.pads) {
    if (!/^\d+$/.test(q.num)) continue;
    const n = Number(q.num), had = num.get(n);
    // An exposed pad that shares a pin's number: keep the pad out on the ring.
    if (!had || dist(q) > dist(had)) num.set(n, q);
  }
  const far = Math.max(0, ...[...num.values()].map(dist));
  // The ring: pins 1, 2, 3... out at the edge, with no gap and no numbered pin left over but exposed pads inside it.
  const ring: Pt[] = [];
  for (let n = 1; num.has(n) && dist(num.get(n)!) >= 0.35 * far; n++) ring.push(num.get(n)!.at);
  const left = [...num.entries()].some(([n, q]) => n > ring.length && dist(q) >= 0.35 * far);
  if (ring.length < 5 || left) return undefined;
  let a = 0;
  for (let i = 0; i < ring.length; i++) { const u = ring[i], v = ring[(i + 1) % ring.length]; a += u.x * v.y - v.x * u.y; }
  const xs = ring.map((q) => q.x), ys = ring.map((q) => q.y);
  const box = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
  if (box <= 0) return undefined;
  // Board y runs down, so anticlockwise on screen is a negative area; a part on the back is seen mirrored.
  return (a / 2 / box) * (onBack(p) ? -1 : 1);
}
/** The side its pads are on: a footprint can say it is on the front and still have all its pads on the back. */
const onBack = (p: Part) => {
  const flat = p.pads.filter((q) => !q.drill), all = (l: string) => flat.length > 0 && flat.every((q) => q.layers.includes(l));
  return all('B.Cu') || (p.side === 'B' && !all('F.Cu'));
};
const centre = (ps: Pt[]) => ({ x: ps.reduce((s, q) => s + q.x, 0) / ps.length, y: ps.reduce((s, q) => s + q.y, 0) / ps.length });

/** Pads 1, 2 and 3 of a SOT-23 with 1 and 2 swapped: the lone pad is 3, but the way round is clockwise. */
function swapped(p: Part): boolean {
  if (p.pads.length !== 3) return false;
  const [a, z, c] = ['1', '2', '3'].map((n) => p.pads.find((q) => q.num === n)?.at);
  if (!a || !z || !c) return false;
  const far = (u: Pt, v: Pt) => Math.hypot(u.x - v.x, u.y - v.y);
  if (Math.abs(far(a, c) - far(z, c)) > 0.15) return false;
  const turn = (z.x - a.x) * (c.y - a.y) - (z.y - a.y) * (c.x - a.x);
  return turn * (onBack(p) ? -1 : 1) > 0.5;
}

/** Two rows of pads both numbered from the same end, so the second row runs the wrong way. */
export function sameEnd(p: Part): boolean {
  const at = new Map(p.pads.filter((q) => /^\d+$/.test(q.num)).reverse().map((q) => [Number(q.num), q.at]));
  const n = Math.max(0, ...at.keys()) & ~1, h = n / 2;
  if (h < 3) return false;
  const q = Array.from({ length: n }, (_, i) => at.get(i + 1));
  if (q.some((x) => !x)) return false;
  const o = q[0]!, e = q[h - 1]!, l = Math.hypot(e.x - o.x, e.y - o.y);
  if (l < 0.8) return false;
  const along = (x: Pt) => ((x.x - o.x) * (e.x - o.x) + (x.y - o.y) * (e.y - o.y)) / l;
  const across = (x: Pt) => ((x.x - o.x) * (e.y - o.y) - (x.y - o.y) * (e.x - o.x)) / l;
  const d = across(q[h]!);
  return Math.abs(d) > 1 && q.every((x, i) => (i < h ? Math.abs(across(x!)) < 0.15 : Math.abs(across(x!) - d) < 0.15 && Math.abs(along(x!) - along(q[i - h]!)) < 0.2));
}

/** Pins a standard footprint lacks: 12 pads, numbered 1 to 12, on a "QFN-16". */
function missing(p: Part): [number, number] | null {
  const says = Number(p.lib.split(':').pop()!.match(/^(?:P?DIP|SOIC|SOP|T?SSOP|MSOP|[LT]?QFP|[VWUT]?QFN)-?(\d+)(?:-1EP)?(?:_[\d.]+x[\d.]+mm.*)?$/i)?.[1] ?? 0);
  const nums = new Set(p.pads.filter((q) => /^\d+$/.test(q.num)).map((q) => Number(q.num)));
  // Pads left out on purpose leave gaps up to the last number; a footprint that stops short was drawn for another part.
  return says >= 6 && nums.size >= 3 && Math.max(...nums) < says ? [nums.size, says] : null;
}

/** Pins 2.54 mm apart and no DIP: a module's or a display's own numbering, which follows no rule. */
const module = (p: Part) => {
  const [a, z] = ['1', '2'].map((n) => p.pads.find((q) => q.num === n)?.at);
  return !!a && !!z && Math.hypot(a.x - z.x, a.y - z.y) > 2.4;
};

export function mirrored(b: Board): Finding[] {
  type Kind = 'turn' | 'swap' | 'rows' | 'few';
  const groups = new Map<string, { kind: Kind; sure: boolean; ps: Part[] }>();
  for (const p of b.parts) {
    const lib = p.lib.split(':').pop()!, sure = STANDARD.test(lib);
    if (!(sure ? /^(?!J|P\d|CN|CON|X\d|SW|K\d|H\d|MH|TP)/i : /^(U|IC)\d/i).test(p.ref) || SKIP.test(p.lib) || /RADIO_?MODULE/i.test(p.lib) || SKIP.test(p.value) || CLOCKWISE.test(p.value)) continue;
    // Pads on no net at all: a footprint not yet wired, or a mechanical part.
    if (!p.pads.some((q) => q.net)) continue;
    let kind: Kind | undefined;
    if (THREE.test(lib)) kind = swapped(p) ? 'swap' : undefined;
    else if ((winding(p) ?? 0) > 0.6 && (/DIP/i.test(lib) || !module(p))) kind = 'turn';
    else if (sure && sameEnd(p)) kind = 'rows';
    else if (missing(p)) kind = 'few';
    if (!kind) continue;
    const k = `${kind}|${p.value}|${p.lib}`;
    if (groups.has(k)) groups.get(k)!.ps.push(p); else groups.set(k, { kind, sure, ps: [p] });
  }
  return [...groups.values()].map(({ kind, sure, ps }) => {
    const p = ps[0], refs = ps.map((x) => x.ref);
    const name = p.value || p.lib.split(':').pop();
    const who = ps.length === 1 ? `${p.ref} (${name})` : `${ps.length} × ${name} (${[...refs].sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''})`;
    const fp = p.lib.split(':').pop();
    const kicad = "Use the footprint from KiCad's library, or the land pattern in the datasheet seen from the top.";
    const few = kind === 'few' ? missing(p)! : [0, 0];
    const [title, detail] = {
      turn: ['footprint is mirrored, pins numbered clockwise', `Seen from the top, ${fp}'s pads run clockwise from pin 1, the mirror image of how a chip's pins are numbered (anticlockwise from pin 1). The nets still reach the right pad numbers, but the real ${name} would sit with each pin over its mirror partner's pad. This happens when a footprint is drawn from a bottom-view drawing, or flipped by a script. ${sure ? kicad : 'Check the land pattern against the top view in the datasheet. If this part really numbers its pins clockwise, ignore this.'}`],
      swap: ['footprint is mirrored, pads 1 and 2 swapped', `Seen from the top with pad 3 on the right, a ${fp} has pad 1 above pad 2. Here they are the other way round, so the real ${name} gets pin 1's net on pin 2 and pin 2's on pin 1. ${kicad}`],
      rows: ['footprint has its second row numbered from the wrong end', `The pins of a ${fp} go down one side and back up the other, so the last pin sits across from pin 1. Here both rows are numbered from the same end, and the pins of the second row get each other's nets. ${kicad}`],
      few: [`footprint has only ${few[0]} of its ${few[1]} pins`, `${fp} is a package with ${few[1]} pins, but the footprint on the board has ${few[0]}. The real chip does not fit it, and some of its pins connect to nothing. ${kicad}`],
    }[kind];
    return { rule: 'wiring', severity: sure ? 'fail' : 'warn', nets: [], at: p.at, title: `${who}: ${title}`, detail } satisfies Finding;
  });
}
