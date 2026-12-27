// Op-amps with their inputs swapped: the feedback goes to the + input, so the output runs to one supply and stays there.
// Positive feedback is also how a Schmitt trigger or an oscillator is drawn, so only shapes that are neither are told:
// the output straight on the + input, a resistor and a capacitor side by side from the output to it (an amplifier's
// feedback network), and a difference amplifier's four equal resistors.
import type { Board, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { farads, ident, ohms, pinNames } from './design';
import { railVolts } from './ratings';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
/** Dual and quad op-amps, which all share one pinout per package. No comparators: their outputs do go back to +. */
export const DUAL = /^(LM358|LM2904|LMV358|TL0[678]2|NE5532|SA5532|LM833|MCP60[02]2|MCP602\b|OPA2\d{3}|AD8606|AD8620|LM4558|[RJN][CJ]?[RM]?C?4558|NJM2068|TLV2372|TLV9002|TLV906[24]|TLC2272|LT1013|AD822|LMC6482|TSV912|TSV992)/i;
export const QUAD = /^(LM324|LM2902|LMV324|TL0[678]4|MCP60[02]4|OPA4\d{3}|TLV2374|TLV9004|TLV9064|TLC2274|LM837|AD8608|TSV914|TSV994)/i;
/** Single op-amps, by the numbers most boards use. */
export const SINGLE = /^(LM741|[UM]?[AC]?741|TL0[678]1|LF35[1367]|OP0?[27]7|NE5534|LMV321|TLV(23|90)\d1|MCP600[16]|OPA\d{3}|AD8(60|61|62|63)\d|LT1\d{3}|CA3140)/i;
const UNITS2: [string, string, string][] = [['1', '2', '3'], ['7', '6', '5']];
const UNITS4: [string, string, string][] = [...UNITS2, ['8', '9', '10'], ['14', '13', '12']];

export function opamps(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => /^(U|IC|OP|A)[A-Z]*\d/i.test(p.ref) && !/QFN|DFN|SON|SOT-?23/i.test(p.lib))) {
    const n = new Set(u.pads.filter((q) => /^\d+$/.test(q.num)).map((q) => q.num)).size;
    const units = n === 8 && DUAL.test(u.value) ? UNITS2 : n === 14 && QUAD.test(u.value) ? UNITS4 : null;
    if (!units) continue;
    const pad = (num: string) => u.pads.find((q) => q.num === num);
    // The symbol's own names, or the nets KiCad named after its pins, must agree on which input is which.
    const sign = (num: string) => { const q = pad(num); const t = q?.fn ? pinNames(q).join('') || q.fn : ''; const m = t.match(/[+-](?=(_\d+)?$)/) ?? (!t && q ? base(q.net).match(/^Net-\(.*-([+-])\)$/i)?.slice(1) : null); return m ? m[0] : null; };
    if (units.some(([, m, p]) => sign(m) === '+' || sign(p) === '-')) continue;
    const between = (a: string, z: string) => b.parts.filter((p) => p !== u && /^(R|C|RV|VR|POT|D|L)[A-Z_]*\d/i.test(p.ref) && p.pads.some((q) => q.net === a) && p.pads.some((q) => q.net === z));
    const resAt = (net: string) => b.parts.filter((p: Part) => /^R\d/.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2 && p.pads.some((q) => q.net === net));
    const bad: { o: string; m: string; p: string; how: string }[] = [];
    for (const [no, nm, np] of units) {
      const [o, m, p] = [no, nm, np].map((x) => pad(x)?.net ?? '');
      if (![o, m, p].every(live) || o === m || m === p || GND.test(base(o))) continue;
      if (o === p) {
        // The − input has a signal of its own, not just a strap to ground or a supply.
        if (!GND.test(base(m)) && !((railVolts(m) ?? 0) > 0) && b.parts.some((x) => x !== u && x.pads.some((q) => q.net === m))) bad.push({ o, m, p, how: 'straight on its + input' });
        continue;
      }
      if (between(o, m).length) continue;
      // A path to − in two steps (a T network, a pot's wiper) is negative feedback too.
      const step = new Set(b.parts.filter((x) => x !== u && /^(R|C|RV|VR|POT|D|Q|L)[A-Z_]*\d/i.test(x.ref) && x.pads.some((q) => q.net === o)).flatMap((x) => x.pads.map((q) => q.net)).filter((x) => live(x) && x !== o && !GND.test(base(x)) && !((railVolts(x) ?? 0) > 0)));
      if ([...step].some((s) => s !== p && between(s, m).length)) continue;
      const fb = between(o, p), r = fb.find((x) => /^R/i.test(x.ref) || /^(POT|VR)/i.test(x.ref)), c = fb.find((x) => /^C/i.test(x.ref) && (farads(x.value) ?? 1) < 1e-6);
      // A comparator's hysteresis: a megohm from the output, a few picofarads beside it to speed the edge, and the signal
      // coming in through a resistor of its own.
      if (r && c && (ohms(r.value) ?? 0) >= 470e3 && (farads(c.value) ?? 1) <= 22e-12 && resAt(p).some((x) => x !== r)) continue;
      if (r && c) { bad.push({ o, m, p, how: `to its + input through ${r.ref} (${r.value}) and ${c.ref} (${c.value})` }); continue; }
      // Four equal resistors, two on each input, and the − side not a plain divider from a supply: a difference amplifier.
      const rp = resAt(p), rm = resAt(m), v = [...rp, ...rm].map((x) => ohms(x.value));
      if (!r || rp.length !== 2 || rm.length !== 2 || v.some((x) => !x || Math.abs(x / v[0]! - 1) > 0.02)) continue;
      const ends = rm.map((x) => x.pads.find((q) => live(q.net) && q.net !== m)?.net ?? '');
      if (ends.every((e) => GND.test(base(e)) || (railVolts(e) ?? 0) > 0)) continue;
      bad.push({ o, m, p, how: `to its + input through ${r.ref} (${r.value}), one of the four equal resistors of a difference amplifier` });
    }
    if (!bad.length) continue;
    const x = bad[0];
    out.push({ rule: 'wiring', severity: 'fail', title: `${u.ref} (${u.value}): ${bad.length === 1 ? 'an op-amp has' : `${bad.length} op-amps have`} feedback on the + input`, detail: `The output on ${base(x.o)} goes back ${x.how}, and nothing goes back to the − input (${base(x.m)}). An amplifier or a buffer needs its feedback on −: on + the smallest error grows until the output sits at one supply and stays there. The two inputs look swapped${bad.length > 1 ? `, and the same on ${bad.length - 1} more of its amplifiers (outputs ${bad.slice(1).map((y) => base(y.o)).join(', ')})` : ''}: exchange the nets on the + and − pins. (A comparator with hysteresis is wired this way on purpose: if that is the plan, leave it.)`, nets: [x.o, x.p, x.m], at: pad(units.find(([no]) => pad(no)?.net === x.o)![2])!.at });
  }
  return out;
}
