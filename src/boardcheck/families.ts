// Whole families of common parts whose pin order the datasheets fix, checked by what each leg is wired to, so that a
// board without pin names is read too: transistors in every usual package, dual diodes, optocouplers, bus protectors,
// the tab of a 1117 regulator, RGB LEDs, a converter's switch and output pins, charge-pump capacitors, USB sockets,
// the Raspberry Pi HAT's ID bus and the RP2040's SPI pins.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { type Finding } from './rules';
import { farads, ident, isCap, pinNames, viaSeries } from './design';
import { crossed, gnd, jedec3, supply } from './pinouts';
import { railVolts } from './ratings';
import { knownBody } from './doubt';

const live = (n?: string | null): n is string => !!n && !/^unconnected-/i.test(n);
const who = (p: Part) => `${p.ref}${p.value ? ` (${p.value})` : ''}`;
const chip = (p: Part) => /^(U|IC|M|MOD|A)\d/i.test(p.ref);
/** A net below ground: a negative supply, or a battery's minus side. LED- and USB_N are not. */
const negative = (n: string) => (railVolts(n) ?? 0) < 0 || /(^|_)V?(NEG|VEE|MINUS|PUMP|VGL)\d*(_|$)|^-|(^|_)-\d+V|(^|_)(V|B(AT)?T?(ERY)?|PACK|CELL|P|HV|LV|DC|PWR|SUPPLY)_?(-|N|NEG|MINUS)$/i.test(base(n));
/** A net that carries a positive supply of known voltage, by its name. */
const plus = (n: string) => supply(n) && !negative(n) && (railVolts(n) ?? 0) > 0;
const others = (b: Board, n: string, not: Part) => b.parts.filter((p) => p !== not && p.pads.some((q) => q.net === n));
/** An emitter fed only through capacitors and diodes: a grounded base is then a detector or an amplifier, not a slip. */
const coupled = (b: Board, net: string, p: Part): boolean => {
  const o = others(b, net, p);
  return o.some((x) => /^C\d/.test(x.ref)) && o.every((x) => /^[CD]\d/.test(x.ref));
};
const pad = (p: Part, n: string) => p.pads.find((q) => q.num === n && live(q.net)) ?? p.pads.find((q) => q.num === n);
const count = (p: Part) => new Set(p.pads.map((q) => q.num).filter(Boolean)).size;
/** Three pads, numbered as JEDEC numbers a SOT-23 seen from above. */
const sot23 = (p: Part) => count(p) === 3 && ['1', '2', '3'].every((n) => pad(p, n)) && jedec3(p) && !crossed(p);
/** The part's pin names come from its symbol, not from KiCad's library or its nets. */
const drawn = (p: Part) => !p.named && p.pads.some((q) => /[A-Z]/i.test(q.fn ?? ''));

// ---- Transistors -------------------------------------------------------------------------------------------------

/** TO-92, flat side to you, pads 1 to 3: onsemi 2N3904, 2N3906, PN2222A, 2N5551, MPSA42; Nexperia and onsemi BC547, BC337; onsemi 2N7000, BS170. */
const TO92: [RegExp, string][] = [
  [/^(2N390[3-6]|2N440[0-3]|2N5551|2N5401|2N508[6-9]|PN2222|PN2907|MPSA\d\d)/i, 'EBC'],
  // A 2N2222 comes in TO-92 both ways round: PN2222A is E, B, C and onsemi's P2N2222A is C, B, E.
  [/^P2N2222/i, 'CBE'],
  [/^BC(54[6-9]|550|55[6-9]|560|3[23][78]|23[789]|30[789]|51[67])/i, 'CBE'],
  [/^2N7000/i, 'SGD'],
];
/** SOT-23 and its smaller copies: base, emitter, collector, or gate, source, drain (JEDEC TO-236). */
const SMALL_BJT = /^(MMBT|MMST|PMBT|SMBT|BC8[0-6]\d|2SC\d|2SA\d|2SCR\d|2SAR\d|SS?80[45]0|SS?85[45]0|S?S901\d|2N390[46]|2N2222|2N2907|2N440[13]|BCW\d|FMMT)/i;
const SMALL_FET = /^(2N7002|BSS138|BSS123|BSS84|AO34\d\d|SI23\d\d|DMG[123]\d|DMN\d|DMP\d|IRLML|NTR[0-9]|FDN3\d|FDV30|PMV\d|NX\d{4}|BSN20)/i;
const POWER_FET = /^(IRF[A-Z]?\d|IRL[A-Z]*\d|AOD\d|AOT\d|STP\d+N|STD\d+N|FQP\d|FDP\d|FDD\d|BUZ\d|NTD\d|IP[PDBU]\d|PSMN|BUK\d|RFP\d)/i;
const POWER_BJT = /^(TIP\d|MJE1300\d|MJE\d{4}|MJD\d|BD2\d\d)/i;
const ANY_FET = /^(NMOS|PMOS|[NP]-?CH(ANNEL)?|MOSFET|Q_[NP]MOS(_[GDS]{3})?)$/i;
const PNP = /^(2N390[56]|2N440[23]|2N5401|2N508[67]|2N2907|PN2907|MPSA[569]\d|SS?85[45]0|S?S9012|S?S9015|BC(55[6-9]|560|32[78]|30[789]|516)|BC8(0[78]|5[6-9]|60)|MMBT(3906|4403|2907|5401|508[67]|A[59]\d)|PMBT(3906|2907)|FMMT[57]\d\d|TIP(30|32|34|36|42|12[567]|11[567]|2955)|2SA|MJE15029|MJE1503[135]|MJD(32|42|45|127)|BC[PXW]?5[123])/i;
const PCH = /P-?(CH|MOS)|^(AO34(01|07|09|13|15|19|21|23)|SI23(01|03|05|07|09|1[1579]|23|33|35|4[13]|51|65|7[17]|9[139])|DMG(2301|2305|2307|3401|3415)|DMP|BSS84|IRLML(2244|2246|51|52|64|93)|NTR(1P|41|2101|4101|4171)|FDN(30[246]|3[34][0268]|35[248])|FDV30[24]|PMV\d+(XP|EP|UP)|IRF(49|53|52|9)|IRFR(53|9)|IRF[A-Z]*9\d|IRLR?9|AOD(40[139]|41[3-9]|42[15])|FQP\d+P|FDD\d+P|STD\d+P|IP[PDBU]\d+P)/i;

interface Legs { p: Part; fet: boolean; pch: boolean; order: string; any: boolean; pkg: string; g: Pad; s: Pad; d: Pad }
/** A transistor's three legs by pad number, where its package and part number settle the order. */
function legs(p: Part): Legs | null {
  const v = p.value.trim(), lib = p.lib ?? '', n = count(p);
  if (p.dnp || /^(J|P|CN|TP|H|K|RV|SW|D)\d/i.test(p.ref) || n < 3 || n > 4 || !['1', '2', '3'].every((x) => pad(p, x))) return null;
  let order = '', pkg = '', any = false;
  if (/TO-?92/i.test(lib) && !/SOT-?\d|SMD/i.test(lib)) { pkg = 'TO-92'; order = TO92.find(([re]) => re.test(v))?.[1] ?? ''; }
  else if (/TO-?(220|251|252|262|263|247)|DPAK|IPAK/i.test(lib)) {
    pkg = /TO-?\d{3}/i.exec(lib)?.[0].toUpperCase().replace(/^TO(?=\d)/, 'TO-') ?? 'DPAK';
    any = ANY_FET.test(v);
    order = POWER_FET.test(v) || any ? 'GDS' : POWER_BJT.test(v) ? 'BCE' : '';
  } else if (/SOT-?223/i.test(lib)) { pkg = 'SOT-223'; order = /^(BCP5|PZT|FZT)/i.test(v) ? 'BCE' : /^(IRL|IRF|NDT|FDT)/i.test(v) ? 'GDS' : ''; }
  else if (sot23(p) && !/SOT-?89|TO-|DIP|THT/i.test(lib)) { pkg = 'SOT-23'; order = SMALL_BJT.test(v) ? 'BEC' : SMALL_FET.test(v) ? 'GSD' : ''; }
  // A footprint of the designer's own may number its pads to match their symbol.
  if (!order || (pkg !== 'SOT-23' && !knownBody(p))) return null;
  const fet = order.includes('D'), at = (c: string) => pad(p, String(order.indexOf(c) + 1))!;
  return { p, fet, pch: fet ? PCH.test(v) : PNP.test(v), order, any, pkg, g: at(fet ? 'G' : 'B'), s: at(fet ? 'S' : 'E'), d: at(fet ? 'D' : 'C') };
}
const WORD: Record<string, string> = { G: 'gate', S: 'source', D: 'drain', B: 'base', E: 'emitter', C: 'collector' };
const LEG = /^(G|S|D|B|E|C|GATE|SOURCE|DRAIN|BASE|EMITTER|COLLECTOR)\d?$/;
const letter = (q: Pad) => pinNames(q).find((t) => LEG.test(t))?.[0] ?? '';

function transistors(b: Board): Finding[] {
  const out: Finding[] = [];
  const all = b.parts.map(legs).filter((x): x is Legs => !!x);
  // A negative supply on the board, not just a battery's or an LED's minus side.
  const below = b.parts.some((p) => p.pads.some((q) => live(q.net) && !gnd(q.net) && ((railVolts(q.net) ?? 0) < 0 || /^-\d|(^|_)(VEE|V_?NEG|V-|-\d+V)/i.test(base(q.net)))));
  const said = new Set<string>();
  for (const { p, fet, pch, order, any, pkg, g, s, d } of all) {
    const row = [...order].map((c) => WORD[c]).join(', ');
    // The symbol's own names, in packages that pinouts.ts does not cover.
    if (pkg !== 'SOT-23' && drawn(p)) {
      const seen = ['1', '2', '3'].map((n) => letter(pad(p, n)!));
      if (seen.every(Boolean) && new Set(seen).size === 3 && seen.every((c) => order.includes(c)) && seen.join('') !== order) {
        const bad = seen.flatMap((c, i) => (c !== order[i] ? [`pad ${i + 1} is the ${WORD[order[i]!]}, drawn as the ${WORD[c]}`] : []));
        const key = `${p.value}|${seen.join('')}`;
        // The real source or emitter stands where it belongs, on ground or for a P-channel or PNP part on the supply: only the symbol's names are exchanged.
        const right = letter(g) === (fet ? 'G' : 'B') && live(d.net) && (pch ? supply(s.net) && !supply(d.net) : gnd(s.net)) && !gnd(d.net);
        const has = `${any ? `Nearly every MOSFET in ${pkg} has` : `In ${pkg}, ${p.value} has`} pads 1, 2, 3 = ${row}. The symbol numbers them otherwise (${bad.join('; ')})`;
        if (!said.has(key)) out.push({ rule: 'wiring', severity: any || right ? 'warn' : 'fail', title: `${who(p)}: pin order does not match ${pkg}`,
          detail: right ? `${has}. On the board the real ${fet ? 'source' : 'emitter'} is on ${base(s.net)}, where it belongs, so the part works as it is and only the schematic shows it turned round. Correct the symbol, so that nobody "fixes" the wiring later.`
            : `${has}, so the board takes each net to the wrong leg.${any ? ' Check the datasheet of the exact part you will fit.' : ' Fix the pin numbers in the symbol and route it again.'}`,
          nets: [g.net, s.net, d.net].filter(live), at: p.at });
        said.add(key);
        continue;
      }
    }
    if (![g, s, d].every((q) => live(q.net)) || any) continue;
    const by = drawn(p) ? '' : ` In ${pkg}, ${p.value.split(/\s/)[0]} has pads 1, 2, 3 = ${row}.`;
    const mis = drawn(p) && [g, s, d].some((q, i) => letter(q) && letter(q) !== (fet ? 'GSD' : 'BEC')[i]);
    if (mis) continue; // told by the pin order check
    const [G, S, D] = fet ? ['gate', 'source', 'drain'] : ['base', 'emitter', 'collector'];
    const nets = [g.net, s.net, d.net];
    const paired = others(b, s.net, p).some((o) => all.some((l) => l.p === o && l.s.net === s.net));
    if (!pch && gnd(d.net) && !gnd(s.net) && !gnd(g.net) && !negative(s.net) && !negative(g.net) && !paired) {
      // A bipolar transistor turned round on purpose mutes an audio line.
      out.push({ rule: 'wiring', severity: !fet && drawn(p) ? 'warn' : 'fail', title: `${who(p)}: ${D} on ground`,
        detail: `${p.ref} is an ${fet ? 'N-channel MOSFET' : 'NPN transistor'} with its ${D} (pad ${d.num}) on ${base(d.net)} and its ${S} (pad ${s.num}) on ${base(s.net)}.${by} ${fet
          ? `The diode inside points from source to drain, so it pulls ${base(s.net)} to ground all the time and ${p.ref} can never switch it off.`
          : `An NPN switches with its emitter on ground; turned round it has almost no gain and breaks down at about 6 V.`} Swap the two nets.`, nets, at: p.at });
    } else if (!pch && !drawn(p) && gnd(g.net) && !gnd(s.net) && !negative(s.net) && !/REV/i.test(base(s.net)) && (fet || (!below && !coupled(b, s.net, p)))) {
      // A signal from another board can go below this one's ground, and then a grounded base is a way to receive it.
      const outside = !fet && others(b, s.net, p).some((o) => /^(J|P|CN|CON|X)\d/i.test(o.ref));
      out.push({ rule: 'wiring', severity: outside ? 'warn' : 'fail', title: `${who(p)}: ${G} on ground`,
        detail: `${p.ref}'s ${G} (pad ${g.num}) is on ${base(g.net)}, its ${S} on ${base(s.net)} and its ${D} on ${base(d.net)}.${by} With its ${G} tied to ground it ${outside ? `switches on only if ${base(s.net)} goes below ground` : 'never switches on'}. The nets look placed for a transistor with another pin order: move them to the right pads, or fit a part whose order matches.`, nets, at: p.at });
    } else if (pch && !fet && gnd(s.net) && !gnd(d.net) && !gnd(g.net) && !below) {
      out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: a PNP with its emitter on ground`,
        detail: `${p.ref} is a PNP transistor. It conducts only when its emitter is above its base, and its emitter is on ${base(s.net)}, the lowest point of the board, so ${base(d.net)} never switches. To switch a load to ground, use an NPN. To pull ${base(d.net)} down as a follower, swap the emitter and the collector.`, nets, at: p.at });
    } else if (pch && !fet && plus(d.net) && !supply(s.net) && lamp(b, s.net, p)) {
      out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: collector on ${base(d.net)}`,
        detail: `${p.ref} is a PNP transistor with its collector on the supply ${base(d.net)} and its emitter on the load, ${base(s.net)}.${by} A PNP switch has its emitter on the supply and its collector on the load. Turned round it has almost no gain. Swap the two nets.`, nets, at: p.at });
    } else if (pch && fet && plus(d.net) && railVolts(s.net) === null && !gnd(s.net) && !paired && load(b, s.net, p) && driven(b, g.net, p)) {
      out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: source and drain swapped`,
        detail: `${p.ref} is a P-channel MOSFET that should switch ${base(d.net)} through to ${base(s.net)}. Its drain (pad ${d.num}) is on the supply and its source (pad ${s.num}) on the load.${by} The diode inside it points from drain to source, so the load is powered all the time and ${p.ref} can never switch it off. The source belongs on ${base(d.net)}.`, nets, at: p.at });
    }
  }
  return out;
}
const isLamp = (p: Part) => /^(D|LED)\d/i.test(p.ref) && /LED/i.test(ident(p) + p.lib);
/** Everything else on the net is an LED, straight or through a resistor. */
function lamp(b: Board, n: string, not: Part): boolean {
  const on = others(b, n, not).filter((p) => !/^TP/i.test(p.ref));
  return on.length > 0 && on.every((p) => isLamp(p) || (/^R\d/i.test(p.ref) && p.pads.some((q) => live(q.net) && q.net !== n && others(b, q.net, p).some(isLamp))));
}
/** Everything else on the net is an LED, a connector or a capacitor: nothing there can feed it. */
const load = (b: Board, n: string, not: Part) => lamp(b, n, not) || (() => {
  const on = others(b, n, not).filter((p) => !/^TP/i.test(p.ref));
  return on.some((p) => /SD|FAN|LCD|TFT|OLED|DISP|LED/i.test(ident(p) + p.lib)) && on.every((p) => /^(J|CN|CON|C|R|SD|CARD)\d/i.test(p.ref));
})() || (() => {
  // An LED driver's or a sensor's LED supply pin (the VCNL4200's anode).
  const on = others(b, n, not).filter((p) => !/^TP|^[CR]\d/i.test(p.ref));
  return /LED/i.test(base(n)) && on.length > 0 && on.every((p) => isLamp(p) || (chip(p) && p.pads.every((q) => q.net !== n || !pinNames(q).length || pinNames(q).some((t) => /LED|ANODE|^A$/.test(t)))));
})();
/** The gate is worked by a chip's signal pin, not tied off as in a guard against a reversed battery. */
const driven = (b: Board, n: string, not: Part) => !gnd(n) && (/(^|_)(PWR|POWER)_?N?(EN|ON|CTRL)$/i.test(base(n)) || !supply(n)) && (/(^|_)N?(EN|ENABLE|ON|CTRL)$/i.test(base(n)) || [...viaSeries(b, n, 10e3)].some((x) => !gnd(x) && !supply(x) && others(b, x, not).some((p) => (chip(p) && count(p) >= 5) || /^Q\d/i.test(p.ref))));

// ---- Diodes, optocouplers, protectors ----------------------------------------------------------------------------

/** Two diodes in a row: anode on 1, cathode on 2, the middle on 3 (Nexperia BAV99, BAV199, BAT54S and BAS70-04 datasheets). */
const SERIES = /^(BAV99|BAV199|BAT54S|BAT754S|BA[ST]\d\d-?04)/i;
/** Bus protectors with both lines' cathodes on 1 and 2 and the common pin 3 on ground (Semtech SM712, onsemi NUP2105L, Nexperia PESD1CAN and PESD2CAN). */
const BUS_TVS = /^(P?SM712|NUP2105|NUP3105|PESD\dCAN|SM24CAN)/i;
/** One phototransistor in four pins: anode 1, cathode 2, emitter 3, collector 4 (Sharp PC817, Lite-On LTV-817, Everlight EL817, Toshiba TLP785 and TLP291). */
const OPTO = /^(PC8[14]7|LTV-?8[14]7|EL8[14]7|EL357|K1010|TLP(521|621|785|29[01])(?!-[24])|SFH61\d|CT8?17|FOD817|TCMT\d)/i;

function twoWayParts(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts) {
    if (p.dnp) continue;
    const v = p.value.trim(), n = count(p);
    if (sot23(p)) {
      const [one, two, three] = ['1', '2', '3'].map((x) => pad(p, x)!);
      if (SERIES.test(v) && live(one!.net) && live(two!.net) && !negative(one!.net) && !gnd(one!.net) && supply(one!.net) && (gnd(two!.net) || (railVolts(one!.net) ?? 0) > (railVolts(two!.net) ?? 1e9) + 0.5)) {
        out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: shorts ${base(one!.net)} to ${base(two!.net)}`,
          detail: `${p.ref} holds two diodes in a row, from pin 1 (anode) through pin 3 to pin 2 (cathode). Pin 1 is on ${base(one!.net)} and pin 2 on ${base(two!.net)}, so both conduct and pull ${base(one!.net)} down to about 1.4 V above ${base(two!.net)}, until something burns. As a clamp, pin 1 goes to ground, pin 2 to the supply and pin 3 to the signal: swap the nets on pins 1 and 2.`, nets: [one!.net, two!.net], at: p.at });
      }
      const g = [one!, two!].find((q) => gnd(q.net));
      if (BUS_TVS.test(v) && g && live(three!.net) && !gnd(three!.net)) {
        out.push({ rule: 'wiring', severity: 'warn', title: `${who(p)}: its ground pin is on ${base(three!.net)}`,
          detail: `${p.ref} protects two bus lines, on pins 1 and 2, and its common pin 3 goes to ground. Here pin 3 is on ${base(three!.net)} and pin ${g.num} on ${base(g.net)}, so the lines are clamped to each other instead of to ground, at the wrong voltages for one of them. Swap the nets on pins ${g.num} and 3.`, nets: [three!.net, g.net], at: p.at });
      }
    }
    if (n === 4 && OPTO.test(v) && knownBody(p)) {
      const [a, k, e, c] = ['1', '2', '3', '4'].map((x) => pad(p, x));
      if (!a || !k || !e || !c) continue;
      if (gnd(c.net) && live(e.net) && !gnd(e.net) && !negative(e.net)) out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: collector and emitter swapped`,
        detail: `On ${v.split(/\s/)[0]} pin 3 is the emitter and pin 4 the collector. Here pin 4 is on ${base(c.net)} and pin 3 on ${base(e.net)}, so the transistor works backwards: it has almost no gain that way and will not pull ${base(e.net)} low reliably. Swap the nets on pins 3 and 4.`, nets: [e.net, c.net], at: p.at });
      if (gnd(a.net) && live(k.net) && !gnd(k.net) && !negative(k.net)) out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: its LED is reversed`,
        detail: `On ${v.split(/\s/)[0]} pin 1 is the LED's anode and pin 2 its cathode. Pin 1 is on ${base(a.net)} and pin 2 on ${base(k.net)}, so no current flows and the output never switches. Swap the nets on pins 1 and 2.`, nets: [a.net, k.net], at: p.at });
    }
  }
  return out;
}

// ---- Regulators, converters and charge pumps ---------------------------------------------------------------------

function converters(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts) {
    if (p.dnp) continue;
    // The tab of a 1117 is its output (onsemi NCP1117, AMS1117, TI LM1117).
    if (/(AMS|NCP|LM|TLV|LD|AZ|SPX|AP|LDL|REG|CJ|UZ)1117(?!\d)/i.test(p.value) && count(p) === 4 && /SOT-?223|TO-?2(52|63)|DPAK/i.test(p.lib)) {
      const tab = pad(p, '4'), o = pad(p, '2');
      if (tab && o && live(tab.net) && live(o.net) && tab.net !== o.net) out.push({ rule: 'power', severity: 'fail', title: `${who(p)}: its tab is on ${base(tab.net)}, not the output`,
        detail: `The tab of a 1117 regulator (pad 4) is joined inside to its output, pin 2. Here the tab is on ${base(tab.net)} and pin 2 on ${base(o.net)}${gnd(tab.net) ? ', so the regulator shorts its own output to ground' : ', so the part joins the two nets'}. Connect the tab to ${base(o.net)}.`, nets: [tab.net, o.net], at: tab.at });
    }
    if (!chip(p) || count(p) < 5) continue;
    const by = (re: RegExp) => p.pads.find((q) => live(q.net) && pinNames(q).some((t) => re.test(t)));
    // The output capacitors on the switch pin and none past the inductor: the two pins' nets are exchanged.
    const sw = by(/^(SW|LX|PH|PHASE)$/), vo = by(/^(VOUT|OUT|VO)$/);
    if (sw && vo && sw.net !== vo.net) {
      const bulk = (n: string) => others(b, n, p).filter((c) => isCap(c) && c.pads.some((q) => gnd(q.net)) && (farads(c.value) ?? 0) >= 0.9e-6);
      const coil = others(b, sw.net, p).find((c) => /^L\d/i.test(c.ref) && c.pads.some((q) => q.net === vo.net));
      if (coil && bulk(sw.net).length && !bulk(vo.net).length) out.push({ rule: 'power', severity: 'fail', title: `${who(p)}: switch and output pins exchanged`,
        detail: `${coil.ref} joins ${p.ref}'s ${pinNames(sw)[0]} pin (${base(sw.net)}) to its ${pinNames(vo)[0]} pin (${base(vo.net)}). The output capacitor ${bulk(sw.net)[0]!.ref} sits on ${base(sw.net)}, the switch pin's side, and ${base(vo.net)} has none. The converter drives straight into the capacitor and never regulates. Exchange the nets on pads ${sw.num} and ${vo.num}, or correct the pin numbers in the symbol.`, nets: [sw.net, vo.net], at: sw.at });
    }
    // A flying capacitor goes between its two pins.
    for (const [x, y] of [[/^CAPP$/, /^CAP[MN]$/], [/^C1\+$/, /^C1-$/], [/^C2\+$/, /^C2-$/], [/^C1P$/, /^C1[MN]$/], [/^C2P$/, /^C2[MN]$/], [/^CPH$/, /^CPL$/], [/^CPP$/, /^CP[MN]$/]] as const) {
      const a = by(x), c = by(y);
      if (!a || !c || a.net === c.net) continue;
      const near = (n: string) => others(b, n, p).filter(isCap);
      const caps = [...near(a.net), ...near(c.net)];
      if (!caps.length || near(a.net).some((k) => k.pads.some((q) => q.net === c.net))) continue;
      out.push({ rule: 'power', severity: 'fail', title: `${who(p)}: no capacitor between ${pinNames(a)[0]} and ${pinNames(c)[0]}`,
        detail: `${p.ref}'s charge pump moves its charge with a capacitor connected from ${pinNames(a)[0]} to ${pinNames(c)[0]}. Here ${caps.map((k) => `${k.ref} runs between ${k.pads.filter((q) => live(q.net)).map((q) => base(q.net)).join(' and ')}`).join(', ')}, and nothing joins the two pins, so the pump makes no voltage. Put the capacitor straight between them.`, nets: [a.net, c.net], at: a.at });
    }
  }
  return out;
}

// ---- LEDs, sockets and buses -------------------------------------------------------------------------------------

/** RGB LEDs with one common anode, whatever pad it is on (XINGLIGHT XL-1615RGBC and XL-2012RGBC, Everlight 19-237 and EAST1616RGB). */
const COMMON_ANODE = /^(XL-?(1615|2012)RGBC|19-237|EAST1616RGB|LTST-C19HE1)/i;

/** Which USB line a chip's pin is: by its name, or on an STM32 by the port pin that carries it. */
function chipUsb(u: Part, q: Pad): '+' | '-' | '' {
  const ns = pinNames(q);
  if (ns.some((t) => /^(USB\d?_?(FS_|HS_|OTG_)*)?(D\+|DP|D_P)$/.test(t)) || (/STM32/i.test(u.value) && ns.some((t) => /^PA12(_|$)/.test(t)))) return '+';
  if (ns.some((t) => /^(USB\d?_?(FS_|HS_|OTG_)*)?(D-|DM|DN|D_N|D_M)$/.test(t)) || (/STM32/i.test(u.value) && ns.some((t) => /^PA11(_|$)/.test(t)))) return '-';
  return '';
}

function sockets(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts) {
    if (p.dnp) continue;
    if (COMMON_ANODE.test(p.value.trim()) && count(p) === 4) {
      const g = p.pads.filter((q) => gnd(q.net)), hot = p.pads.filter((q) => live(q.net) && supply(q.net));
      if (g.length === 1 && !hot.length) out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: common anode on ground`,
        detail: `${p.ref} has one anode shared by its three colours, and that pin (pad ${g[0]!.num}) is on ${base(g[0]!.net)}. No current can flow, so it never lights. Connect the common pin to the supply and pull each colour low to light it, or choose a common-cathode part.`, nets: [g[0]!.net], at: g[0]!.at });
    }
    const usb = /^(J|P|CN|CON|USB|X)\w?\d*/i.test(p.ref) && /USB|TYPE-?C/i.test(ident(p) + p.lib);
    if (usb) {
      const cc = [pad(p, 'A5'), pad(p, 'B5')].filter((q): q is Pad => !!q && live(q.net));
      const data = ['A6', 'A7', 'B6', 'B7'].map((n) => pad(p, n)).filter((q): q is Pad => !!q && cc.some((c) => c.net === q.net));
      if (data.length) out.push({ rule: 'usbc', severity: 'fail', title: `${who(p)}: data pins on ${base(data[0]!.net)}`,
        detail: `${p.ref}'s pads ${data.map((q) => q.num).join(', ')} carry D+ and D−, and they are on ${base(data[0]!.net)} with the CC pin (${cc.map((q) => q.num).join(', ')}). CC tells the charger what is plugged in through its own 5.1 kΩ resistor; joined to the data lines, a cable with either in use upsets it and the port may give no power. Take the data pins off this net${data.length === 4 ? ': for a socket that only takes power, leave them open' : ''}.`, nets: [data[0]!.net], at: data[0]!.at });
      const role = (q: Pad) => (pinNames(q).some((t) => /^(USB_?)?(D\+|DP)\d?$/.test(t)) ? '+' : pinNames(q).some((t) => /^(USB_?)?(D-|DM|DN)\d?$/.test(t)) ? '-' : '');
      const says = (n: string) => (/(D\+|DP|D_P|USBD?_?P)\d?$/i.test(base(n)) ? '+' : /(D-|DM|DN|D_N|D_M|USBD?_?N)\d?$/i.test(base(n)) ? '-' : '');
      const lines = p.pads.filter((q) => live(q.net) && role(q) && says(q.net));
      const bad = lines.filter((q) => role(q) !== says(q.net));
      if (lines.length >= 2 && bad.length === lines.length && new Set(bad.map(role)).size === 2) {
        // The chip's own pins agree with the nets' names, so the lines do not cross back.
        const end = (q: Pad) => [...viaSeries(b, q.net, 100)].flatMap((n) => others(b, n, p).filter(chip).flatMap((u) => u.pads.filter((x) => x.net === n).map((x) => ({ u, sign: chipUsb(u, x) })))).find((x) => x.sign);
        const ends = bad.map((q) => ({ q, e: end(q) }));
        const sure = ends.every(({ q, e }) => e && e.sign === says(q.net));
        const swaps = ends.some(({ e }) => e && /ESP32-?[SC]\d/i.test(ident(e.u)));
        out.push({ rule: 'wiring', severity: sure && !swaps ? 'fail' : 'warn', title: `${who(p)}: D+ and D− crossed at the socket`,
          detail: `${p.ref}'s D+ pin is on ${base(bad.find((q) => role(q) === '+')!.net)} and its D− pin on ${base(bad.find((q) => role(q) === '-')!.net)}${sure ? `, and ${ends[0]!.e!.u.ref} has them the right way round` : ''}. ${sure ? (swaps ? 'The computer sees nothing on this port unless the firmware exchanges the two pins.' : 'The computer sees nothing on this port.') : 'Unless the lines cross back on the way, the computer sees nothing on this port.'} Swap the two nets at ${p.ref}, or check the socket's pin numbers against its drawing.`, nets: [...new Set(bad.map((q) => q.net))], at: bad[0]!.at });
      }
    }
    // The Raspberry Pi names its HAT ID bus ID_SD (data) and ID_SC (clock).
    const wrong = p.pads.filter((q) => live(q.net) && ((pinNames(q).includes('SDA') && /(^|_)ID_SC/i.test(base(q.net))) || (pinNames(q).includes('SCL') && /(^|_)ID_SD/i.test(base(q.net)))));
    if (wrong.length === 2) out.push({ rule: 'wiring', severity: 'fail', title: `${who(p)}: SDA and SCL swapped on the HAT's ID bus`,
      detail: `The Raspberry Pi's ID_SD is the data line and ID_SC the clock. ${p.ref} has ${wrong.map((q) => `${pinNames(q)[0]} on ${base(q.net)}`).join(' and ')}, so the Pi cannot read it and does not recognise the HAT. Swap the two nets at ${p.ref}.`, nets: wrong.map((q) => q.net), at: wrong[0]!.at });
  }
  return out;
}

/** The RP2040's and RP2350's SPI lines repeat every four GPIOs: receive, chip select, clock, transmit (datasheet, GPIO functions). */
function picoSpi(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts.filter((x) => /RP2040|RP235\d/i.test(x.value) && x.pads.length >= 40)) {
    const buses = new Map<string, { q: Pad; g: number; job: 'SCK' | 'MOSI' | 'MISO' }[]>();
    for (const q of p.pads.filter((x) => live(x.net))) {
      const g = pinNames(q).map((t) => /^(GPIO|GP)(\d+)$/.exec(t)).find(Boolean), t = base(q.net).toUpperCase();
      const m = /(^|[^A-Z])(SCK|SCLK|SPI_?CLO?C?K|MOSI|COPI|MISO|CIPO)(\d?)(?=[^A-Z]|$)/.exec(t);
      if (!g || !m || /I2S|QSPI|PIO/.test(t)) continue;
      const job = /MOSI|COPI/.test(m[2]!) ? 'MOSI' : /MISO|CIPO/.test(m[2]!) ? 'MISO' : 'SCK';
      const key = `${t.slice(0, m.index).replace(/_?SPI$/, '')}|${m[3]}`;
      buses.set(key, [...(buses.get(key) ?? []), { q, g: +g[2]!, job }]);
    }
    for (const bus of buses.values()) {
      if (bus.length !== 3 || new Set(bus.map((x) => x.job)).size !== 3) continue;
      const want = { SCK: 2, MOSI: 3, MISO: 0 }, back = { SCK: 2, MOSI: 0, MISO: 3 };
      const bad = bus.filter((x) => x.g % 4 !== want[x.job]);
      // As the peripheral of another controller it receives on MOSI.
      if (!bad.length || bus.every((x) => x.g % 4 === back[x.job])) continue;
      const job = (g: number) => ['SPI receive (MISO)', 'SPI chip select', 'the SPI clock', 'SPI transmit (MOSI)'][g % 4];
      out.push({ rule: 'mcu', severity: 'warn', title: `${who(p)}: ${base(bad[0]!.q.net)} on GPIO${bad[0]!.g}, which cannot be ${bad[0]!.job}`,
        detail: `${bad.map((x) => `${base(x.q.net)} is on GPIO${x.g}, which is ${job(x.g)}`).join('; ')} in the chip's table of functions. The SPI hardware cannot use the bus this way; only a PIO program or slow software could. Clock goes on GPIO 2, 6, 10, 14, 18, 22 or 26, MOSI on the pin after it, and MISO on a multiple of four.`, nets: bad.map((x) => x.q.net), at: bad[0]!.q.at });
    }
  }
  return out;
}

/** The same mistake on several of the same part is one finding. */
function together(all: Finding[]): Finding[] {
  const groups = new Map<string, { ref: string; value: string; rest: string; f: Finding }[]>();
  for (const f of all) {
    const [, ref, value, rest] = /^(\S+) \((.*)\): (.*)$/.exec(f.title) ?? ['', f.title, '', ''];
    const key = `${f.severity}|${value}|${rest || f.title}`;
    groups.set(key, [...(groups.get(key) ?? []), { ref: ref!, value: value!, rest: rest!, f }]);
  }
  return [...groups.values()].map((g) => {
    g.sort((x, y) => x.ref.localeCompare(y.ref, undefined, { numeric: true }));
    const { value, rest, f } = g[0]!, refs = g.map((x) => x.ref);
    return g.length === 1 ? f : { ...f, title: `${g.length} × ${value} (${refs.slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''}): ${rest}`, detail: `${f.detail} The same goes for ${refs.slice(1).join(', ')}.`, nets: [...new Set(g.flatMap((x) => x.f.nets))] };
  });
}

export const families = (b: Board): Finding[] => together([...transistors(b), ...twoWayParts(b), ...converters(b), ...sockets(b), ...picoSpi(b)]);
