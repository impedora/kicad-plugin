// An adjustable regulator's output, from its feedback divider: Vout = Vref × (1 + Rtop / Rbottom), with
// Rtop from the output to FB (or ADJ) and Rbottom from FB to ground. A divider that sets 3.6 V on a net
// named +3V3, or 5 V on +3V3 (top and bottom swapped), is a board that cooks what it powers.
//
// Only regulators whose reference the datasheet fixes, and that are known by their value, are checked;
// only a plain divider (one resistor to ground, one or more to one output net) is read; and only an
// output net whose name says its voltage is compared. Anything else is left alone, not guessed.
import type { Board, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { ohms, pinNames } from './design';
import { railVolts } from './ratings';

/** Datasheet references (V): the pin is FB, VFB or ADJ. Fixed-output versions (AMS1117-3.3) have none. */
const VREF: [RegExp, number][] = [
  [/LM317|LM1117.*ADJ|AMS1117.*ADJ|LD1117.*ADJ|NCP1117.*ADJ|AZ1117.*ADJ|LM1086.*ADJ|LM1085.*ADJ|SPX1117.*ADJ/i, 1.25],
  [/LM2596.*ADJ|LM2576.*ADJ|LM2575.*ADJ|LM2596S?-?ADJ/i, 1.23],
  [/XL4015|XL4016|XL4005|AP3012/i, 1.25],
  [/MP1584/i, 0.8],
  [/MP2307/i, 0.925],
  [/TPS5430|TPS5450/i, 1.221],
  [/TPS54331|TPS54531|TPS54560|TPS62130|TPS62133|TPS62160|TPS62162/i, 0.8],
  [/TPS563200|TPS562200|TPS563201/i, 0.768],
  [/TPS54202/i, 0.596],
  [/TPS56C215|TPS568215/i, 0.6],
  [/TX4139/i, 0.805],
  [/TLV62569|TLV62568|TLV62585|MT3608|SY8089|SY8088|SY8113|SY8205|RT8059|AP3441|MT2492/i, 0.6],
  [/AP6230\d|AP6220\d|AP6320\d|AP6321\d/i, 0.8],
  [/TPS61023/i, 0.595],
  [/TPS63020|TPS63021/i, 0.5],
  [/LMR33630|LMR36006|LMR36015/i, 1.0],
  [/LMR14030|LMR14020/i, 0.75],
];

const FB_PIN = /^(V?FB|ADJ|FB\/ADJ|ADJ\/GND|ADJUST|VADJ)$/i;
/** A feedback pin: by its name (FB, VFB, FB_13, V_{FB}), or, with no pin names, by the net KiCad named after it (Net-(U3-VFB), FB_5V). */
const isFb = (q: { fn?: string; net: string }) => {
  const names = pinNames(q).map((t) => t.replace(/[_{}~]/g, ''));
  if (names.length) return names.some((t) => FB_PIN.test(t)) || FB_PIN.test((q.fn ?? '').trim());
  return /-V?FB\)$|(^|[/_])V?FB(_|\d|$)/i.test(q.net);
};
/** Every reference in the table and in common use lies between these: 0.2 V (LED drivers' sense) to 1.25 V (the LM317 family). */
const REF_MIN = 0.19, REF_MAX = 1.3;

export function vref(p: Part): number | null {
  const id = `${p.value} ${Object.values(p.props ?? {}).join(' ')}`;
  for (const [re, v] of VREF) if (re.test(id)) return v;
  return null;
}

/** An output net with no name of its own reaches its rail through a bridged solder jumper, a 0 Ω link or a ferrite bead: that rail's name says the voltage. */
function named(b: Board, net: string): string {
  if (railVolts(net) !== null) return net;
  const link = (p: Part) => {
    const ns = [...new Set(p.pads.map((q) => q.net).filter(Boolean))];
    if (ns.length !== 2 || !ns.includes(net)) return null;
    const ok = (/^(JP|SJ)\d/i.test(p.ref) && /Bridged|Closed/i.test(`${p.value} ${p.lib}`)) || (/^R\d/.test(p.ref) && ohms(p.value) === 0) || /^FB\d/.test(p.ref);
    return ok ? ns.find((n) => n !== net)! : null;
  };
  const to = b.parts.map(link).filter((n): n is string => !!n && railVolts(n) !== null);
  return to.length === 1 ? to[0] : net;
}

export function feedbackDividers(b: Board): Finding[] {
  const out: Finding[] = [];
  const resistors = b.parts.filter((p) => /^R\d/.test(p.ref) && p.pads.filter((q) => q.net).length === 2);
  const other = (r: Part, net: string) => r.pads.find((q) => q.net && q.net !== net)?.net ?? '';
  for (const u of b.parts.filter((p) => /^(U|IC|PS|VR)\d/i.test(p.ref))) {
    const ref = vref(u);
    const fbs = u.pads.filter((q) => q.net && isFb(q) && !GND.test(base(q.net)));
    for (const fb of fbs.filter((q, i) => fbs.findIndex((x) => x.net === q.net) === i)) {
      // FB straight on the output rail of a part with an adjustable output: it regulates the rail to its reference.
      // Fixed-output versions that take their output on FB (TPS62161/2/3, AP63203/5, a value with a voltage) and a net named for the feedback node (FB_5V) are left alone.
      const vr = railVolts(named(b, fb.net));
      if (ref !== null && vr !== null && vr > ref * 1.3 && !/FB|ADJ|SENSE|SNS/i.test(base(fb.net)) && !/TPS6216[123]|AP6320[2-9]|AP6220[2-9]|FIXED|-\d\.\d|-\d{2}\b|\d\.\dV/i.test(u.value)) {
        out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): FB on ${base(fb.net)}`, detail: `${u.ref}'s feedback pin sits straight on its output, ${base(fb.net)}, with no divider between. The regulator holds FB at its ${ref} V reference, so the rail comes up at ${ref} V, not ${vr} V. Put the divider in: Rtop from ${base(fb.net)} to FB, Rbottom from FB to ground, Vout = ${ref} × (1 + Rtop / Rbottom).`, nets: [fb.net], at: fb.at });
        continue;
      }
      const on = resistors.filter((r) => r.pads.some((q) => q.net === fb.net));
      const bottom = on.filter((r) => GND.test(base(other(r, fb.net))));
      const top = on.filter((r) => !GND.test(base(other(r, fb.net))));
      const outs = [...new Set(top.map((r) => other(r, fb.net)))];
      // A plain divider only: one to ground, the rest from one output net (in parallel).
      if (bottom.length !== 1 || !top.length || outs.length !== 1) continue;
      const rb = ohms(bottom[0].value), rts = top.map((r) => ohms(r.value) ?? 0);
      if (!rb || rts.some((v) => !v)) continue;
      const rt = 1 / rts.reduce((s, v) => s + 1 / v, 0);
      const out0 = named(b, outs[0]);
      const want = railVolts(out0);
      if (want === null || want <= 0) continue;
      if (ref === null) {
        // Not a part we know: the reference that divider would need tells. No regulator has one of 3 V.
        const need = want / (1 + rt / rb);
        if (need >= REF_MIN && need <= REF_MAX) continue;
        const parts = `${top.map((r) => r.ref).join(' ∥ ')} (${top.map((r) => r.value).join(' ∥ ')}) to ${base(out0)} and ${bottom[0].ref} (${bottom[0].value}) to ground`;
        out.push({
          rule: 'power', severity: 'warn',
          title: `${u.ref} (${u.value}): its divider needs a ${need < 0.1 ? need.toFixed(3) : need.toFixed(2)} V reference for ${base(out0)}`,
          detail: `${u.ref}'s ${pinNames(fb)[0] ?? 'feedback'} pin sits on ${parts}. For ${want} V out, that ratio needs a ${need.toFixed(2)} V reference (${want} / (1 + ${rt.toFixed(0)} / ${rb.toFixed(0)})), and regulators' references lie between about 0.2 and 1.25 V: the divider sets the wrong voltage, or one value is off by a factor. Check the reference in ${u.value}'s datasheet and set ${top.length === 1 ? top[0].ref : 'the top'} = ${bottom[0].ref} × (${want} / Vref − 1).`,
          nets: [fb.net, out0], at: fb.at,
        });
        continue;
      }
      const vout = ref * (1 + rt / rb);
      const off = vout / want - 1;
      if (Math.abs(off) <= 0.05) continue;
      const parts = `${top.map((r) => r.ref).join(' ∥ ')} (${top.map((r) => r.value).join(' ∥ ')}) to ${base(out0)} and ${bottom[0].ref} (${bottom[0].value}) to ground`;
      // Top and bottom swapped: the classic way to get the wrong voltage from the right resistors.
      const swapped = ref * (1 + rb / rt);
      const swap = Math.abs(swapped / want - 1) <= 0.05 ? ` Swapped, ${bottom[0].ref} on top and ${top[0].ref} at the bottom, it gives ${swapped.toFixed(2)} V: the two look exchanged.` : '';
      out.push({
        rule: 'power', severity: Math.abs(off) > 0.1 ? 'fail' : 'warn',
        title: `${u.ref} (${u.value}): its divider sets ${vout.toFixed(2)} V on ${base(out0)}`,
        detail: `${u.ref}'s ${pinNames(fb)[0] ?? 'feedback'} pin sits on ${parts}: with its ${ref} V reference that is ${ref} × (1 + ${rt.toFixed(0)} / ${rb.toFixed(0)}) = ${vout.toFixed(2)} V, ${off > 0 ? '+' : ''}${(off * 100).toFixed(0)}% from the ${want} V its name says.${swap} For ${want} V, ${top.length === 1 ? top[0].ref : 'the top'} should be ${Math.round(rb * (want / ref - 1))} Ω with ${bottom[0].ref} at ${bottom[0].value}.`,
        nets: [fb.net, out0], at: fb.at,
      });
    }
  }
  return out;
}
