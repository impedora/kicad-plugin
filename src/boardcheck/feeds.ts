// Supply pins that nothing feeds. The board looks powered: the pin has a net, the net has a rail's name and a
// capacitor, and the netlist is routed exactly as drawn. But the capacitor is in series with the supply instead of
// beside it, or the rail's label is on the chip and its capacitors and nowhere else.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { farads, ident, ohms, pinNames } from './design';
import { railVolts } from './ratings';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
/** Pins that take a supply from outside; not a regulator's own nodes (VCAP, VREG, DVDD, VCORE, BST, VCP). */
const SUPPLY = /^(A|IO|P)?V(CC|DD)(A|IO|Q|INT|D|33|[RT])?\d*$|^VBAT$|^V\+$/;
/** Microcontrollers whose VDD, VCC, AVCC, VDDA and VBAT are always inputs. */
const MCU = /ATMEGA|ATTINY|AT90|STM32[FGLUC]\d/i;
/** Boards and modules soldered on: their supply pins may be outputs, whatever the symbol says. */
const BOARD = /NUCLEO|ARDUINO|TEENSY|PICO|XIAO|FEATHER|DEVKIT|DEV_?BOARD|NODEMCU|WEMOS|LOLIN|D1.?MINI|SUPER.?MINI|PRO.?MICRO|PRO.?MINI|QT.?PY|KB2040|ITSY|BLACK.?PILL|BLUE.?PILL|SHUTTLE|BREAKOUT|MODUL|RASPBERRY|TTGO|LILYGO/i;
const twoPin = (p: Part, re: RegExp) => re.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2;
const list = (xs: string[], n = 6) => `${xs.slice(0, n).join(', ')}${xs.length > n ? ' and more' : ''}`;

export function feeds(b: Board): Finding[] {
  const out: Finding[] = [];
  // KiCad 5 files carry no pin types, and a board with no connector, battery or regulator output is a fragment.
  if (b.legacy || !b.parts.some((p) => /^(J|P|CN|BT|PS|USB)\d/i.test(p.ref) || p.pads.some((q) => q.type === 'power_out' && live(q.net)))) return out;
  const on = new Map<string, { p: Part; q: Pad }[]>();
  for (const p of b.parts) for (const q of p.pads) if (live(q.net)) (on.get(q.net) ?? on.set(q.net, []).get(q.net)!).push({ p, q });
  const takes = (p: Part, q: Pad) => q.type === 'power_in' && SUPPLY.test(pinNames(q)[0] ?? '') && !BOARD.test(ident(p));

  // A capacitor in series: everything on the pin's net is a capacitor, and one of them goes on to a supply.
  const told = new Set<string>();
  for (const u of b.parts.filter((p) => /^(U|IC|J)\d/i.test(p.ref))) {
    const bad = u.pads.filter((q) => live(q.net) && takes(u, q) && !GND.test(base(q.net))).map((q) => {
      const rest = on.get(q.net)!.filter((x) => x.p !== u);
      if (!rest.length || !rest.every((x) => twoPin(x.p, /^C\d/)) || on.get(q.net)!.some((x) => x.p === u && x.q.type !== 'power_in')) return null;
      const far = rest.map((x) => ({ c: x.p, n: x.p.pads.find((y) => live(y.net) && y.net !== q.net)?.net ?? '' }));
      const up = far.find((x) => (railVolts(x.n) ?? 0) > 0);
      return up && far.every((x) => GND.test(base(x.n)) || (railVolts(x.n) ?? 0) > 0) ? { q, up } : null;
    }).filter((x) => x !== null);
    if (!bad.length) continue;
    for (const x of bad) told.add(x.q.net);
    const names = [...new Set(bad.map((x) => pinNames(x.q)[0]))], caps = [...new Set(bad.map((x) => x.up.c.ref))], r = base(bad[0].up.n), one = bad.length === 1;
    out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): ${one ? names[0] : `${bad.length} supply pins`} fed only through ${caps.length === 1 ? 'a capacitor' : 'capacitors'}`, detail: `${one ? `The only thing between ${u.ref}'s ${names[0]} pin and ${r} is` : `Pads ${list(bad.map((x) => x.q.num))} of ${u.ref} (${names.join(', ')}) reach ${r} only through`} ${list(caps)}. A capacitor passes no direct current, so ${one ? 'the pin gets' : 'they get'} no supply. A decoupling capacitor goes beside the supply, not in it: the pin straight on ${r}, and the capacitor from the pin to ground.`, nets: [...new Set(bad.map((x) => x.q.net))], at: bad[0].q.at });
  }

  // A rail with only consumers on it: supply and input pins, capacitors, pull-ups. No regulator, connector, switch,
  // ferrite, diode, test point or other chip's output that could be its source.
  for (const [net, all] of on) {
    if (told.has(net) || GND.test(base(net))) continue;
    const pins = all.filter((x) => /^(U|IC)\d/i.test(x.p.ref) && takes(x.p, x.q));
    if (!pins.length || all.every((x) => x.p === pins[0].p)) continue;
    const named = (railVolts(net) ?? 0) >= 2.4;
    if (!named && !pins.some((x) => MCU.test(x.p.value))) continue;
    const consumer = (x: { p: Part; q: Pad }) => pins.includes(x) || twoPin(x.p, /^C[A-Z_]*\d/i) || (twoPin(x.p, /^R[A-Z_]*\d/i) && (ohms(x.p.value) ?? 0) >= 1000)
      || (/^(U|IC)\d/i.test(x.p.ref) && x.q.type === 'input' && !BOARD.test(ident(x.p)) && !/^\+?\d+V|^V(IN|OUT|BUS|SYS)|OUT$/.test(pinNames(x.q)[0] ?? ''));
    if (!all.every(consumer) || b.zones.some((z) => z.net === net && !b.copper.includes(z.layer))) continue;
    const who = [...new Set(pins.map((x) => x.p))], u = who[0], fn = [...new Set(pins.filter((x) => x.p === u).map((x) => pinNames(x.q)[0]))];
    const v = railVolts(net);
    const same = named ? [...on.keys()].filter((m) => m !== net && railVolts(m) === v && on.get(m)!.some((x) => !consumer(x) && !twoPin(x.p, /^[CR]\d/))) : [];
    // One name on two nets: a local label inside a sheet (/Audio/+3V3) beside the board's +3V3. Told by the full name.
    const twin = same.find((m) => base(m) === base(net)), full = (n: string) => n.replace(/^\//, '');
    const alike = [...new Set(same.map((m) => (twin ? full(m) : base(m))))], me = twin ? full(net) : base(net);
    out.push({ rule: 'mcu', severity: 'fail', title: named ? `${me}: nothing feeds it (${list(who.map((p) => p.ref), 3)})` : `${u.ref} (${u.value}): nothing feeds ${fn.join(', ')}`, detail: `${named ? `${me} powers ${list(who.map((p) => `${p.ref} (${p.value})`), 4)}, but` : `${u.ref}'s ${fn.join(', ')} ${fn.length === 1 ? 'is' : 'are'} on ${base(net)}, and`} the only other parts on that net are ${all.some((x) => /^R/i.test(x.p.ref)) ? 'capacitors and pull-ups' : 'capacitors'}: no regulator, connector or other supply reaches it, so ${who.length === 1 ? `${u.ref} has` : 'they have'} no power there.${twin ? ` The board's ${full(twin)} is another net: a label inside a sheet is local to it, so ${me} is not joined to it whatever its name says. Use a power symbol or a global label there, or bring the rail in through a sheet pin.` : alike.length ? ` The board also has ${list(alike, 3)}: if that is the rail meant, the two labels are spelled differently and are not connected.` : named ? ' Join it to the regulator or connector that supplies it.' : ` Join it to the chip's supply${/AVCC|VDDA/.test(fn[0]) ? ' (through a ferrite bead or a small inductor if you want it filtered)' : ''}.`}`, nets: [net], at: pins[0].q.at });
  }
  return out;
}

/** The core regulator's capacitors on an STM32F2/F4/F7/H7: how many microfarads, and whether the pin was tied to a supply. */
export function vcaps(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => /^(U|IC)\d/i.test(p.ref) && /STM32(F2|F4|F7|H7)/i.test(p.value))) {
    const pins = u.pads.filter((q) => live(q.net) && /^VCAP/.test(pinNames(q)[0] ?? ''));
    // With the internal regulator bypassed, VCAP takes 1.2 V from outside and wants 100 nF.
    if (!pins.length || u.pads.some((q) => /BYPASS_REG/.test(pinNames(q)[0] ?? '') && live(q.net) && !GND.test(base(q.net)))) continue;
    const high = pins.find((q) => (railVolts(q.net) ?? 0) > 1.5);
    if (high) {
      out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): ${pinNames(high)[0]} on ${base(high.net)}`, detail: `${pinNames(high)[0]} is the output of the chip's internal core regulator, about 1.2 V, and it is wired to ${base(high.net)}. That puts ${railVolts(high.net)} V straight on the core, far above its limit, and destroys the chip at power-up. VCAP goes to its own capacitor to ground and to nothing else.`, nets: [high.net], at: high.at });
      continue;
    }
    for (const net of new Set(pins.map((q) => q.net))) {
      const caps = b.parts.filter((p) => twoPin(p, /^C\d/) && p.pads.some((q) => q.net === net) && p.pads.some((q) => GND.test(base(q.net))));
      const f = caps.map((c) => farads(c.value));
      if (!caps.length || f.some((x) => x === null)) continue;
      const tot = (f as number[]).reduce((s, x) => s + x, 0), q = pins.find((x) => x.net === net)!;
      if (tot >= 1.5e-6) continue;
      out.push({ rule: 'mcu', severity: tot < 0.5e-6 ? 'fail' : 'warn', title: `${u.ref} (${u.value}): only ${+(tot * 1e6).toFixed(2)} µF on ${pinNames(q)[0]}`, detail: `${pinNames(q)[0]} is the output of the chip's internal core regulator, and ${caps.map((c) => `${c.ref} (${c.value})`).join(' and ')} ${caps.length === 1 ? 'is' : 'are'} all the capacitance on it. ST asks for 2.2 µF on each pin when the package has two VCAP pins, and 4.7 µF when it has one, ceramic, right at the pin: with less, the core supply is not stable and the chip resets, hangs or does not start. It is not a decoupling pin, so 100 nF is not enough.`, nets: [net], at: q.at });
    }
  }
  return out;
}
