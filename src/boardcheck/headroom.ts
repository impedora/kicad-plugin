// A regulator of the 1117 family run from a single lithium cell. It needs about a volt more at its input
// than it makes, and a cell gives 3.7 V for most of its charge: the board works on USB, where the charger passes 5 V
// on, and resets or never starts on its battery. No rail name shows it, because the net is often called +5V.
import type { Board, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { ident, ohms, pinNames } from './design';
import { fixedVolts } from './values';
import { railVolts } from './ratings';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
// Chargers for one cell, and those of them with an output that follows the cell when USB is unplugged.
const CHARGER = /TP40(54|56|57)|TC4056|[SLMH][TM]?C?4054|MCP7383[1-4]|MCP73871|BQ2407\d|BQ2409\d|CN3791/i;
const SHARED = /MCP73871|BQ2407\d/i;

/** Nets the cell feeds with nothing but a switch, a fuse, a bead, a diode or a P-FET in between, and the charger that holds the cell. */
function cellNets(b: Board): Map<string, Part> {
  const at = new Map<string, Part>();
  for (const c of b.parts.filter((p) => !p.dnp && CHARGER.test(p.value)))
    for (const q of c.pads) if (live(q.net) && !GND.test(base(q.net)) && pinNames(q).some((t) => /^V?_?BAT\d?$/i.test(t) || (SHARED.test(c.value) && /^OUT\d?$/i.test(t)))) at.set(q.net, c);
  for (let hop = 0; hop < 3; hop++) for (const p of b.parts) {
    if (p.dnp || p.pads.length > 8) continue;
    const diode = /^D\d/i.test(p.ref), fet = /^Q\d/i.test(p.ref);
    if (!diode && !fet && !/^(SW|S|F|FB)\d/i.test(p.ref) && !(/^R\d/i.test(p.ref) && ohms(p.value) === 0)) continue;
    const name = (q: Part['pads'][number]) => pinNames(q)[0] ?? '';
    const ends = p.pads.filter((q) => live(q.net) && !GND.test(base(q.net)) && (!fet || /^[SD]\d?$/.test(name(q))));
    const from = ends.find((q) => at.has(q.net) && (!diode || /^A/.test(name(q))));
    if (from) for (const q of ends) if (!at.has(q.net) && (!diode || /^[KC]/.test(name(q)))) at.set(q.net, at.get(from.net)!);
  }
  return at;
}

export function headroom(b: Board): Finding[] {
  const out: Finding[] = [];
  const cell = cellNets(b);
  if (!cell.size) return out;
  for (const u of b.parts) {
    if (u.dnp || !/1117/.test(u.value) || !/^(U|IC|VR|REG|PS)\d/i.test(u.ref)) continue;
    const vin = u.pads.find((q) => live(q.net) && pinNames(q).some((t) => /^V?_?(I|IN|INPUT)(_\d)?$/i.test(t))), vout = u.pads.find((q) => live(q.net) && pinNames(q).some((t) => /^V?_?(O|OUT|OUTPUT)(_\d)?$/i.test(t)));
    const c = vin && cell.get(vin.net);
    const makes = fixedVolts(u.value) ?? (vout ? railVolts(vout.net) : null);
    if (!vin || !vout || !c || makes === null || makes < 3) continue;
    const esp = b.parts.find((p) => p.pads.some((q) => q.net === vout.net) && /ESP32/i.test(ident(p)));
    out.push({
      rule: 'power', severity: esp ? 'fail' : 'warn', title: `${u.ref} (${u.value}): cannot make ${makes} V from the battery`,
      detail: `${u.ref} is fed from ${base(vin.net)}, which comes from a single lithium cell (${c.ref}, ${c.value}, charges it) whenever USB is unplugged: 4.2 V when full, about 3.7 V for most of its charge. A 1117 needs about 1.1 V more at its input than it makes, so ${base(vout.net)} falls to about 2.6 V.${esp ? ` ${esp.ref} (${esp.value}) needs at least 3.0 V: the board works on USB, then resets or does not start on the battery.` : ' Parts that need 3 V or more then stop, and an ADC that measures against it reads wrong, though all is well on USB.'} Use a regulator that needs only 0.1 to 0.3 V (AP2112K-3.3, TLV75533), or a buck-boost to use the whole charge.`,
      nets: [vin.net, vout.net], at: vin.at,
    });
  }
  return out;
}
