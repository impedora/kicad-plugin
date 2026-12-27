// Parts that are there but the wrong size or missing their companions: an LDO with no output capacitor
// (it oscillates), an LED resistor that lets 60 mA through, I2C pull-ups too strong for the bus to pull
// low, an RP2040 wired to USB with no 27 Ω, a USB port with no ESD protection.
import type { Board, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { ohms, farads, isCap, pinNames, viaSeries, CONNECTOR, ESD, ident, rail, anyGnd, pastSwitch, returns, DEVBOARD } from './design';
import { MAX36 } from './io';
import { relead } from './pinouts';
import { railVolts } from './ratings';
import { each } from './guard';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
/** Two connected pads; a capacitor drawn on a package with more (a SOT-223, two of its pads joined) counts by its nets. */
const two = (p: Part) => p.pads.filter((q) => live(q.net)).length === 2 || (/^C\d/.test(p.ref) && p.pads.length <= 4 && new Set(p.pads.map((q) => q.net).filter(live)).size === 2);
const fmtA = (a: number) => (a < 1 ? `${Math.round(a * 1000)} mA` : `${+a.toFixed(2)} A`);

/** Linear regulators known by their value. Most need an output capacitor to be stable at all. */
const LDO = /AMS1117|LM1117|LD1117|NCP1117|AZ1117|SPX1117|TLV1117|AP2112|AP2125|AP2138|AP7361|AP7365|AP7333|XC6206|XC6220|XC6210|MCP1700|MCP1702|MCP1703|MCP1711|MCP1725|MCP1825|MCP1826|MIC5219|MIC5504|MIC5205|MIC5225|TLV7(?!0[1-4][12](?!\d))\d{2,3}|TPS7A\d|TPS73\d|TPS79\d|LP2985|LP5907|LP38\d\d|LP2992|RT9013|RT9080|RT9193|HT73\d\d|HT75\d\d|ME6211|ME6206|SPX3819|LM1086|LM1085|LDK1\d0|LDL1\d\d|LD39\d\d|BL8555|NCV8114|NCP7\d\d|NCP1[0-6]\d|LM78\d\d|L78\d\d|LM29\d\d|LM317/i;

/**
 * A fixed LDO's output from its part number: AMS1117-3.3, AP2112K-1.8, TI's TLV75533 / TLV77525 / TPS7A0518
 * (the last two digits, tenths of a volt), XC6206P332, MCP1700-3302, ME6211C33, HT7333, NCP115AMX330.
 */
export function fixedVolts(v: string): number | null {
  // 00 and 01 are the adjustable versions (TPS7A4901, TLV70001): they make what their divider sets.
  const tenths = (d: string) => (Number(d) >= 7 ? Number(d) / 10 : null);
  let m = v.match(/[-_](\d)[.V](\d{1,2})(?![\d])/i);
  if (m) return Number(`${m[1]}.${m[2]}`);
  if ((m = v.match(/^(?:TLV7\d{2}|TLV7\d{3}|TPS7A\d{2}|TPS7\d{2})(\d{2})(?=[A-Z]|$)/i))) return tenths(m[1]);
  if ((m = v.match(/^XC62\d\d[A-Z](\d{2})\d/i))) return tenths(m[1]);
  if ((m = v.match(/^MCP17\d\d[A-Z]?-(\d{2})\d{2}/i))) return tenths(m[1]);
  if ((m = v.match(/^(?:ME62\d\d[A-Z]|RT90\d\d-|HT7[35])(\d{2})(?=\D|$)/i))) return tenths(m[1]);
  if ((m = v.match(/^NCP1\d\d[A-Z]*?(\d)(\d{2})T/i))) return Number(`${m[1]}.${m[2]}`);
  return null;
}

/** A supply's voltage: by its name, or 5 V for a VBUS. */
const supplyVolts = (n: string): number | null => { const v = railVolts(n); return v !== null && v > 0 ? v : /VBUS/i.test(base(n)) && !/DET|SENS|SNS|MON|ADC|DIV/i.test(base(n)) ? 5 : null; };

/**
 * A regulator's enable pin left open. Most have no pull-up inside (TI, Diodes, Richtek LDOs and bucks say
 * "do not leave floating"): it floats, and the output comes and goes with noise and humidity.
 */
/** Load switches and eFuses: an enable on ground or an input on ground keeps them off too. */
const SWITCH = /TPS20\d\d|TPS25\d{2,}|TPS22\d{3}|AP22\d\d|SY628\d|MIC20\d\d|RT974\d|STMPS\d|NCP380|SIP32\d+|FPF\d{4}/i;
/**
 * Parts whose enable may stay open: a pull-up or a current source inside turns them on (TI's TPS54xxx, TPS54x0,
 * TPS6293x and LMR140x0/LMR160x0 bucks and TPS2660 and TPS2663 eFuses, Diodes' AP62xxx, AP632xx and AP64xxx, and TPS709 LDOs), or they run with the pin
 * low and it is low when open (the LM257x/LM259x/LM267x ON/OFF pin, XLSEMI's XL1509, XL7005A and XL7015).
 * Not the TPS54202H: its EN has a pull-down.
 */
export const OPEN_RUNS = /TPS54\d+(?![\dH])|TPS5[45][1-5]0(?!\d)|TPS6293\d|TPS266[03]|AP632\d\d|AP6[24]\d{3}|TPS709|LMR1[46]0[1-6]0|LM25(7[4-6]|9[2-6])|LM267\d|XL(1509|2576|2596|70[01]5)|LM5000/i;
const REGULATOR = /AMS1117|LM1117|LD1117|AP211\d|XC62\d\d|MIC5\d{3}|RT90\d\d|LP59\d\d|TLV7\d|TPS7A?\d|TLV61\d|TPS61\d|MT36\d\d|NCP1[0-6]\d|MCP17\d\d|ME62\d\d|SPX\d{4}|NCP1\d\d|AP7\d{3}|LP29\d\d|TPS6\d|TPS5\d|TPS62|TPS56|TLV62|MP1\d{3}|MP2\d{3}|AP6\d{4}|AP3\d{3}|SY8\d{3}|RT8\d{3}|LMR\d|LM2\d{3}|MT2\d{3}|TX4\d{3}|XL\d{4}|LDO|BUCK/i;
function enables(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => /^(U|IC|VR|PS)\d/i.test(p.ref) && (REGULATOR.test(p.value) || SWITCH.test(p.value)))) {
    for (const q of u.pads.filter((x) => pinNames(x).some((t) => /^~?(EN|CE|SHDN|ENABLE|ON|EN\/UVLO|SHDN\/EN)$/.test(t.replace(/[{}]|OVERLINE/g, ''))))) {
      // Tied straight to ground (not through a resistor), an active-high enable keeps the part off for good.
      // The LM2596/LM2576 family's ON/OFF pin is on when low, whatever its symbol's overbar says.
      if (GND.test(base(q.net)) && !/^~|OVERLINE|SHDN|ON\/OFF/i.test(q.fn ?? '') && !/SHDN/.test(pinNames(q)[0]) && !/LM25(7\d|9\d)|LM267\d|XL(1509|2576|2596|70[01]5)|150\s?KHZ.*BUCK/i.test(u.value)) {
        out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): ${pinNames(q)[0]} tied to ${base(q.net)}`, detail: `${u.ref}'s enable pin (${pinNames(q)[0]}) is on ${base(q.net)}: the regulator never turns on and its rail stays dead. Tie it to the input (through a resistor, or straight), or drive it from a GPIO with a pull-down.`, nets: [q.net], at: q.at });
        continue;
      }
      if (q.net && !/^unconnected-/i.test(q.net)) continue;
      if (q.type === 'no_connect' || OPEN_RUNS.test(u.value) || !REGULATOR.test(u.value) || !u.pads.some((x) => live(x.net))) continue;
      out.push({ rule: 'power', severity: 'warn', title: `${u.ref} (${u.value}): ${pinNames(q)[0]} is not connected`, detail: `${u.ref}'s enable pin (${pinNames(q)[0]}) has no net. Most regulators have no pull-up inside and their datasheets say not to leave it floating: it picks up noise, and the output turns on, off or half on at random. Tie it to the input through a resistor (or straight to it), or drive it from a GPIO with a pull-down. If this part's datasheet gives an internal pull-up, leaving it open is fine.`, nets: [], at: q.at });
    }
  }
  return out;
}

function ldos(b: Board): Finding[] {
  const out: Finding[] = [];
  // Through a sense resistor (1 Ω or less), a ferrite bead, a 0 Ω link or a jumper, the capacitor beyond still counts.
  const near = (net: string) => {
    const s = new Set([net]);
    for (let k = 0; k < 3; k++) for (const p of b.parts.filter((x) => two(x) && x.pads.some((q) => s.has(q.net)) && ((/^R\d/.test(x.ref) && (ohms(x.value) ?? 9) <= 1) || /^(FB|JP|SJ)\d/i.test(x.ref) || (/^L\d/.test(x.ref) && /BEAD|FERRITE|BLM|@|OHM/i.test(ident(x)))))) for (const q of p.pads) if (live(q.net) && !GND.test(base(q.net))) s.add(q.net);
    return s;
  };
  // A ground named for its half of the board (GND_R, GND_L on a split keyboard) is ground too.
  // So is the net on the regulator's own ground pin, whatever its name (COM, AVSS, the bottom of an EEG chip's floating supply).
  const zero = returns(b);
  const caps = (net: string, own: Set<string>) => { const s = near(net); return b.parts.filter((c) => isCap(c) && two(c) && c.pads.some((q) => s.has(q.net)) && c.pads.some((q) => !s.has(q.net) && (zero.has(q.net) || own.has(q.net)))); };
  // On a pin header it is a regulator module, wired in its board's own order whatever the chip's symbol says.
  const header = (p: Part) => /^(Connector|PinHeader|PinSocket)/i.test(p.lib ?? '');
  for (const u0 of b.parts.filter((p) => /^(U|IC|VR|Q)\d/i.test(p.ref) && LDO.test(p.value) && !header(p) && new Set(p.pads.map((q) => q.num)).size <= 12)) {
    // A project library that numbers the tab 3 is read by where its leads sit (relead).
    const u = !u0.pads.some((q) => q.fn) && /1117|LM108[56]/i.test(u0.value) ? relead(u0) : u0;
    if (!u) continue;
    const pin = (re: RegExp, nums: string[]) => u.pads.find((q) => live(q.net) && pinNames(q).some((t) => re.test(t))) ?? (u.pads.some((q) => q.fn) ? undefined : u.pads.find((q) => live(q.net) && nums.includes(q.num)));
    // A board without pin names (KiCad 5): the common packages' pinouts.
    const [o, i] = /1117|LM1086|LM1085/i.test(u.value) ? [['2'], ['3']] : /XC6206|XC6210/i.test(u.value) ? [['2'], ['3']] : /HT7[35]\d\d/i.test(u.value) && u.pads.length === 3 ? [['3'], ['2']] : /AP2112|ME6211|RT9013|XC6220|MIC5504|AP7333|SPX3819|LP5907|TLV7[05]\d/i.test(u.value) && u.pads.length === 5 ? [['5'], ['1']] : [[], []];
    const vout = pin(/^V?OUT\d*$|^VO$/, o), vin = pin(/^V?IN\d*$|^VI$/, i);
    if (!vout || !vin || GND.test(base(vout.net))) continue;
    const name = `${u.ref} (${u.value})`;
    if (GND.test(base(vin.net))) {
      out.push({ rule: 'power', severity: 'fail', title: `${name}: input on ${base(vin.net)}`, detail: `${u.ref}'s input pin is on ${base(vin.net)}: nothing feeds it, so ${base(vout.net)} never comes up (and whatever drives the output backfeeds the regulator). Its input belongs on the supply it regulates from.`, nets: [vin.net], at: vin.at });
      continue;
    }
    // Input and output on one net: the regulator is bypassed, and the full input voltage reaches its loads.
    if (vout.net === vin.net) {
      out.push({ rule: 'power', severity: 'fail', title: `${name}: input and output both on ${base(vin.net)}`, detail: `${u.ref}'s input and output pins are on the same net, ${base(vin.net)}: the regulator is shorted out and does nothing, so whatever feeds ${base(vin.net)} reaches every part on it unregulated. The output belongs on its own net (the rail it makes), with its capacitor.`, nets: [vin.net], at: vout.at });
      continue;
    }
    // Input and output swapped: the input on a lower rail than the output (or on the very rail a fixed part makes).
    const vSet = fixedVolts(u.value);
    // A VBUS fed from a battery or bench connector (an XT60, a screw terminal, a barrel jack) is a system bus at
    // whatever that supplies, not USB's 5 V.
    const bus = (n: string) => railVolts(n) === null && /VBUS/i.test(base(n)) && b.parts.some((p) => /^(J|P|CN|X)\d/i.test(p.ref) && p.pads.some((q) => q.net === n) && /XT\d\d|AMASS|Phoenix|TerminalBlock|Terminal_?Block|Screw|BarrelJack|Barrel_?Jack|DC.?JACK|Anderson|Powerpole|MSTB|MKDS|KF\d{3}|DG\d{3}/i.test(`${p.lib} ${p.value}`));
    // FILT_VIN_3V3A is the input of the 3.3 V regulator, not 3.3 V.
    const inputOf = (n: string) => /(^|_)V?IN_?\d+V\d*[A-Z]?$/i.test(base(n)) && vSet !== null && Math.abs((railVolts(n) ?? 0) - vSet) < 0.05;
    const vI = bus(vin.net) || inputOf(vin.net) ? null : supplyVolts(vin.net), vO = bus(vout.net) ? null : supplyVolts(vout.net);
    // Or the output on a rail well above what a fixed part makes (a 3.3 V part's output on +5V).
    // The input on the very rail a fixed part makes is a second regulator after another (a 3.3 V LDO from +3.3V
    // for a microphone), not a swap, when another regulator's output feeds that rail or two or more other chips
    // run from it: then it is the board's supply. It has no headroom, which is worth a warning.
    const fedElsewhere = b.parts.some((p) => p.ref !== u.ref && /^(U|IC|VR|PS)\d/i.test(p.ref) && p.pads.some((q) => q.net === vin.net && (q.type === 'power_out' || pinNames(q).some((t) => /^V?OUT\d*$|^VO$|^SW$|^LX$/.test(t)))))
      || b.parts.filter((p) => p.ref !== u.ref && /^(U|IC)\d/i.test(p.ref) && p.pads.some((q) => q.net === vin.net && q.type === 'power_in')).length >= 2;
    if (vI !== null && vSet !== null && vO === null && Math.abs(vI - vSet) < 0.05 && fedElsewhere) {
      out.push({ rule: 'power', severity: 'warn', title: `${name}: makes ${vSet} V from ${base(vin.net)}`, detail: `${u.ref} is a ${vSet} V regulator fed from ${base(vin.net)}, which is already ${vI} V. With no headroom it runs in dropout: ${base(vout.net)} sits a dropout below ${base(vin.net)} and carries its ripple. That is fine if it is there as a switch; for a quieter supply, feed it from a higher rail or pick a lower output voltage.`, nets: [vin.net, vout.net], at: vin.at });
      continue;
    }
    // The input's voltage is not known, and the output is on a rail the part can't make: the wrong part, or its input and output swapped.
    if (vI === null && vSet !== null && vO !== null && vO > vSet + 0.5) {
      out.push({ rule: 'power', severity: 'fail', title: `${name}: a ${vSet} V regulator on ${base(vout.net)}`, detail: `${u.ref} makes ${vSet} V, and its output pin is on ${base(vout.net)} (${vO} V), with ${base(vin.net)} on its input. Either the part is the wrong version (order the ${vO} V one), or its input and output are swapped and it is fed from ${base(vout.net)}. As drawn, ${base(vout.net)} never reaches ${vO} V.`, nets: [vin.net, vout.net], at: vout.at });
      continue;
    }
    // Fed from as much as the output's name says (VBUS in, +5V out): nothing is swapped, the net's name and the part disagree.
    // With 3.3 V chips on it the name is wrong, and the board works.
    if (vI !== null && vSet !== null && vO !== null && vO > vSet + 0.5 && vI > vSet + 0.5 && Math.abs(vI - vO) <= 0.2) {
      const low = b.parts.some((p) => p !== u && MAX36.test(ident(p)) && !DEVBOARD.test(ident(p)) && p.pads.some((q) => q.net === vout.net));
      out.push({ rule: 'power', severity: low ? 'warn' : 'fail', title: `${name}: a ${vSet} V regulator on ${base(vout.net)}`, detail: `${u.ref} makes ${vSet} V, and its output is the net ${base(vout.net)}. ${low ? `The chips on that net want ${vSet} V, so the board works and only the name is wrong. Rename the net, before someone connects a real ${vO} V part to it.` : `Every part there gets ${vSet} V instead of ${vO} V. Either the net has the wrong name, or ${u.ref} should be the ${vO} V version.`}`, nets: [vout.net], at: vout.at });
      continue;
    }
    if ((vI !== null && ((vO !== null && vI < vO - 0.2) || (vSet !== null && vO === null && Math.abs(vI - vSet) < 0.05))) || (vSet !== null && vO !== null && vO > vSet + 0.5 && (vI === null || vI <= vO))) {
      out.push({ rule: 'power', severity: 'fail', title: `${name}: input on ${base(vin.net)}, output on ${base(vout.net)}`, detail: `${u.ref}'s input pin sits on ${base(vin.net)}${vI !== null ? ` (${vI} V)` : ''} and its output on ${base(vout.net)}${vO !== null ? ` (${vO} V)` : ''}${vSet !== null ? `, and it makes ${vSet} V` : ''}: the input and output look swapped. A linear regulator only drops voltage; fed from its output side it passes nothing, or back-feeds the input through its body diode. Swap the two nets on the symbol's IN and OUT pins.`, nets: [vin.net, vout.net], at: vin.at });
      continue;
    }
    // By what each side feeds: the output on another supply's output (a mains module's +Vout, a battery), with
    // nothing else there but connectors, while the input feeds the chips' supply pins: the two are swapped.
    // An output feeding only a connector is a rail made for another board, and passes.
    {
      const feeds = (net: string) => { const s = near(net); return b.parts.filter((p) => p.ref !== u.ref && /^(U|IC)\d/i.test(p.ref) && p.pads.some((q) => s.has(q.net) && (q.type === 'power_in' || /^(A|D|IO)?V(CC|DD)|^VIN$|^3V3$|^5V$/.test(pinNames(q)[0] ?? '')))); };
      const loadsOut = (net: string) => { const s = near(net); return b.parts.filter((p) => p.ref !== u.ref && p.pads.some((q) => s.has(q.net)) && !(/^(C|R|FB|L|TP)\d/i.test(p.ref) && p.pads.length <= 2)); };
      const outOnly = loadsOut(vout.net), chipsIn = feeds(vin.net);
      const source = (p: Part) => (CONNECTOR(p) && !/^TP\d/i.test(p.ref)) || /^(PS|BT)\d/i.test(p.ref) || p.pads.some((q) => q.type === 'power_out' && near(vout.net).has(q.net));
      const supply = (p: Part) => /^(PS|BT)\d/i.test(p.ref) || p.pads.some((q) => q.type === 'power_out' && near(vout.net).has(q.net));
      // From 3.3 V down to 1.35 V is no swap: a chip's core supply, on a pin KiCad types as an output (an STM32H7's VCAP).
      if (outOnly.length && outOnly.every(source) && outOnly.some(supply) && chipsIn.length >= 2 && !(vI !== null && vO !== null && vI > vO + 0.2)) {
        out.push({ rule: 'power', severity: 'warn', title: `${name}: output feeds only ${outOnly.map((p) => p.ref).join(', ')}`, detail: `${u.ref}'s output (${base(vout.net)}) goes only to ${outOnly.map((p) => `${p.ref} (${p.value})`).join(', ')}, where power comes in, while its input (${base(vin.net)}) feeds ${chipsIn.slice(0, 3).map((p) => p.ref).join(', ')}${chipsIn.length > 3 ? ' and more' : ''}. Power usually comes in at a connector and the regulator's output feeds the chips: its IN and OUT look swapped. If it does make a rail for another board on purpose, ignore this.`, nets: [vin.net, vout.net], at: vin.at });
        continue;
      }
    }
    // The 78xx family and LM317 are stable without one; the rest are not.
    const needs = !/LM78|L78|LM317/i.test(u.value);
    const own = new Set(u.pads.filter((q) => live(q.net) && pinNames(q).some((t) => /^(A|P)?GND$|^VSS$/.test(t))).map((q) => q.net));
    const co = caps(vout.net, own), ci = caps(vin.net, own);
    // Its output goes straight into a switch or a jumper, and the capacitors sit behind it.
    const pass = b.parts.filter((p) => p.ref !== u.ref && p.pads.some((q) => q.net === vout.net));
    // A negative regulator's output is often called VSS or VSSA: past a jumper, those count too.
    const behind = pastSwitch(b, u, vout.net).some((n) => caps(n, own).length > 0)
      || (/TPS7A3[03]|LM337|79\d\d|LT3015|LT1964|ADP7182/i.test(u.value) && pass.some((p) => /^(JP|SJ|R)\d/i.test(p.ref) && two(p) && (!/^R/.test(p.ref) || (ohms(p.value) ?? 9) <= 1) && p.pads.some((q) => live(q.net) && q.net !== vout.net && !own.has(q.net) && b.parts.some((c) => /^C\d/.test(c.ref) && two(c) && c.pads.some((x) => x.net === q.net)))));
    // An LM317 whose output goes to one resistor and nowhere else is a current source: there is no voltage to hold.
    const constant = /LM317/i.test(u.value) && pass.length === 1 && /^R\d/.test(pass[0].ref);
    if (!co.length && !behind && !constant) out.push({ rule: 'power', severity: needs ? 'fail' : 'warn', title: `${name}: no output capacitor on ${base(vout.net)}`, detail: `No capacitor to ground sits on ${base(vout.net)}, the output of ${u.ref}. ${needs ? `A linear regulator's loop is stable only with the output capacitor its datasheet gives (1 µF ceramic for most modern LDOs; 10 to 22 µF, often tantalum, for the 1117 family): without it the output oscillates or rings on every load step.` : 'It runs without one, but its datasheet asks for 0.1 µF at the output for transient response.'} Put it right at the pin.`, nets: [vout.net], at: vout.at });
    // Output capacitance in picofarads only: a microfarad value entered as pF (10p for 10u). The LDO is not stable on it.
    const cof = co.map((c) => farads(c.value)).filter((f): f is number => f !== null);
    const tot = cof.reduce((a, f) => a + f, 0);
    if (needs && co.length && cof.length === co.length && tot < 0.47e-6 && Math.max(...cof) < 10e-9) out.push({ rule: 'power', severity: 'fail', title: `${name}: ${fmtF(tot)} on its output`, detail: `The capacitors on ${base(vout.net)}, the output of ${u.ref}, add up to ${fmtF(tot)} (${co.slice(0, 6).map((c) => `${c.ref} ${c.value}`).join(', ')}${co.length > 6 ? ', …' : ''}). A linear regulator needs about 1 µF or more there (its datasheet gives the minimum and the ESR range) to keep its loop stable; with this little it oscillates. A µF value entered as pF?`, nets: [vout.net], at: vout.at });
    // The rail as a whole has enough, but what sits at the pin is picofarads (10p for 10u): within 10 mm of the
    // output pin less than 0.47 µF, and the nearest capacitor under 1 nF. The loop sees the far capacitors through
    // the trace's inductance, so the regulator can still ring.
    else if (needs && co.length && cof.length === co.length) {
      const d = (c: Part) => Math.min(...c.pads.map((q) => Math.hypot(q.at.x - vout.at.x, q.at.y - vout.at.y)));
      const close = co.filter((c) => d(c) <= 10), first = [...co].sort((x, y) => d(x) - d(y))[0];
      const fc = farads(first.value) ?? 1, sum = close.reduce((a, c) => a + (farads(c.value) ?? 0), 0);
      if (fc < 1e-9 && sum < 0.47e-6) out.push({ rule: 'power', severity: 'warn', title: `${name}: ${first.ref} at its output is ${first.value}`, detail: `The capacitor at ${u.ref}'s output pin, ${first.ref}, is ${first.value}, and everything within 10 mm of the pin adds up to ${fmtF(sum)}. A linear regulator wants about 1 µF or more right at its output (its datasheet gives the minimum and the ESR range); the larger capacitors further along ${base(vout.net)} sit behind the trace's inductance, and it can oscillate. A µF value entered as pF?`, nets: [vout.net], at: first.at });
    }
    if (!ci.length) out.push({ rule: 'power', severity: 'warn', title: `${name}: no input capacitor on ${base(vin.net)}`, detail: `No capacitor to ground sits on ${base(vin.net)}, the input of ${u.ref}. Its datasheet asks for one at the input pin (typically 1 µF, 0.33 µF for the 78xx), more so when it is fed through a long wire or a cable: without it, the input inductance can make the regulator oscillate.`, nets: [vin.net], at: vin.at });
  }
  return out;
}

/**
 * Any other power part (a buck module, a load switch, an eFuse) with its VIN and VOUT pins on one supply net:
 * shorted out. LDOs are told above, with their own words.
 */
function bypassed(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => /^(U|IC|PS|VR)\d/i.test(p.ref) && p.pads.length <= 24 && !LDO.test(p.value))) {
    const vin = u.pads.find((q) => live(q.net) && pinNames(q).some((t) => /^(V?IN|VI|PVIN)\d*$/.test(t)));
    const vout = u.pads.find((q) => live(q.net) && pinNames(q).some((t) => /^(V?OUT|VO)\d*$/.test(t)));
    if (vin && GND.test(base(vin.net)) && (REGULATOR.test(u.value) || SWITCH.test(u.value) || u.pads.some((q) => /^(SW|LX|V?FB)$/.test((pinNames(q)[0] ?? '').replace(/[_{}]/g, ''))))) {
      out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): ${pinNames(vin)[0]} on ${base(vin.net)}`, detail: `${u.ref}'s input pin (${pinNames(vin)[0]}) is on ${base(vin.net)}: the converter has no supply and its output never comes up. Its input belongs on the rail it runs from, with its input capacitor.`, nets: [vin.net], at: vin.at });
      continue;
    }
    if (!vin || !vout || vin.net !== vout.net || !(rail(vin.net) || /VBUS|VIN|VSYS|VBAT|PWR/i.test(base(vin.net)))) continue;
    out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): ${pinNames(vin)[0]} and ${pinNames(vout)[0]} both on ${base(vin.net)}`, detail: `${u.ref}'s input and output are on the same net, ${base(vin.net)}: the part is shorted out and does nothing (no regulation, switching or current limit), and whatever feeds ${base(vin.net)} reaches its loads directly. Its output belongs on a net of its own.`, nets: [vin.net], at: vout.at });
  }
  return out;
}

const fmtF = (f: number) => (f >= 1e-6 ? `${+(f * 1e6).toPrecision(3)} µF` : f >= 1e-9 ? `${+(f * 1e9).toPrecision(3)} nF` : `${+(f * 1e12).toPrecision(3)} pF`);

/** An inductance from a value: 4.7uH, 4u7, 10µH, 470nH, 2.2mH, 4R7 (µH, as inductor makers mark them). */
export function henries(v: string): number | null {
  const s = v.replace(/^L_/i, '').replace(/[µμ]/g, 'u').replace(/(\d)\s+([num]H?)\b/gi, '$1$2').split(/[\s/_,]/)[0].replace(/H$/i, '');
  const u = (c: string) => ({ n: 1e-9, u: 1e-6, m: 1e-3 } as Record<string, number>)[c.toLowerCase()];
  let m = s.match(/^(\d+)([num])(\d+)$/i);
  if (m) return Number(`${m[1]}.${m[3]}`) * u(m[2]);
  m = s.match(/^(\d+(?:\.\d+)?)([num])$/i);
  if (m) return Number(m[1]) * u(m[2]);
  m = s.match(/^(\d+)R(\d+)$/i);
  return m ? Number(`${m[1]}.${m[2]}`) * 1e-6 : null;
}

/**
 * A switching regulator's parts in the wrong unit: its inductor (4.7 nH for 4.7 µH: a short at its frequency)
 * and its bootstrap capacitor (100 pF for 100 nF: the high-side switch cannot turn on). And a CAN or RS-485
 * terminator that is not about 120 Ω.
 */
const SMALL_BST = /^LM(516[3489]|501[23])/i;
function wrongUnits(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => /^(U|IC|PS|VR)\d/i.test(p.ref) && p.pads.some((q) => /^(V?FB|VOS|VSENSE)$/.test((pinNames(q)[0] ?? '').replace(/[_{}]/g, ''))))) {
    const sw = u.pads.find((q) => live(q.net) && /^(SW|LX|PH)$/.test(pinNames(q)[0] ?? ''));
    if (!sw) continue;
    for (const l of b.parts.filter((p) => /^L\d/.test(p.ref) && two(p) && p.pads.some((q) => q.net === sw.net) && !/BEAD|FERRITE|BLM|@|OHM/i.test(ident(p)))) {
      const h = henries(l.value);
      if (h === null || (h >= 0.1e-6 && h <= 2.2e-3)) continue;
      out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): inductor ${l.ref} is ${l.value}`, detail: `${l.ref} (${l.value}) is the inductor on ${u.ref}'s switch pin. Converters like this one take about 0.47 to 100 µH (its datasheet gives the value for its frequency and output); ${l.value} is ${h < 0.1e-6 ? 'a short at the switching frequency: the current ramps up at once and the part trips its limit or burns' : 'far too much: the converter cannot ramp its current and the output sags'}. A µH value entered in the wrong unit?`, nets: [sw.net], at: l.at });
    }
    const bs = u.pads.find((q) => live(q.net) && /^(BST|BS|BOOT|CB|CBOOT|BTST|BOOTSTRAP)$/.test(pinNames(q)[0] ?? ''));
    if (!bs) continue;
    for (const c of b.parts.filter((p) => /^C\d/.test(p.ref) && two(p) && p.pads.some((q) => q.net === bs.net) && p.pads.some((q) => q.net === sw.net))) {
      const f = farads(c.value);
      // TI's LM5012/LM5013, LM5163/LM5164 and LM5168/LM5169 drive a small power FET from their own VCC regulator: their datasheets
      // ask for 2.2 nF exactly and cap it at 2.5 nF, as a larger one overloads the regulator and damages the chip.
      if (SMALL_BST.test(ident(u))) {
        if (f === null || (f >= 1.5e-9 && f <= 2.5e-9)) continue;
        out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): bootstrap capacitor ${c.ref} is ${c.value}`, detail: `${c.ref} (${c.value}) is ${u.ref}'s bootstrap capacitor, between ${pinNames(bs)[0]} and ${pinNames(sw)[0]}. TI's datasheet for this converter asks for 2.2 nF (50 V, X7R) and no more than 2.5 nF: ${f > 2.5e-9 ? 'a larger one overloads its internal VCC regulator and damages the chip' : 'a smaller one runs flat within a cycle, so the high-side switch does not fully turn on'}. Use 2.2 nF.`, nets: [bs.net], at: c.at });
        continue;
      }
      if (f === null || (f >= 4.7e-9 && f <= 2.2e-6)) continue;
      out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): bootstrap capacitor ${c.ref} is ${c.value}`, detail: `${c.ref} (${c.value}) is ${u.ref}'s bootstrap capacitor, between ${pinNames(bs)[0]} and ${pinNames(sw)[0]}. It powers the high-side switch's gate drive every cycle: datasheets ask for about 0.1 µF (10 nF to 1 µF). ${f < 4.7e-9 ? `${c.value} runs flat within a cycle, so the switch never fully turns on and the output stays low or the part overheats` : `${c.value} charges too slowly at start-up`}. A value in the wrong unit?`, nets: [bs.net], at: c.at });
    }
  }
  for (const r of b.parts.filter((p) => /^R\d/.test(p.ref) && two(p))) {
    const ns = r.pads.map((q) => base(q.net).toUpperCase());
    const can = ns.every((n) => /CAN/.test(n)) && ns.some((n) => /(H|P)\d*$|_H_|HIGH/.test(n)) && ns.some((n) => /(L|N)\d*$|_L_|LOW/.test(n));
    const rs485 = ns.some((n) => /(^|[_/-])(RS)?485_?A$|(^|[_/])A$/.test(n)) && ns.some((n) => /(^|[_/-])(RS)?485_?B$|(^|[_/])B$/.test(n));
    // A and B name other pairs too (a filter's two ends): without 485 in the name, a transceiver has to be on it.
    const bus = ns.some((n) => /485/.test(n)) || b.parts.some((p) => /485|422|(^|[^A-Z])(MAX3\d|MAX1348|SP3\d|THVD|SN65|ADM\d|ISL\d|LTC28|XR3|ST3)/i.test(p.value) && p.pads.some((q) => r.pads.some((x) => x.net === q.net)));
    const R = ohms(r.value);
    if ((!can && !(rs485 && bus)) || R === null || (R >= 90 && R <= 150) || /DNP|DNF|NC/i.test(r.value)) continue;
    out.push({ rule: 'basics', severity: 'warn', title: `${r.ref}: ${r.value} across ${ns.join(' and ')}`, detail: `${r.ref} (${r.value}) sits across the ${can ? 'CAN' : 'RS-485'} pair, where the bus terminator goes: 120 Ω, matching the twisted pair, at each end of the bus. At ${r.value} the line is ${R > 150 ? 'left unterminated: edges reflect and long or fast buses give errors' : 'loaded too heavily for the transceivers to drive'}. A value in the wrong unit (120R meant)?`, nets: r.pads.map((q) => q.net), at: r.at });
  }
  return out;
}

/** An LED's forward voltage from its colour, where the value says one. */
export function ledVf(p: Part): number | null {
  const s = `${p.value} ${p.lib}`;
  if (/\b(RED|ORANGE|AMBER|YELLOW)\b|_R\b|LED_RED/i.test(s)) return 2.0;
  if (/\b(BLUE|WHITE|GREEN|UV|PURPLE)\b|LED_(BLUE|WHITE|GREEN)/i.test(s)) return 2.9;
  return null;
}

/** The I/O voltage a chip's pins drive at: its highest supply pin between 1.6 and 5.5 V (VDD, VCC, IOVDD, a 3V3 pin); with no pin names, 3.3 V if it sits on a 3.3 V rail. */
function ioVolts(p: Part): number | null {
  const vs = p.pads.filter((q) => /VDD|VCC|IOVDD|VDDIO|VCCIO|3V3|^V3$|^5V$|^VIO/i.test(q.fn ?? '') && !/VBAT|VBUS|CORE|VDDA|AVDD|VDDCORE|VREF|PLL/i.test(q.fn ?? '')).map((q) => railVolts(q.net) ?? 0).filter((v) => v >= 1.6 && v <= 5.5);
  if (vs.length) return Math.max(...vs);
  if (p.pads.some((q) => q.fn)) return null;
  const any = p.pads.map((q) => railVolts(q.net) ?? 0).filter((v) => v >= 1.6 && v <= 5.5);
  return any.includes(3.3) ? 3.3 : any.length === 1 ? any[0] : null;
}

const PASSIVE = /^(R|C|L|FB|TP|D|LED|DS|JP|SB|NT|H|MH|FID)\d/i;

/** LED drivers whose outputs sink a set current. */
const LED_DRIVER = /AW9523|AW9106|AW20\d\d|AW21\d\d|IS31FL|TLC59\d|TLC594|TLC69|LP50\d\d|LP55\d\d|LP586|PCA995[25]|PCA9956|MBI5\d\d\d|STP(08|16|24)[CD]|CAT4\d\d\d|MAX69\d\d|TLC5916|TLC5917|SM16\d|KTD20|LM3549/i;

function ledCurrents(b: Board): Finding[] {
  const out: Finding[] = [];
  // Lighting LEDs (2835, 3030, 5050, 5730 packages, a camera's flash) are rated for 60 mA and up, not the 20 to 30 mA of an indicator.
  const nodeNames = (p: Part) => p.pads.map((q) => base(q.net)).filter((n) => /FLASH/i.test(n)).join(' ');
  const partsOn = (n: string) => b.parts.filter((p) => p.pads.some((q) => q.net === n) && !/^TP\d/i.test(p.ref));
  const isLed = (p: Part) => /^(D|LED|DS)\d/i.test(p.ref) && two(p) && /LED/i.test(ident(p));
  /** The one part driving a net (a chip's pin, a transistor, a module's pin), when it is alone there besides LEDs and the resistor. */
  const driverOn = (n: string, skip: Part[]) => { const ps = partsOn(n).filter((p) => !skip.includes(p) && !isLed(p)); return ps.length === 1 && !PASSIVE.test(ps[0].ref) ? ps[0] : null; };
  for (const led of b.parts.filter((p) => isLed(p) && !/WS28|SK68|APA10|SK98|NEOPIXEL|RGB|IR|INFRARED|POWER|CREE|OSLON|LUXEON|XP-|3W|1W|FLASH|2835|3030|5050|56[35]0|5730/i.test(`${ident(p)} ${nodeNames(p)}`))) {
    const nets = [...new Set(led.pads.map((q) => q.net).filter(live))];
    if (nets.length !== 2) continue;
    for (const n of nets) {
      const other = nets.find((x) => x !== n)!;
      const rs = b.parts.filter((r) => /^R\d/.test(r.ref) && two(r) && r.pads.some((q) => q.net === n));
      if (rs.length !== 1) continue;
      const r = rs[0], far = r.pads.find((q) => q.net !== n)?.net;
      if (!far) continue; // both its pads on one net
      // A supply whose name gives no voltage (VDD_SW_IN, VCC) is taken as 3.3 V, the lowest an LED on it is likely to see.
      const gnd = (x: string) => GND.test(base(x)), guess = (x: string) => railVolts(x) === null && rail(x) && /^\+?(VDD|VCC|VSYS|VIN|VOUT|PWR)/i.test(base(x));
      const vOf = (x: string) => (guess(x) ? 3.3 : Math.abs(railVolts(x)!));
      const isRail = (x: string) => !gnd(x) && ((railVolts(x) ?? 0) !== 0 || guess(x));
      /** Something on a net that can sink the LED's current: a chip's pin or a transistor (an open-drain buffer, a MOSFET), alone or wired together. */
      const sinkOn = (n: string, skip: Part[]) => driverOn(n, skip) ?? partsOn(n).find((p) => !skip.includes(p) && /^(U|IC|Q|T)\d/i.test(p.ref)) ?? null;
      // Rail → resistor → LED → ground, either order: the resistor alone sets the current. Other parts on the
      // node (an open-drain pin that pulls it off, a sense tap) take none of it while the LED is lit.
      let supply = 0, from = '', how = '';
      if (gnd(other) && isRail(far)) { supply = vOf(far); from = base(far); }
      else if (isRail(other) && gnd(far)) { supply = vOf(other); from = base(other); }
      else if (partsOn(n).length === 2) {
        // Driven from a pin, with the resistor and the LED alone on their node: the high end a rail or a
        // chip's output, the low end ground or a pin or transistor that sinks it.
        const hi = isRail(far) ? far : isRail(other) ? other : null;
        const lo = hi === far ? other : hi === other ? far : null;
        if (hi && lo) {
          const d = gnd(lo) ? null : sinkOn(lo, [r, led]);
          // A constant-current LED driver sets the current itself: the resistor only takes heat off it.
          if ((!gnd(lo) && !d) || (d && LED_DRIVER.test(d.value))) continue;
          supply = vOf(hi); from = base(hi); how = d ? ` (${d.ref} pulls it low)` : '';
        } else {
          // Neither end is a rail: a chip's output drives one end, ground or a sink the other.
          const d = driverOn(far, [r]);
          const sinkOk = gnd(other) || !!sinkOn(other, [led]);
          const v = d && /^(U|IC|M|MOD|CM|CONN)\d/i.test(d.ref) ? ioVolts(d) : null;
          if (!d || !v || !sinkOk) continue;
          supply = v; from = `${d.ref}'s pin`; how = ` (${d.ref} drives it from its ${v} V supply)`;
        }
      } else continue;
      const R = ohms(r.value);
      if (!R || supply <= 0) continue;
      // Forward voltages spread by about 0.3 V between parts and over temperature: judged at the low end,
      // where the current is highest. A resistor dropping that little does not set the current at all.
      const v = ledVf(led), vLow = (v ?? 2.0) - 0.3, i = (supply - vLow) / R;
      // A power LED, or one whose own value gives the current it takes.
      const rated = Number(/(\d{2,4}) ?mA\b/i.exec(led.value)?.[1] ?? 0) / 1000;
      if (i <= rated || /XLAMP|\bXP-?[EGL]|\bXH-?P|LUXEON|OSLON/i.test(`${led.value} ${led.lib}`)) continue;
      // Infrared LEDs take 100 mA and are pulsed at more.
      if (i <= 0.03 || /\b(8[0-9]0|9[0-7]0) ?NM\b|INFRARED|\bIR\b|\bSFH ?4\d{2,3}|\bTS[AFHU][LFSG]\d{4}|\bVSL[YB]\d|\bVSM[BYF]\d|\bIR(333|204|908)|\bIR(26|19)-/i.test(`${led.value} ${led.ref}`)) continue;
      // Its colour is not told, and a blue or white one (3 V) would be fine on this resistor: a question, not a fault.
      const blue = v === null ? Math.max(0, (supply - 3) / R) : 1;
      out.push({ rule: 'basics', severity: i > 0.05 && blue > 0.03 ? 'fail' : 'warn', title: `${led.ref}: up to ${fmtA(i)} through it (${r.ref} ${r.value})`, detail: `${r.ref} (${r.value}) sets ${led.ref}'s current from ${from} (${supply} V${guess(from) ? ', taken as 3.3 V: its name gives no voltage' : ''})${how}: (${supply} V − ${vLow.toFixed(1)} V${v ? '' : ', taken for a red LED'}, the low end of its forward voltage) / ${R} Ω ≈ ${fmtA(i)}. A small indicator LED is rated 20 to 30 mA and is bright at 2 to 5 mA; above its rating it fades and dies early, and the pin or rail driving it carries the excess${how ? ' (a microcontroller pin is rated 10 to 20 mA)' : ''}. For about 5 mA use ${Math.round(((supply - (v ?? 2)) / 0.005) / 10) * 10} Ω.`, nets: [n, other], at: led.at });
      break;
    }
  }
  return out;
}

function i2cPullups(b: Board): Finding[] {
  const out: Finding[] = [];
  const done = new Set<string>();
  for (const net of b.nets.filter((n) => /(^|[^A-Z])(SDA|SCL)(\d|[^A-Z]|$)/i.test(base(n)))) {
    for (const r of b.parts.filter((p) => /^R\d/.test(p.ref) && two(p) && p.pads.some((q) => q.net === net))) {
      const far = r.pads.find((q) => q.net !== net)!.net, v = railVolts(far), R = ohms(r.value);
      // A rail without a voltage in its name (VCC, VDD_IO) still makes it a pull-up: only the too-weak test needs none.
      if (R && R > 60e3 && (!v || v <= 0) && rail(far) && !GND.test(base(far)) && !done.has(r.ref)) {
        done.add(r.ref);
        out.push({ rule: 'basics', severity: 'warn', title: `${base(net)}: pull-up ${r.ref} is ${r.value}, too weak`, detail: `${r.ref} (${r.value}) is the pull-up on ${base(net)}. I2C lets a line take 1 µs to rise even at 100 kHz, and the rise takes about 0.85 × R × C: with ${r.value} and only 20 pF of bus that is ${(0.85 * R * 20e-12 * 1e6).toFixed(1)} µs, so highs come too late and the bus fails or corrupts data. A value typed in the wrong unit (4.7k meant)? Use 2.2k to 4.7k.`, nets: [net], at: r.at });
        continue;
      }
      if (!v || v <= 0 || !R || done.has(r.ref)) continue;
      done.add(r.ref);
      // I2C asks a pin to sink 3 mA at 0.4 V (standard and fast mode): a stronger pull-up and the low level stops being low.
      const i = (v - 0.4) / R;
      if (i > 0.0035) out.push({ rule: 'basics', severity: 'warn', title: `${base(net)}: pull-up ${r.ref} is ${r.value}, too strong`, detail: `${r.ref} pulls ${base(net)} to ${v} V through ${R} Ω: a part pulling the line low has to sink ${(i * 1000).toFixed(1)} mA, and I2C only asks parts to sink 3 mA at 0.4 V (standard and fast mode). Above that the low level may not count as low. Use ${v > 4 ? '1.5k to 4.7k' : '1k to 4.7k'}.`, nets: [net], at: r.at });
      // Standard mode lets the line take 1 µs to rise: t = 0.85 × R × C, so even a small 20 pF bus needs R under about 60 kΩ.
      else if (R > 60e3) out.push({ rule: 'basics', severity: 'warn', title: `${base(net)}: pull-up ${r.ref} is ${r.value}, too weak`, detail: `${r.ref} (${r.value}) is the pull-up on ${base(net)}. I2C lets a line take 1 µs to rise even at 100 kHz, and the rise takes about 0.85 × R × C: with ${r.value} and only 20 pF of bus that is ${(0.85 * R * 20e-12 * 1e6).toFixed(1)} µs, so highs come too late and the bus fails or corrupts data. A value typed in the wrong unit (4.7k meant)? Use 2.2k to 4.7k.`, nets: [net], at: r.at });
      else if (R > 10e3) out.push({ rule: 'basics', severity: 'info', title: `${base(net)}: pull-up ${r.ref} is ${r.value}, weak`, detail: `${r.ref} (${r.value}) on ${base(net)} gives slow rising edges: with a typical 50 to 100 pF of bus, the rise time runs past fast mode's 300 ns limit at 400 kHz. Fine at 100 kHz on a short bus; 2.2k to 4.7k for 400 kHz.`, nets: [net], at: r.at });
    }
  }
  return out;
}

/** RP2040 and RP2350: Raspberry Pi's datasheet puts 27 Ω in series with USB_DP and USB_DM, at the chip. */
function rp2040Usb(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => /RP2040|RP2350|RP235[04]/i.test(p.value))) {
    for (const q of u.pads.filter((x) => live(x.net) && pinNames(x).some((t) => /^USB_?D[PM]$/.test(t)))) {
      const direct = b.parts.some((p) => p !== u && CONNECTOR(p) && /USB/i.test(ident(p)) && p.pads.some((x) => x.net === q.net));
      if (!direct) continue;
      out.push({ rule: 'mcu', severity: 'warn', title: `${u.ref} (${u.value}): no 27 Ω on ${pinNames(q).find((t) => /USB/.test(t))}`, detail: `${base(q.net)} runs straight from ${u.ref} to the USB connector. Raspberry Pi's datasheet and reference designs put 27 Ω in series with USB_DP and USB_DM, right at the chip, to bring its driver to USB's 45 Ω source impedance: without them, edges overshoot and some hosts and cables give errors.`, nets: [q.net], at: q.at });
    }
  }
  return out;
}

/**
 * A resistor in series with a USB data line (both ends on D+ or D- nets): 22 to 33 Ω matches the driver to
 * the cable. Kilohms there (27k typed for 27R) cut the line, and the device never enumerates.
 */
function usbSeries(b: Board): Finding[] {
  const out: Finding[] = [];
  const DNET = /(^|[_\/-])(D[+-]|DP|DM|DN|D_[PNM])\d?$|USB\d*_?[PN]\d?$|USB.*(D[+-]|DP|DM|DN)\d?$/i;
  const sign = (n: string) => (/(D\+|DP|D_P|_P)\d?$/i.test(n) ? '+' : /(D-|DM|DN|D_[NM]|_N)\d?$/i.test(n) ? '-' : '?');
  for (const r of b.parts.filter((p) => /^R\d/.test(p.ref) && two(p))) {
    const ns = r.pads.filter((q) => live(q.net)).map((q) => base(q.net));
    if (ns[0] === ns[1] || !ns.every((n) => DNET.test(n) && !/PU|PULL|EN$|CTRL|DISC|ID|VBUS|CC\d?$|SENSE|DET/i.test(n))) continue;
    if (sign(ns[0]) !== sign(ns[1]) || sign(ns[0]) === '?') continue;
    // BTN_DN, KEY_DN: a down button, not a data line. A name that does not say USB needs its other half on the board.
    const mate = (n: string) => /USB|D[+-]/i.test(n) || /^D(P|M|N|_[PNM])\d?$/i.test(n) || b.nets.some((m) => base(m).toUpperCase() !== n.toUpperCase() && [[/P(\d?)$/i, ['M', 'N']], [/[MN](\d?)$/i, ['P']]].some(([re, to]) => (re as RegExp).test(n) && (to as string[]).some((t) => base(m).toUpperCase() === n.toUpperCase().replace(re as RegExp, `${t}$1`))));
    if (!ns.some(mate)) continue;
    const R = ohms(r.value);
    if (R === null || R <= 100) continue;
    out.push({ rule: 'basics', severity: R > 1e3 ? 'fail' : 'warn', title: `${r.ref}: ${r.value} in series with USB ${sign(ns[0]) === '+' ? 'D+' : 'D-'}`, detail: `${r.ref} (${r.value}) sits in series on the USB data line, between ${ns[0]} and ${ns[1]}. Series resistors there are 22 to 33 Ω, to match the driver to the cable's 90 Ω; ${r.value} ${R > 1e3 ? 'cuts the line: the host sees no device, or it fails to enumerate' : 'slows the edges and drops the signal, so the link gives errors'}. A value in the wrong unit (27R meant)? Use 22 to 33 Ω, or the value the chip's datasheet gives.`, nets: r.pads.filter((q) => live(q.net)).map((q) => q.net), at: r.at });
  }
  return out;
}

/** A USB port's data lines with no ESD protection on them: a note (many dev boards ship without). */
function usbEsd(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const j of b.parts.filter((p) => CONNECTOR(p) && /USB/i.test(ident(p)) && !/PLUG|HEADER|PinHeader/i.test(ident(p)))) {
    const data = [...new Set(j.pads.filter((q) => live(q.net) && pinNames(q).some((t) => /^D[AB12]?[+\-PMN]$|^DP\d?$|^DM\d?$/.test(t.replace(/[_{}]/g, '')))).map((q) => q.net))];
    // A USB-C socket put to another use (RS-485 or a serial port on its data pins) is no USB port.
    if (data.length < 2 || data.every((n) => /RS_?-?(485|232|422)|(^|_)(CAN|UART|TXD?|RXD?)(_|\d|$)/.test(base(n)))) continue;
    const reach = new Set(data.flatMap((n) => [...viaSeries(b, n, 100)]));
    if (b.parts.some((p) => p !== j && (ESD.test(ident(p)) || /^(D|TVS)\d/.test(p.ref)) && p.pads.some((q) => reach.has(q.net)))) continue;
    // A board that clamps its other connector lines was designed for ESD: a USB port left bare there is an omission.
    const other = b.parts.find((p) => !/^(F|FU|PTC|PF|RV|VAR)\d/i.test(p.ref) && ESD.test(ident(p)) && p.pads.some((q) => live(q.net) && !rail(q.net) && !GND.test(base(q.net)) && !/VBUS|VIN|VCC|VDD|PWR|BAT|SUPPLY|\dV/i.test(base(q.net))));
    // ...when the lines reach a chip: a port wired for power only (D+ and D− to unfitted parts) has nothing to protect.
    const chip = b.parts.some((p) => p !== j && !/^(DNP|DNF|NF|NC|N\/?A|OPEN|-)$/i.test(p.value.trim()) && p.pads.some((q) => reach.has(q.net)));
    out.push({ rule: 'esd', severity: other && chip ? 'warn' : 'info', title: `${j.ref}: no ESD protection on the USB data lines`, detail: `Nothing clamps ${data.map(base).join(' and ')} between ${j.ref} and the chip. A plugged cable or a finger can put kilovolts on them; most USB chips survive the 2 kV of a handling test but not the 8 kV of IEC 61000-4-2, which a product is tested to. A low-capacitance array (USBLC6-2, TPD2E2U06, PRTR5V0U2X) at the connector covers both lines. ${other && chip ? `This board protects other lines (${other.ref}, ${other.value}), so this port looks missed.` : 'Many dev boards ship without one.'}`, nets: data, at: j.at });
  }
  return out;
}

/** Several bare USB ports on one board: one finding naming them all. */
function groupPorts(fs: Finding[]): Finding[] {
  const out: Finding[] = [];
  for (const sev of ['warn', 'info'] as const) {
    const g = fs.filter((f) => f.severity === sev);
    if (g.length < 2) { out.push(...g); continue; }
    const refs = g.map((f) => f.title.split(':')[0]);
    out.push({ ...g[0], title: `${refs.join(', ')}: no ESD protection on the USB data lines`, detail: `${g.length} USB ports, ${refs.join(', ')}, have nothing clamping their data lines. ${g[0].detail.replace(/^Nothing clamps [^.]*\. /, '')}`, nets: g.flatMap((f) => f.nets) });
  }
  return out;
}

/**
 * A USB-C port whose SuperSpeed lanes are clamped on some lines and bare on others (an ESD array on TX1/RX1
 * and nothing on TX2/RX2): the designer protects the port, and the missing array looks forgotten.
 */
function usbSsEsd(b: Board): Finding[] {
  const out: Finding[] = [];
  const norm = (t: string) => t.replace(/[_{}]/g, '');
  const SS = /^(SS)?(TX|RX)[12][+\-PN]$|^(SS)?(TX|RX)[+\-PN][12]$|^SS(TX|RX)[PN][12]$/;
  const DATA = /^D[AB12]?[+\-PMN]$/;
  for (const j of b.parts.filter((p) => CONNECTOR(p) && /USB/i.test(ident(p)))) {
    const lines = (re: RegExp) => [...new Set(j.pads.filter((q) => live(q.net) && pinNames(q).some((t) => re.test(norm(t)))).map((q) => q.net))];
    const ss = lines(SS);
    if (ss.length < 4) continue;
    const clamped = (n: string) => { const reach = viaSeries(b, n, 100); return b.parts.some((p) => p !== j && (ESD.test(ident(p)) || /^(D|TVS)\d/.test(p.ref)) && p.pads.some((q) => reach.has(q.net))); };
    const bare = ss.filter((n) => !clamped(n)), held = [...ss, ...lines(DATA)].filter(clamped);
    if (!bare.length || !held.length) continue;
    out.push({ rule: 'esd', severity: 'warn', title: `${j.ref}: no ESD protection on ${bare.length} SuperSpeed line${bare.length > 1 ? 's' : ''}`, detail: `${j.ref}'s ${bare.map(base).join(', ')} reach the chip with nothing clamping them, while ${held.map(base).join(', ')} on the same port are protected. Both lanes of a USB-C port face the cable (the plug goes in either way up), so each needs its clamp: a low-capacitance array (TPD4E05U06, ESD224) at the connector, as on the others.`, nets: bare, at: j.at });
  }
  return out;
}

export function values(b: Board): Finding[] {
  return each(b, [ldos, bypassed, wrongUnits, enables, ledCurrents, i2cPullups, rp2040Usb, usbSeries, (x) => groupPorts(usbEsd(x)), usbSsEsd]);
}

