// Two chips driving one line: converters whose switch nodes carry the same net name, and an interrupt output that
// cannot be open drain on a line meant to be shared.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { type Finding } from './rules';
import { ident, ohms, pinNames } from './design';
import { railVolts } from './ratings';
import { gnd } from './pinouts';
import { copies } from './copies';

const live = (n?: string | null): n is string => !!n && !/^unconnected-/i.test(n);
const who = (p: Part) => `${p.ref}${p.value ? ` (${p.value})` : ''}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const on = (p: Part, n: string) => p.pads.some((q) => q.net === n);
const other = (p: Part, n: string) => p.pads.find((q) => live(q.net) && q.net !== n)?.net;

/** Two converters' switch pins on one net, each with its own inductor to its own output. */
function joinedSwitches(b: Board): Finding[] {
  const out: Finding[] = [];
  const by = new Map<string, Map<Part, Pad>>();
  for (const p of b.parts) {
    if (!/^(U|IC|PS|VR|REG)\d/i.test(p.ref)) continue;
    for (const q of p.pads) if (live(q.net) && !gnd(q.net) && railVolts(q.net) === null && pinNames(q).some((t) => /^(SW|LX|PH|PHASE)$/.test(t))) by.set(q.net, (by.get(q.net) ?? new Map()).set(p, q));
  }
  for (const [net, chips] of by) {
    if (chips.size < 2) continue;
    const coils = b.parts.filter((p) => /^L\d/i.test(p.ref) && on(p, net)), rails = [...new Set(coils.map((l) => other(l, net)).filter(live))];
    if (coils.length < 2 || rails.length < 2) continue;
    const [first] = chips.values(), us = [...chips.keys()];
    out.push({ rule: 'power', severity: 'fail', title: `${list(us.map((u) => u.ref))}: switch pins joined on ${base(net)}`,
      detail: `${list(us.map(who))} are separate converters, but their switch pins share the net ${base(net)}, together with ${list(coils.map((l) => l.ref))}, which feed ${list(rails.map(base))}. Each time one converter switches on, it drives the others' inductors too, so no output holds its own voltage and a lower one can be pushed far above it. This usually comes from the same net label on both circuits. Give each switch node its own name.`,
      nets: [net], at: first!.at });
  }
  return out;
}

/** Sensors whose interrupt outputs are push-pull with no open-drain setting (LIS3DH, LIS2DH12 and ADXL343/345 datasheets). */
const PUSH_PULL = /LIS3DH|LIS2D[EH]12|ADXL34[35]/i;
/** A processor's port pin: its INT is an input, there to listen to the line. */
const PORT = /^(P[A-K]\d{1,2}|R[A-K]\d|GPIO_?\d+|IO\d+|GP\d+|P\d\.\d+|PC?INT\d+)$/;
const INT = /^~?\{?N?(INT[AB]?_?\d?|IRQ|ALERT|ALRT|DRDY)N?\}?$/;
function sharedInterrupt(b: Board): Finding[] {
  const out: Finding[] = [];
  const rs = b.parts.filter((p) => /^R\d/i.test(p.ref) && p.pads.length === 2);
  for (const p of b.parts.filter((x) => PUSH_PULL.test(ident(x)) && x.pads.length >= 8 && !/MODULE|BREAKOUT/i.test(ident(x)))) {
    for (const q of p.pads) {
      if (!live(q.net) || gnd(q.net) || railVolts(q.net) !== null || !pinNames(q).some((t) => /^INT_?[12]$/.test(t))) continue;
      const far = rs.filter((r) => on(r, q.net) && (ohms(r.value) ?? 1e9) <= 1000).map((r) => other(r, q.net)).filter((n): n is string => live(n) && !gnd(n) && railVolts(n) === null);
      const nets = [q.net, ...far];
      const chips = b.parts.filter((x) => x !== p && x.pads.length < 60 && /^(U|IC)\d/i.test(x.ref) && x.pads.some((y) => nets.includes(y.net) && y.type !== 'input' && pinNames(y).some((t) => INT.test(t)) && !pinNames(y).some((t) => PORT.test(t)) && !x.pads.some((z) => pinNames(z).some((t) => PORT.test(t)))));
      // A pull-up on a line that leaves the board: it was meant for open-drain outputs on both sides.
      const pull = rs.find((r) => nets.some((n) => on(r, n)) && r.pads.some((y) => (railVolts(y.net) ?? 0) > 0));
      const plug = b.parts.find((x) => /^(J|P|CN|CON|X)\d/i.test(x.ref) && nets.some((n) => on(x, n)));
      if (!chips.length && !(pull && plug)) continue;
      const shares = chips.length ? list(chips.map(who)) : `${who(plug!)}, with ${pull!.ref} (${pull!.value}) pulling it up`;
      out.push({ rule: 'wiring', severity: 'warn', title: `${who(p)}: push-pull ${pinNames(q)[0]} on shared line ${base(q.net)}`,
        detail: `${base(q.net)} also goes to ${shares}, so it looks like an interrupt line that several chips pull low. ${p.ref}'s ${pinNames(q)[0]} is always push-pull, with no open-drain setting: it drives the line high as well as low, against any other chip that pulls it the other way. That chip's interrupts are then lost, and the two outputs short each other. Give ${p.ref} its own line to the processor, or put a diode or transistor in between.`,
        nets: [q.net], at: q.at });
    }
  }
  return out;
}

export function sharedLines(b: Board): Finding[] {
  // Copies of one board side by side carry the same net names on separate boards.
  return copies(b) ? [] : [...joinedSwitches(b), ...sharedInterrupt(b)];
}
