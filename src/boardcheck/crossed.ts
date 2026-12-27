// Signals on the wrong pin: an SD card socket wired in another order, one net on a row of a microcontroller's pins, an
// STM32's SPI or I2C on pins that have no such function, a boost converter's inductor on its output, and the limit pins
// of chargers and power switches.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { type Finding } from './rules';
import { pinNames, displaySpi } from './design';
import { gnd, supply } from './pinouts';
import stm32 from './stm32buses.json';

const live = (n?: string | null): n is string => !!n && !/^unconnected-/i.test(n);
const chip = (p: Part) => /^(U|IC|VR|PS)\d/i.test(p.ref);
const who = (p: Part) => `${p.ref}${p.value ? ` (${p.value})` : ''}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** A microSD card's eight contacts, in the order its makers number them, and what each does in SD and in SPI mode. */
const CONTACTS = ['DAT2', 'DAT3 (CS)', 'CMD (MOSI)', 'VDD', 'CLK', 'VSS', 'DAT0 (MISO)', 'DAT1'];
/** Sockets whose footprint numbers the card's contacts 1 to 8. */
const MICRO_SD = /micro_?SD_|DM3(AT|BT|CS|D)|104031|47219|503398|MEM20\d\d|TF-?01A|TF-?015|TF-?PUSH/i;
/** Which contact a name (a net's or a pin's) belongs on, by index into CONTACTS. */
function contact(name: string): number | null {
  const t = name.toUpperCase();
  const hit = [
    /(^|[^A-Z])D(AT|ATA)?_?2(?!\d)/.test(t) && 0, /(^|[^A-Z])(CS|NSS|CSN|D(AT|ATA)?_?3)(?![\dA-Z])/.test(t) && 1, /(CMD|MOSI|COPI)(?![A-Z])/.test(t) && 2,
    /(CLK|SCK|SCLK)(?![A-Z])/.test(t) && 4, /(MISO|CIPO)(?![A-Z])|(^|[^A-Z])D(AT|ATA)?_?0(?!\d)/.test(t) && 6, /(^|[^A-Z])D(AT|ATA)?_?1(?!\d)/.test(t) && 7,
  ].filter((x): x is number => x !== false);
  return hit.length === 1 ? hit[0]! : null;
}
function sdSockets(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const j of b.parts) {
    const lib = j.lib.split(':').pop() ?? '';
    if (!MICRO_SD.test(lib) || /MOD(UL|_)|BREAKOUT/i.test(`${lib} ${j.value}`)) continue;
    const at = CONTACTS.map((_, i) => j.pads.filter((q) => q.num === String(i + 1)));
    if (at.some((q) => q.length !== 1)) continue;
    const pads = at.map((q) => q[0]!);
    // The symbol numbers the contacts otherwise: its names decide, and other checks compare those with the nets.
    if (pads.some((q, i) => { const c = pinNames(q).map(contact).find((x) => x !== null); return c !== undefined && c !== null && c !== i; })) continue;
    const role = pads.map((q) => (!live(q.net) || /^NET-\(/i.test(base(q.net)) ? null : gnd(q.net) ? 5 : supply(q.net) ? 3 : contact(base(q.net))));
    // Contacts 1 and 8 are spare in SPI mode, where they may be pulled up or tied off.
    const wrong = role.flatMap((r, i) => (r !== null && r !== i && !((i === 0 || i === 7) && (r === 3 || r === 5)) ? [i] : []));
    if (!wrong.length) continue;
    const swapped = role[2] === 6 && role[6] === 2 && wrong.length === 2;
    const csOff = wrong.length === 1 && wrong[0] === 0 && role[0] === 1 && !live(pads[1]!.net);
    // One odd name can be a name; a whole order cannot.
    const full = role[0] === 1 && role[1] === 2;
    if (!swapped && !csOff && !full && wrong.length < 3) continue;
    const say = (i: number) => `contact ${i + 1}, ${CONTACTS[i]}, is on ${base(pads[i]!.net)}`;
    out.push({
      rule: 'wiring', severity: 'fail',
      title: `${who(j)}: ${swapped ? 'MOSI and MISO swapped at the card' : csOff ? `chip select on contact 1, not 2` : 'card contacts wired in the wrong order'}`,
      detail: swapped
        ? `On ${j.ref}, ${list(wrong.map(say))}. A card listens on CMD and answers on DAT0, so CMD goes to the controller's MOSI and DAT0 to its MISO. Swap the two lines, unless your nets are named from the card's side.`
        : csOff
          ? `${j.ref}'s contact 1 is DAT2, which does nothing in SPI mode, and it carries ${base(pads[0]!.net)}. Contact 2 (DAT3) is the card's chip select, and it is not connected, so the card never enters SPI mode. Move ${base(pads[0]!.net)} to contact 2.`
          : `A microSD socket's contacts are 1 DAT2, 2 DAT3 (CS), 3 CMD (MOSI), 4 VDD, 5 CLK, 6 VSS, 7 DAT0 (MISO), 8 DAT1. On ${j.ref}, ${list(wrong.slice(0, 5).map(say))}. ${full ? 'That is the order of a full-size SD card, which has a second ground on contact 3 and so numbers the rest differently.' : 'The symbol was drawn in another order.'} The card cannot answer${role[3] !== 3 && role[3] !== null ? ', and it has no supply' : ''}. Renumber the symbol's pins, not the footprint.`,
      nets: [...new Set(wrong.map((i) => pads[i]!.net))], at: pads[wrong[0]!]!.at,
    });
  }
  return out;
}

const PORT = /^(P[A-K]\d{1,2}|GPIO_?\d+|IO\d+|GP\d+|P\d\.\d+)$/;
const port = (q: Pad) => pinNames(q).find((t) => PORT.test(t));
/** One net on many of a microcontroller's port pins, or on the pin it is named for and others beside it. */
function joinedPins(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => chip(p) && p.pads.length >= 20 && p.named !== 'nets')) {
    const by = new Map<string, Map<string, Pad>>();
    for (const q of u.pads) {
      const n = port(q);
      if (!n || !live(q.net) || gnd(q.net) || supply(q.net) || /NO_?CONN|^N\/?C$|^V[-+]$|^NET-\(/i.test(base(q.net))) continue;
      by.set(q.net, (by.get(q.net) ?? new Map()).set(n, q));
    }
    if (by.size < 4) continue;
    const bad = [...by].filter(([net, pins]) => pins.size >= 5 || (pins.size >= 2 && [...pins.keys()].some((n) => new RegExp(`(^|[^A-Z0-9])${n.replace('.', '\\.')}([^0-9]|$)`).test(base(net).toUpperCase()))));
    if (!bad.length) continue;
    const say = bad.map(([net, pins]) => `${list([...pins.keys()])} are all on ${base(net)}`);
    const n = bad.reduce((s, [, pins]) => s + pins.size, 0);
    out.push({
      // Two pins on one net alone may be meant: a maker ties a spare pin to a header's to offer both functions there.
      rule: 'mcu', severity: n > 2 ? 'fail' : 'warn', title: `${who(u)}: ${bad.length === 1 ? `${n} port pins joined on ${base(bad[0]![0])}` : `${n} port pins joined on ${bad.length} nets`}`,
      detail: `On ${u.ref}, ${say.slice(0, 4).join('; ')}${say.length > 4 ? '; and more' : ''}. Each of these pins has its own job, so one net for several of them is usually a label copied down a row, or wires that touch in the schematic. The signals that belong on the others reach nothing, and two outputs that disagree short each other. Give each pin its own net.`,
      nets: bad.map(([net]) => net), at: [...bad[0]![1].values()][0]!.at,
    });
  }
  return out;
}

const JOBS = stm32 as Record<string, Record<string, string>>;
const LETTER: Record<string, string> = { SCK: 'k', MOSI: 'o', MISO: 'i', SDA: 'd', SCL: 'c' };
const OTHER: Record<string, string> = { MOSI: 'MISO', MISO: 'MOSI', SDA: 'SCL', SCL: 'SDA' };
/** The pins wiring.ts already watches for a swapped pair. */
const WATCHED = /^P(A[67]|A1[34]|B[4-9]|B1[0145]|C[23]|C1[12])$/;
/** An SPI or I2C bus of an STM32, by its nets' names, whose lines all sit on pins that cannot carry them. */
function busPins(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => chip(p) && p.named !== 'nets')) {
    const jobs = JOBS[/STM32(W[BL]|[A-Z]\d)/i.exec(u.value)?.[1]?.toUpperCase() ?? ''];
    if (!jobs) continue;
    const buses = new Map<string, { q: Pad; pin: string; job: string }[]>();
    for (const q of u.pads.filter((x) => live(x.net))) {
      const t = base(q.net).toUpperCase(), pin = pinNames(q).find((x) => /^P[A-K]\d+$/.test(x));
      const m = /(^|[^A-Z])(SDA|SCL|SCK|SCLK|MOSI|COPI|MISO|CIPO)(?=\d|[^A-Z]|$)/.exec(t);
      // Lines driven by software on purpose, and buses that are not SPI or I2C but share the names.
      if (!pin || !m || /BIT_?BANG|(^|_)(BB|SOFT|SW)_|I2S|SAI|HX71|LCD|TFT|DISP/.test(t)) continue;
      const job = { SCLK: 'SCK', COPI: 'MOSI', CIPO: 'MISO' }[m[2]!] ?? m[2]!;
      if (/^S(DA|CL)$/.test(job) && displaySpi(b, q.net)) continue;
      const at = m.index + m[1]!.length, key = `${/^S(DA|CL)$/.test(job) ? 'I2C' : 'SPI'} ${t.slice(0, at)}|${t.slice(at + m[2]!.length)}`;
      buses.set(key, [...(buses.get(key) ?? []), { q, pin, job }]);
    }
    for (const [key, all] of buses) {
      // The same line twice is several buses under one name.
      if (all.length < 2 || new Set(all.map((x) => x.job)).size !== all.length) continue;
      const has = (pin: string, job: string) => (jobs[pin] ?? '').includes(LETTER[job]!);
      const kind = key.slice(0, 3), bad = all.filter((x) => !has(x.pin, x.job)), pair = all.filter((x) => OTHER[x.job]);
      const swapped = pair.length === 2 && pair.every((x) => !has(x.pin, x.job) && has(x.pin, OTHER[x.job]!));
      if (swapped ? pair.every((x) => WATCHED.test(x.pin)) : bad.length < all.length) continue;
      const on = (xs: typeof all) => list(xs.map((x) => `${base(x.q.net)} is on ${x.pin}`));
      out.push({
        rule: 'mcu', severity: swapped ? 'fail' : 'warn',
        title: swapped ? `${who(u)}: ${pair[0]!.job} and ${pair[1]!.job} swapped on ${pair[0]!.pin} and ${pair[1]!.pin}` : `${who(u)}: ${kind} on pins that have no such function`,
        detail: swapped
          ? `${on(pair)}, but on this chip ${pair.map((x) => `${x.pin} is ${OTHER[x.job]}`).join(' and ')}. The pins' functions are fixed, so the ${kind} hardware cannot use them this way round. Swap the two nets at ${u.ref}.`
          : `${on(bad)}. None of these pins has that function in ST's table of alternate functions, so the chip's ${kind} hardware cannot reach this bus. Only software that toggles the pins one by one could, slowly. If that isn't the plan, move the lines to one ${kind} block's own pins.`,
        nets: (swapped ? pair : bad).map((x) => x.q.net), at: (swapped ? pair : bad)[0]!.q.at,
      });
    }
  }
  return out;
}

const COIL = (p: Part) => /^(L|T|TR|TX|FB)\d/i.test(p.ref) || /induct|IND-|choke|_L_|\d\s*[uµn]H\b/i.test(`${p.lib} ${p.value}`);
/** A boost converter whose inductor goes from the switch pin to the output instead of from the input. */
function boostCoil(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => chip(p) && /MT3608|SX1308|SDB628|B628|XL6009|LM2577|LM2587|TPS61040|TPS61170|TPS55340|LM2731|LM2733|LT1930|AP3012|AP2008/i.test(p.value))) {
    const sw = u.pads.find((q) => /^(SW|LX|SWITCH)$/.test(pinNames(q)[0] ?? '') && live(q.net)), vin = u.pads.find((q) => /^(V?IN|VCC)$/.test(pinNames(q)[0] ?? '') && live(q.net));
    if (!sw || !vin) continue;
    const coils = b.parts.filter((p) => COIL(p) && p.pads.some((q) => q.net === sw.net));
    if (coils.length !== 1) continue;
    const far = [...new Set(coils[0]!.pads.filter((q) => live(q.net) && q.net !== sw.net).map((q) => q.net))];
    if (far.length !== 1 || far[0] === vin.net) continue;
    // The output is told by the feedback divider's top.
    const fb = u.pads.find((q) => /^V?FB$/.test(pinNames(q)[0] ?? '') && live(q.net));
    const top = fb && b.parts.some((r) => /^R\d/.test(r.ref) && r.pads.some((q) => q.net === fb.net) && r.pads.some((q) => q.net === far[0]));
    if (!top && !/OUT/i.test(base(far[0]!))) continue;
    out.push({ rule: 'power', severity: 'fail', title: `${who(u)}: its inductor is on the output, not the input`, detail: `${coils[0]!.ref} runs from ${u.ref}'s switch pin (${base(sw.net)}) to ${base(far[0]!)}, the output. A boost converter pulls current from its input through the inductor: ${coils[0]!.ref} belongs between ${base(vin.net)} and ${base(sw.net)}, with the diode from ${base(sw.net)} to ${base(far[0]!)}. As drawn, nothing feeds the output.`, nets: [sw.net, far[0]!], at: sw.at });
  }
  return out;
}

/** A BQ2407x charger with ILIM or ISET open (TI SLUS810, pin functions: either one open disables charging). */
function chargerLimits(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => chip(p) && /BQ2407[2-9]/i.test(p.value) && p.pads.some((q) => live(q.net)))) {
    const open = [['ILIM', '12'], ['ISET', '16']].flatMap(([name, num]) => {
      const q = u.pads.find((x) => x.num === num);
      return q && (pinNames(q)[0] ?? name) === name && !live(q.net) ? [{ name: name!, q }] : [];
    });
    if (!open.length) continue;
    const both = open.length === 2;
    out.push({ rule: 'power', severity: 'warn', title: `${who(u)}: ${open.map((x) => x.name).join(' and ')} not connected`, detail: `TI's datasheet for this charger says that leaving ${open.map((x) => x.name).join(' or ')} unconnected disables all charging, even when EN1 and EN2 pick a fixed USB limit. ${open.some((x) => x.name === 'ILIM') ? 'Put 1.1 kΩ to 8 kΩ from ILIM to ground' : ''}${both ? ', and ' : ''}${open.some((x) => x.name === 'ISET') ? `${both ? '' : 'Put '}590 Ω to 8.9 kΩ from ISET to ground` : ''}.`, nets: [], at: open[0]!.q.at });
  }
  return out;
}

/** A TPS2552 or TPS2553 in SOT-23-6 with its limit resistor on FAULT: the WSON package has the two pins the other way round (TI SLVS841, table 5-1). */
function limitOnFault(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => chip(p) && /^TPS255[23](?!DRV)/i.test(p.value) && p.pads.length === 6 && /SOT-?23|DBV/i.test(p.lib))) {
    const [fault, ilim] = ['4', '5'].map((n) => u.pads.find((q) => q.num === n));
    if (!fault || !ilim || !live(fault.net)) continue;
    const on = b.parts.filter((p) => p !== u && p.pads.some((q) => q.net === fault.net));
    const r = on.length === 1 && /^R\d/.test(on[0]!.ref) && on[0]!.pads.some((q) => gnd(q.net)) ? on[0]! : null;
    if (!r) continue;
    out.push({ rule: 'power', severity: 'fail', title: `${who(u)}: ${r.ref} is on FAULT, not ILIM`, detail: `In SOT-23-6 the ${u.value}'s pin 4 is FAULT and pin 5 is ILIM (the WSON package has them the other way round). ${r.ref} (${r.value}), the resistor to ground that sets the current limit, is on pin 4${live(ilim.net) ? `, and pin 5 is on ${base(ilim.net)}` : ', and pin 5 is open'}. With ILIM not set, the switch's limit is undefined and it may not turn on. Swap pins 4 and 5.`, nets: [fault.net], at: fault.at });
  }
  return out;
}

export const crossed = (b: Board): Finding[] => [...sdSockets(b), ...joinedPins(b), ...busPins(b), ...boostCoil(b), ...chargerLimits(b), ...limitOnFault(b)];
