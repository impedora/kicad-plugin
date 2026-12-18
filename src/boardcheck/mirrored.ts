// Footprints drawn as a mirror image. Seen from the top, a chip's pins are numbered anticlockwise: pin 1 at a
// corner, down one side, along the bottom and back up the other. A footprint drawn from a bottom-view drawing, or
// flipped by a script that wrote the board, numbers them clockwise instead. Every net then reaches the right pad
// number, so nothing in the netlist looks wrong, but the real chip cannot be soldered to it: each pin sits over
// the pad of its mirror partner. The check walks the numbered pads in order around the part and looks at which
// way they turn. Bosch and other LGA sensors that number clockwise on purpose, and grid arrays, are left out.
import type { Board, Part, Pad, Pt } from './board';
import type { Finding } from './rules';

/** Footprints whose real parts number clockwise, or whose pins are not in one ring. */
const SKIP = /LGA|Clockwise|BGA|WLCSP|CSP|Array|Socket|Breakout|Module_Header|PinHeader|PinSocket/i;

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
  return (a / 2 / box) * (p.side === 'B' ? -1 : 1);
}
const centre = (ps: Pt[]) => ({ x: ps.reduce((s, q) => s + q.x, 0) / ps.length, y: ps.reduce((s, q) => s + q.y, 0) / ps.length });

export function mirrored(b: Board): Finding[] {
  const groups = new Map<string, Part[]>();
  for (const p of b.parts) {
    if (!/^(U|IC)\d/i.test(p.ref) || SKIP.test(p.lib) || SKIP.test(p.value)) continue;
    // Pads on no net at all: a footprint not yet wired, or a mechanical part.
    if (!p.pads.some((q) => q.net)) continue;
    const w = winding(p);
    if (w === undefined || w <= 0.3) continue;
    const k = `${p.value}|${p.lib}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  return [...groups.values()].map((ps) => {
    const p = ps[0], refs = ps.map((x) => x.ref);
    const who = ps.length === 1 ? `${p.ref} (${p.value})` : `${ps.length} × ${p.value} (${refs.slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''})`;
    const fp = p.lib.split(':').pop();
    return {
      rule: 'wiring', severity: 'warn', nets: [], at: p.at,
      title: `${who}: footprint is mirrored, pins numbered clockwise`,
      detail: `Seen from the top, ${fp}'s pads run clockwise from pin 1, the mirror image of how a chip's pins are numbered (anticlockwise from pin 1). The nets still reach the right pad numbers, but the real ${p.value} would sit with each pin over its mirror partner's pad. This happens when a footprint is drawn from a bottom-view drawing, or flipped by a script. Check the land pattern against the top view in the datasheet. If this part really numbers its pins clockwise, ignore this.`,
    } satisfies Finding;
  });
}
