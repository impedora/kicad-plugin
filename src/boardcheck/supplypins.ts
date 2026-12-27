// A microcontroller or another many-pin chip whose supply and ground pins sit on signals: its symbol was drawn from
// another package or another part of the family. An STM32G431 in LQFP64 had a door switch on VSS and a flow meter on
// VDD, with the board's ground and 3.3 V on two port pins. The pins come from KiCad's own library.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { known, roleOf } from './pinnames';
import { strip } from './pinouts';
import { samePin } from './libpins';
import { GND, isPower, type Finding } from './rules';

const words = (t: string) => t.toUpperCase().split(/[/_,(){}~ ]+/).filter(Boolean);
/** The symbol on the board calls the pin what the library calls it: whatever the net's name, the designer knew. */
const agrees = (q: Pad, name: string) => !!q.fn && (samePin(q.fn, name) || words(q.fn).some((w) => words(name).includes(w)) || /^(A|D|P)?(V(CC|DD|SS|IN|BAT)|GND)/i.test(q.fn));

export function supplyOnSignal(b: Board): Finding[] {
  const on = new Map<string, { p: Part; q: Pad }[]>();
  for (const p of b.parts) for (const q of p.pads) if (q.net) { const l = on.get(q.net); if (l) l.push({ p, q }); else on.set(q.net, [{ p, q }]); }
  /** A signal: no supply by its name, and no capacitor on it but a filter's, with its resistor. It has to go somewhere. */
  const signal = (net: string, u: Part) => {
    if (GND.test(base(net)) || isPower(base(net)) || /gnd|vss|vcc|vdd|vbat|\d+v\d*|power|unconnected|no_?connect/i.test(net)) return false;
    const at = on.get(net)!;
    return at.some((x) => x.p !== u) && !at.some((x) => /^(L|FB)\d/i.test(x.p.ref)) && (!at.some((x) => /^C\d/i.test(x.p.ref)) || (at.some((x) => /^R\d/i.test(x.p.ref)) && !/^net-\(/i.test(base(net)))) && new Set(at.map((x) => x.p)).size <= 6;
  };
  const out: Finding[] = [];
  for (const p of b.parts) {
    if (new Set(p.pads.map((q) => q.num)).size < 14 || strip(p)) continue;
    const t = known(p);
    // Memories in TSOP are numbered another way than the same chip in SOIC or DIP, which the library has.
    if (!t || (/(^|[^S])TSOP/i.test(p.lib) && !/^(STM|AT(MEGA|SAM|TINY|XMEGA)|PIC|ESP|RP2)/i.test(p.value))) continue;
    const wrong: { q: Pad; name: string; gnd: boolean }[] = [], swapped: { q: Pad; name: string }[] = [];
    for (const x of t.pins) {
      const q = p.pads.find((y) => y.num === x.num && y.net), r = roleOf(x, t.name);
      if (!q) continue;
      if (/^(AVSS|A?GND|V_?(SS|DD|CC)|DV|AV|IOV|DGND|PGND|USB_VDD|VREG_VIN)/i.test(x.name) && (r === 'G' || r === 'P') && !agrees(q, x.name) && signal(q.net, p)) wrong.push({ q, name: x.name, gnd: r === 'G' });
      else if (r === 'D' && !agrees(q, x.name) && GND.test(base(q.net))) swapped.push({ q, name: x.name });
    }
    if (new Set(wrong.map((w) => w.q.net)).size < 2) continue;
    const list = wrong.slice(0, 4).map((w) => `pin ${w.q.num} is ${w.name}, but it is on ${base(w.q.net)}`).join('; ');
    out.push({
      rule: 'wiring', severity: 'fail', nets: [...new Set(wrong.map((w) => w.q.net))], at: wrong[0]!.q.at,
      title: `${p.ref} (${p.value}): supply pins ${wrong.slice(0, 4).map((w) => w.q.num).join(', ')} are wired to signals`,
      detail: `In KiCad's library, on the ${t.name} with ${t.pins.length} pins, ${list}.${swapped.length ? ` The board's ground is on pin ${swapped.slice(0, 3).map((s) => `${s.q.num} (${s.name})`).join(', ')} instead.` : ''} The symbol was probably drawn for another package or another part of the family. Wired like this the chip gets no proper supply and the signals work against it: check every pin against the datasheet's table for this package.`,
    });
  }
  return out;
}
