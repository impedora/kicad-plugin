// Mistakes that makers found on their own boards after Board check had passed them: a USB-C socket whose ground pins
// join only each other, a sensor turned by one pin so that its SDA sits on the supply, a 5-pin regulator on a 6-pad
// land, a reset diode the wrong way round, a CJ431 on a TL431's pins, a boost converter with nothing on its switch
// pin, and gates of a CMOS chip left open.
import type { Board, Part, Pad } from './board';
import { base } from './intent';
import { type Finding } from './rules';
import { pinNames, ident, ohms } from './design';
import { gnd, supply } from './pinouts';
import { railVolts } from './ratings';

const live = (n?: string | null): n is string => !!n && !/^unconnected-/i.test(n);
const chip = (p: Part) => /^(U|IC|VR|PS)\d/i.test(p.ref);
const who = (p: Part) => `${p.ref}${p.value ? ` (${p.value})` : ''}`;
const named = (p: Part, re: RegExp) => p.pads.filter((q) => pinNames(q).some((t) => re.test(t)));

/** A connector whose ground pins share a net that nothing else is on, while the board has a ground. */
function groundless(b: Board): Finding[] {
  const out: Finding[] = [];
  const ground = b.nets.find((n) => gnd(n) && new Set(b.parts.filter((p) => p.pads.some((q) => q.net === n)).map((p) => p.ref)).size >= 4);
  if (!ground) return out;
  for (const p of b.parts.filter((x) => /^(J|P|CN|CON|USB|X)\d/i.test(x.ref))) {
    const usbc = p.pads.some((q) => q.num === 'A5') && p.pads.some((q) => q.num === 'B5');
    // A USB-C symbol often stacks its four ground pins on one, and names only that.
    const g = p.pads.filter((q) => pinNames(q).includes('GND') || (usbc && /^(A1|A12|B1|B12)$/.test(q.num))), nets = new Set(g.map((q) => q.net));
    if (g.length < 2 || nets.size !== 1 || !live(g[0]!.net) || gnd(g[0]!.net)) continue;
    const net = g[0]!.net;
    if (b.parts.some((x) => x !== p && x.pads.some((q) => q.net === net)) || b.zones.some((z) => z.net === net)) continue;
    // Something has to come in through it: a supply pin in use.
    if (!p.pads.some((q) => !g.includes(q) && live(q.net) && (/^(VBUS|VCC|VDD|VIN|5V|\+5V|3V3)$/.test(pinNames(q)[0] ?? '') || (usbc && /^[AB][49]$/.test(q.num))) && b.parts.some((x) => x !== p && x.pads.some((y) => y.net === q.net)))) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: its ground pins reach nothing but each other`, detail: `The ${g.length} GND pins of ${p.ref} are joined to one another on a net of their own (${base(net)}), and no other part is on it. The board's ground is ${base(ground)}. With no return path nothing plugged into ${p.ref} can power the board or talk to it. Put a ground symbol on that pin in the schematic.`, nets: [net, ground], at: g[0]!.at });
  }
  return out;
}

/** An I2C chip with its SDA or SCL pin on a supply or ground while the other line of the bus is on a signal. */
function strappedBus(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts.filter((x) => chip(x) && x.pads.length >= 5)) {
    const one = (re: RegExp) => { const qs = named(p, re); return qs.length === 1 ? qs[0]! : null; };
    const d = one(/^SDA$/), c = one(/^SCL$/);
    if (!d || !c || !live(d.net) || !live(c.net)) continue;
    const tied = (q: Pad) => gnd(q.net) || supply(q.net);
    if (tied(d) === tied(c)) continue;
    const bad = tied(d) ? d : c, good = bad === d ? c : d;
    // The bus name on the other line: the chip is meant to be on I2C, not strapped for SPI.
    if (!/SDA|SCL|I2C/i.test(base(good.net)) || !b.parts.some((x) => x !== p && x.pads.some((q) => q.net === good.net))) continue;
    const pin = bad === d ? 'SDA' : 'SCL', turned = (bad === d ? /SDA/i : /SCL/i).test(base(good.net));
    out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: ${pin} is on ${base(bad.net)}`, detail: `${p.ref}'s ${pin} pin (pad ${bad.num}) is tied to ${base(bad.net)}, while its ${bad === d ? 'SCL' : 'SDA'} pin is on ${base(good.net)}. The chip can never answer on the bus${gnd(bad.net) ? '' : `, and when it pulls ${pin} low it shorts ${base(bad.net)} to ground through itself`}.${turned ? ` ${base(good.net)} is one pin off: check the whole pinout against the datasheet, as the pins look turned by one.` : ''}`, nets: [bad.net, good.net], at: bad.at });
  }
  return out;
}

// Regulators and gates made with five leads in SOT-23, by their order numbers (TI's DBV says SOT-23, not how many pins).
const FIVE = /^(TPS7A0[23]\d*P?DBV|TLV7(55|33|02|0[03])\d*P?DBV|TPS7(6[39]|9[139])\d*P?DBV|LP(5907|2985)[A-Z0-9-]*(MF|DBV)|AP2112K|ME6211C|AP2204K|MIC5(219|205|504)|RT9013|RT9193|XC6220B|TLV62569DBV|MCP7383[12]T?-\w+\/OT|(SN)?74(LVC|AHC|AHCT|HCT?|AUP)1G(00|02|04|08|14|17|32|86|125|126)\w*(DBV|GV))/i;
/** A 5-lead SOT-23 on a 6-pad land: lead 5 lands on pad 6. */
function fiveOnSix(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts.filter(chip)) {
    const pads = p.pads.filter((q) => /^[1-6]$/.test(q.num));
    if (pads.length !== 6 || p.pads.some((q) => /^\d+$/.test(q.num) && +q.num > 6) || !/SOT-?23|TSOT/i.test(p.lib)) continue;
    const pn = [p.value, ...Object.entries(p.props ?? {}).filter(([k]) => /mpn|part.?(no|num)|mfr/i.test(k)).map(([, v]) => v)].find((v) => FIVE.test(v.trim()));
    if (!pn) continue;
    const five = pads.find((q) => q.num === '5')!, six = pads.find((q) => q.num === '6')!;
    if (!live(five.net) || five.net === six.net) continue;
    out.push({ rule: 'partno', severity: 'fail', title: `${who(p)}: a 5-pin part on a 6-pad footprint`, detail: `${pn} has five leads: three on one side and two, at the corners, on the other. ${p.ref}'s footprint (${p.lib.split(':').pop()}) has three pads on both sides, so lead 5 lands on pad 6 (${live(six.net) ? base(six.net) : 'not connected'}) and nothing touches pad 5, which carries ${base(five.net)}. Use the SOT-23-5 footprint.`, nets: [five.net], at: five.at });
  }
  return out;
}

/** A diode across a reset pull-up with its anode on the supply: it shorts the resistor out, so the delay is gone and reset is held high. */
function resetDiode(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const d of b.parts.filter((p) => /^D\d/.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2)) {
    const a = named(d, /^(A|ANODE)$/)[0], k = named(d, /^(K|C|CATHODE)$/)[0];
    if (!a || !k || (railVolts(a.net) ?? 0) <= 0 || !/(^|[^A-Z])N?(RST|RESET)N?B?\d*([^A-Z]|$)/i.test(base(k.net)) || /LED/i.test(ident(d))) continue;
    const across = (re: RegExp, n1: string, ok: (n: string) => boolean) => b.parts.find((p) => re.test(p.ref) && p.pads.some((q) => q.net === n1) && p.pads.some((q) => live(q.net) && q.net !== n1 && ok(q.net)));
    const r = across(/^R\d/, k.net, (n) => n === a.net), c = across(/^C\d/, k.net, gnd);
    if (!r || !c || (ohms(r.value) ?? 0) < 1000) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${who(d)}: reset diode reversed on ${base(k.net)}`, detail: `${r.ref} and ${c.ref} hold ${base(k.net)} low for a moment at power-up, and ${d.ref} is there to empty ${c.ref} when ${base(a.net)} goes off. That needs its cathode (the band) on ${base(a.net)}. Here its anode is, so it charges ${c.ref} at once, past ${r.ref}: the reset pulse never happens, and nothing can pull reset low without fighting the supply. Turn it round.`, nets: [a.net, k.net], at: a.at });
  }
  return out;
}

/** A CJ431 (REF 1, cathode 2, anode 3) wired as a TL431 in SOT-23 (cathode 1, REF 2), told by the divider: the resistor to ground sits on REF. */
function shunt431(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts.filter((x) => /^(U|IC|Q|D|VR)\d/i.test(x.ref) && /^CJ431/i.test(x.value) && x.pads.length === 3 && /SOT-?23/i.test(x.lib))) {
    const [one, two, three] = ['1', '2', '3'].map((n) => p.pads.find((q) => q.num === n));
    if (!one || !two || !three || !live(one.net) || !live(two.net) || one.net === two.net) continue;
    const low = (n: string) => b.parts.some((r) => /^R\d/.test(r.ref) && r.pads.some((q) => q.net === n) && r.pads.some((q) => q.net === three.net));
    if (!low(two.net) || low(one.net)) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: REF and cathode swapped`, detail: `A CJ431 in SOT-23 has REF on pin 1 and its cathode on pin 2. TI's TL431 in the same package has them the other way round, and ${p.ref} is wired like that: the divider that sets the voltage (${base(two.net)}) is on pin 2, the cathode. It never regulates. Swap pins 1 and 2, or fit a TL431 with the matching pinout.`, nets: [one.net, two.net], at: one.at });
  }
  return out;
}

/** A converter with its input and output in use and nothing on its switch pin. */
function openSwitch(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => chip(p) && /IP53\d\d|MT3608|TPS6(1|2|3)\d{3}|TPS5\d{4}|MP(1584|2307|2315|2359|23\d\d)|SY8\d{3}|LM259\d|LM267\d|TLV62\d{3}|AP6\d{4}|AP3\d{3}/i.test(p.value))) {
    const sw = named(u, /^(SW|LX)$/);
    if (!sw.length || sw.some((q) => live(q.net)) || !u.pads.some((q) => /power|passive|/.test(q.type ?? '') && supply(q.net)) || !u.pads.some((q) => gnd(q.net) || (q.fn ?? '') === '')) continue;
    if (new Set(u.pads.filter((q) => supply(q.net)).map((q) => q.net)).size < 2) continue;
    out.push({ rule: 'power', severity: 'fail', title: `${who(u)}: nothing on its switch pin`, detail: `${u.ref}'s ${pinNames(sw[0]!)[0]} pin (pad ${sw[0]!.num}) is not connected. A switching converter moves all its power through the inductor on that pin: without one there is no output. Add the inductor from the datasheet's circuit.`, nets: [], at: sw[0]!.at });
  }
  return out;
}

/** Inputs of a CMOS gate left open. */
function openGates(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => chip(p) && /^(SN|MC|CD|M|TC|NC7?)?(74(HC|HCT|AC|ACT|AHC|AHCT|LVC|LV|VHC|AUP)(?!H)\d*G?\d+|40(01|11|13|25|30|49|50|69|70|71|73|75|81|93|106))/i.test(p.value.trim()) && p.pads.length >= 5)) {
    if (!u.pads.some((q) => gnd(q.net)) || !u.pads.some((q) => supply(q.net))) continue;
    const open = u.pads.filter((q) => q.type === 'input' && !live(q.net) && pinNames(q).length > 0 && !/^(NC|DNC)$/.test(pinNames(q)[0]!));
    // A pin the schematic says to leave open carries the no-connect type, which reads "input+no_connect".
    if (!open.length) continue;
    out.push({ rule: 'mcu', severity: 'warn', title: `${who(u)}: ${open.length === 1 ? `input pin ${open[0]!.num} is` : `input pins ${open.map((q) => q.num).slice(0, 6).join(', ')} are`} left open`, detail: `A CMOS input with nothing on it drifts to the middle of the supply, where the gate draws extra current and can oscillate, which disturbs the gates of the same chip that are in use. Tie unused inputs to ground or the supply, and leave unused outputs open.`, nets: [], at: open[0]!.at });
  }
  return out;
}

export function silent(b: Board): Finding[] {
  return [...groundless(b), ...strappedBus(b), ...fiveOnSix(b), ...resetDiode(b), ...shunt431(b), ...openSwitch(b), ...openGates(b)];
}
