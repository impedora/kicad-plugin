// What a radio or a clocked chip cannot run without: an antenna plug wired the right way round, a crystal, the bias
// resistor, and its own regulator's output kept off the supply. A maker listed four of these on a receiver that Board
// check had passed without a word.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { pinNames } from './design';

const who = (p: Part) => `${p.ref}${p.value ? ` (${p.value})` : ''}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Pads on each net, to tell a wired pin from one whose net goes nowhere. */
function padsOn(b: Board): Map<string, number> {
  const n = new Map<string, number>();
  for (const p of b.parts) for (const q of p.pads) if (q.net) n.set(q.net, (n.get(q.net) ?? 0) + 1);
  return n;
}
const open = (q: Pad, on: Map<string, number>) => !q.net || /^unconnected-/i.test(base(q.net)) || (on.get(q.net) ?? 0) < 2;

const COAX = /U\.?FL|IPEX|IPX|MHF|W\.FL|(^|[^A-Z])(R?P?SMA|SMB|SMP|MMCX|MCX|BNC)([^A-Z]|$)|COAX/i;
/** The one contact that is the plug's centre, by its shape and place, whatever its number: the small pad between a U.FL's two long ones, the pin in the middle of an SMA's legs. */
export function coaxCentre(p: Part): Pad | null {
  const pads = p.pads.filter((q) => q.num);
  if (pads.length < 3 || pads.length > 6) return null;
  const area = (q: Pad) => q.w * q.h;
  const small = [...pads].sort((x, y) => area(x) - area(y));
  if (pads.length === 3) return area(small[0]!) < 0.7 * area(small[1]!) && area(small[2]!) < 1.3 * area(small[1]!) ? small[0]! : null;
  // Four legs or edge pads around one: the pad nearest the middle of the others, clearly.
  const off = pads.map((q) => {
    const rest = pads.filter((o) => o !== q);
    return { q, d: Math.hypot(q.at.x - rest.reduce((s, o) => s + o.at.x, 0) / rest.length, q.at.y - rest.reduce((s, o) => s + o.at.y, 0) / rest.length) };
  }).sort((x, y) => x.d - y.d);
  return pads.length === 5 && off[0]!.d < 0.4 * off[1]!.d ? off[0]!.q : null;
}

function plugs(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const j of b.parts) {
    const lib = j.lib.split(':').pop() ?? '';
    if (j.dnp || !COAX.test(`${lib} ${j.value}`) || /^(D|C|R|L|U|Q)\d/i.test(j.ref) || /DO-214|D_SMA|D_SMB|DIODE/i.test(lib)) continue;
    const c = coaxCentre(j);
    if (!c || !GND.test(base(c.net))) continue;
    const shell = j.pads.filter((q) => q !== c && q.net);
    const sig = [...new Set(shell.map((q) => q.net))];
    if (sig.length !== 1 || GND.test(base(sig[0]!))) continue;
    out.push({
      rule: 'antenna', severity: 'fail', title: `${who(j)}: wired backwards, its centre pin is on ground`,
      detail: `The centre contact of ${j.ref} (pad ${c.num}) is on ${base(c.net)} and its shell is on ${base(sig[0]!)}. The cable's centre conductor carries the signal and its braid is ground, so this feeds the antenna line into the braid and shorts the centre: almost nothing reaches the antenna. Swap the two nets on ${j.ref}.`,
      nets: [c.net, sig[0]!], at: c.at,
    });
  }
  return out;
}

/** Chips that have no clock of their own to run on, and what their datasheets ask for. Modules and system-in-package parts with the crystal inside are left out. */
const CLOCKED: { chip: RegExp; not?: RegExp; pins: RegExp; needs: string; without: string }[] = [
  { chip: /^ESP8266(EX)?$|^ESP8285/i, pins: /^XTAL_?(IN|OUT)$/, needs: 'a 26 MHz crystal (24 to 52 MHz)', without: 'it never starts' },
  { chip: /^ESP32/i, not: /PICO|WROOM|WROVER|MINI|DEVKIT|XIAO|MODULE|-CAM|SOLO|NODEMCU/i, pins: /^XTAL_?[NP](_\d+)?$/, needs: 'a 40 MHz crystal', without: 'it never starts' },
  { chip: /^CH340[GTR]$/i, pins: /^X[IO]$/, needs: 'a 12 MHz crystal (the CH340C, E, K, N and X have their clock inside)', without: 'the computer never sees it' },
  { chip: /^PCF85[62]3|^PCF85063/i, pins: /^OSC(I|O)$/, needs: 'a 32.768 kHz crystal', without: 'the clock never counts' },
  { chip: /^(DS|M41T)?(DS1302|DS1307|DS1337|DS1338|DS1339|DS1340)/i, not: /DS13\d\dC/i, pins: /^X[12]$/, needs: 'a 32.768 kHz crystal', without: 'the clock never counts' },
  { chip: /^MCP2515|^MCP251[78]/i, pins: /^OSC[12]$/, needs: 'a crystal or a clock of up to 40 MHz', without: 'it never answers' },
  { chip: /^(W5500|W5100S?|ENC28J60)/i, pins: /^(XI|XO|XI\/CLKIN|CLKIN|OSC[12]|XSCI|XSCO)$/, needs: 'a 25 MHz crystal or clock', without: 'it never starts' },
  { chip: /^(SX12[678]\d|LLCC68|NRF24L01|CC1101|CC2500)/i, not: /MODULE|BREAKOUT|MOD$/i, pins: /^(XTA|XTB|XC[12]|XOSC_Q[12])$/, needs: 'its reference crystal', without: 'the radio never tunes' },
  { chip: /^(FT2232H|FT4232H|FT232H)/i, pins: /^OSC[IO]$/, needs: 'a 12 MHz crystal', without: 'the computer never sees it' },
];

function noClock(b: Board, on: Map<string, number>): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts) {
    if (u.dnp || u.named === 'nets' || u.pads.length < 8 || !/^(U|IC)\d/i.test(u.ref)) continue;
    const kind = CLOCKED.find((k) => k.chip.test(u.value.trim()) && !k.not?.test(`${u.value} ${u.lib}`));
    if (!kind) continue;
    const pins = u.pads.filter((q) => pinNames(q).some((t) => kind.pins.test(t)));
    if (pins.length < 2 || !pins.every((q) => open(q, on))) continue;
    // A part dropped on the board and not wired yet says nothing about its clock.
    if (u.pads.filter((q) => !open(q, on)).length < 3) continue;
    out.push({
      rule: 'clocks', severity: 'fail', title: `${who(u)}: no crystal`,
      detail: `${u.ref}'s clock pins, ${list(pins.map((q) => pinNames(q)[0]!))}, go nowhere. This chip has no clock of its own to run on: it needs ${kind.needs}, and without it ${kind.without}. If the crystal is in your schematic, it has not reached the board: run Update PCB from Schematic.`,
      nets: pins.map((q) => q.net).filter(Boolean), at: pins[0]!.at,
    });
  }
  return out;
}

/** Espressif's 8266 and 8285 set their radio's bias currents with 12 kΩ from this pin to ground. */
function biasPin(b: Board, on: Map<string, number>): Finding[] {
  return b.parts.flatMap((u): Finding[] => {
    if (u.dnp || !/^ESP82(66|85)/i.test(u.value) || u.pads.length < 32) return [];
    const q = u.pads.find((x) => pinNames(x)[0] === 'RES12K');
    return q && open(q, on) ? [{
      rule: 'mcu', severity: 'fail', title: `${who(u)}: RES12K is not connected`,
      detail: `Espressif's datasheet asks for a 12 kΩ resistor from ${u.ref}'s RES12K pin (${q.num}) to ground. It sets the bias currents inside the radio and the clock, so without it neither works as specified. Add 12 kΩ, 1%, close to the pin.`,
      nets: [q.net].filter(Boolean), at: q.at,
    }] : [];
  });
}

/** Semtech's radios make their own supply: the switcher's output and the power amplifier's supply are outputs. */
function radioSupply(b: Board): Finding[] {
  return b.parts.flatMap((u): Finding[] => {
    if (u.dnp || !/^(SX12[68]\d|LLCC68)/i.test(u.value) || u.pads.length < 24) return [];
    const pin = (n: string) => u.pads.find((q) => pinNames(q)[0] === n);
    const vbat = pin('VBAT')?.net;
    const tied = ['DCC_SW', 'VR_PA'].map(pin).filter((q): q is Pad => !!q && !!vbat && q.net === vbat);
    if (!tied.length || GND.test(base(vbat!))) return [];
    const names = tied.map((q) => pinNames(q)[0]!);
    return [{
      rule: 'power', severity: 'fail', title: `${who(u)}: ${list(names)} on ${base(vbat!)}`,
      detail: `${list(names.map((n) => (n === 'DCC_SW' ? "DCC_SW is the output of the radio's own switching regulator" : "VR_PA is the supply the radio makes for its power amplifier")))}, and ${names.length > 1 ? 'both are' : 'it is'} wired to ${base(vbat!)}, the supply the chip runs from. The two fight each other, which can damage the radio. ${names.includes('DCC_SW') ? "DCC_SW goes through its inductor to the regulated supply pin (or stays open when only the linear regulator is used). " : ''}${names.includes('VR_PA') ? 'VR_PA goes to its own capacitors and, through a choke, to the antenna output. ' : ''}Compare with Semtech's application circuit.`,
      nets: [vbat!], at: tied[0]!.at,
    }];
  });
}

export function radio(b: Board): Finding[] {
  const on = padsOn(b);
  return [...plugs(b), ...noClock(b, on), ...biasPin(b, on), ...radioSupply(b)];
}
