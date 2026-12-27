// Two-lead diodes and P-channel switches put in the wrong way round where no supply name gives them away: a surge
// protector across a solar input, a buck converter's catch diode, the diode that lets a supercapacitor back up the
// supply, a clamp on a relay driver's output, and a high-side switch with its source on the load.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { type Finding } from './rules';
import { farads, ident, isCap, ohms, pinNames, viaSeries } from './design';
import { gnd, jedec3, supply } from './pinouts';
import { railVolts } from './ratings';
import { PMOS } from './switches';

const live = (n?: string | null): n is string => !!n && !/^unconnected-/i.test(n);
const who = (p: Part) => `${p.ref}${p.value ? ` (${p.value})` : ''}`;
const chip = (p: Part) => /^(U|IC|VR|PS|M|MOD|A)\d/i.test(p.ref);
const plug = (p: Part) => /^(J|P|CN|CON|USB|X|BT|BAT|TB)\d/i.test(p.ref);
const negative = (n: string) => (railVolts(n) ?? 0) < 0 || /NEG|VEE|MINUS|PUMP|^-|-\d+V|VGL|VSS|_N$|-$/i.test(base(n));

// KiCad's own diode footprints, and copies that keep its name: pad 1 is the cathode, the end with the band.
const BANDED = /(^|:)D_(SM[ABC]|SOD-|DO-|MELF|MiniMELF|MicroMELF|Quadro|PowerDI|QFN|\d{4}_)/i;
const TVS = /^(SM[ABC]J|SMF|SMLJ|P6SMB|P4SMA|1\.5SMC|P6KE|1\.5KE|SM[68]T|1SM[AB])[A-Z]?\d/i;
const ZENER = /^(BZT52|BZX[58]|BZG0|MMSZ|1SMA59|1SMB59|1N47[2-6]\d|1N52[2-8]\d|1N53\d\d)/i;
const RECTIFIER = /^(SS[1-5]\d{1,2}|SK[1-5]\d|SB\d{3}|B[1-5][2-9]0|MBR[SA]?\d|MBRA|1N58[12]\d|1N400\d|1N540\d|S[1-5][ABDGJKM]\b|US1|ES[1-3]|RS1|PMEG|STPS|SL[0-9]\d|B58[12]\d|VS-)/i;
// A two-way part has no wrong way round.
const twoWay = (d: Part) => [d.value, ...Object.values(d.props ?? {})].some((v) => /\dCA\b|\dCA[-_]|\dC$|BIDIR|_BI\b|-BI\b|TWO-?WAY/i.test(v ?? '')) || /D_TVS(?!_UNI)/i.test(d.value);

interface Ends { d: Part; k: Pad; a: Pad; twin: boolean }
function ends(d: Part): Ends | null {
  if (!/^(D|ZD|DZ|TVS|CR|Z)\d/i.test(d.ref) || d.dnp || /LED/i.test(ident(d))) return null;
  const pads = d.pads.filter((q) => q.num);
  if (new Set(pads.map((q) => q.num)).size !== 2) return null;
  const by = (re: RegExp) => pads.find((q) => re.test(pinNames(q)[0] ?? ''));
  const named = by(/^(K|C|CATHODE)$/) && by(/^(A|ANODE)$/);
  // The two-way symbol, with pins A1 and A2, says nothing about a one-way part: its footprint still has the band on pad 1.
  const twin = TVS.test(d.value.trim()) && !!by(/^A1$/) && !!by(/^A2$/);
  if (!named && ((!twin && pads.some((q) => /[A-Z]/i.test(q.fn ?? ''))) || !BANDED.test(d.lib))) return null;
  const k = named ? by(/^(K|C|CATHODE)$/)! : pads.find((q) => q.num === '1'), a = named ? by(/^(A|ANODE)$/)! : pads.find((q) => q.num === '2');
  return k && a && live(k.net) && live(a.net) && k.net !== a.net ? { d, k, a, twin } : null;
}

export function backwards(b: Board): Finding[] {
  const out: Finding[] = [];
  const on = (n: string, not?: Part) => b.parts.filter((p) => p !== not && p.pads.some((q) => q.net === n));
  const toGround = (p: Part) => p.pads.some((q) => gnd(q.net));
  const all = b.parts.map(ends).filter((e): e is Ends => !!e);

  // The drains of low-side N-channel switches (source on ground), and what drives them.
  const lowSide = (n: string) => b.parts.find((q) => /^(Q|T|M)\d/i.test(q.ref) && q.pads.some((x) => x.net === n) && !PMOS.test(ident(q)) && (
    (q.pads.some((x) => x.net === n && /^[DC]$/.test(pinNames(x)[0] ?? '')) && q.pads.some((x) => gnd(x.net) && /^[SE]$/.test(pinNames(x)[0] ?? '')))
    || (/SOT-?23(?!-?\d)/i.test(q.lib) && jedec3(q) && !q.pads.some((x) => /[A-Z]/i.test(x.fn ?? '')) && q.pads.some((x) => x.num === '3' && x.net === n) && q.pads.some((x) => x.num === '2' && gnd(x.net)))));

  for (const { d, k, a, twin } of all) {
    if (!gnd(k.net) || gnd(a.net) || negative(a.net)) continue;
    const beside = on(a.net, d);
    const v = d.value.trim();
    const clamp = (TVS.test(v) || ZENER.test(v)) && !twoWay(d);
    // A buck converter's switch node: an inductor from it to an output, and the converter (or its transistor) driving it.
    const coil = beside.find((p) => /^L\d/i.test(p.ref) && p.pads.some((q) => live(q.net) && q.net !== a.net && !gnd(q.net) && !negative(q.net)));
    const driver = beside.find((p) => (chip(p) || /^Q\d/i.test(p.ref)) && p.pads.length >= 3);
    if (coil && driver && RECTIFIER.test(v)) {
      out.push({ rule: 'wiring', severity: 'fail', title: `${who(d)}: catch diode reversed on ${base(a.net)}`, detail: `${d.ref} runs between ground and ${base(a.net)}, the node where ${driver.ref} switches ${coil.ref}. Its anode is on ${base(a.net)} and its cathode, the end with the band, on ground. Each time ${driver.ref} pulls that node up, the diode shorts the input supply to ground through ${driver.ref}. The cathode goes on ${base(a.net)} and the anode on ground, so that the diode carries the coil's current while the switch is off.`, nets: [a.net, k.net], at: d.at });
      continue;
    }
    const bulk = beside.some((p) => isCap(p) && toGround(p) && (farads(p.value) ?? 0) >= 0.9e-6);
    // Named for where the power comes from (PV_IN, VMOTOR), or a plug with a capacitor behind it. A charge pump's output may be negative.
    const plus = supply(a.net) || (bulk && (/(^|_)(PV|SOLAR|VMOT(OR)?|MOTOR|VSERVO|DC_?IN|VRAW|RAW)(_|$)/i.test(base(a.net)) || beside.some(plug)));
    if (plus && (clamp || RECTIFIER.test(v))) {
      const kind = TVS.test(v) ? 'a one-way surge protector' : clamp ? 'a Zener diode' : 'a diode';
      out.push({ rule: 'wiring', severity: 'fail', title: `${d.ref} (${d.value}): reversed, cathode on ${base(k.net)}`, detail: `${d.ref} is ${kind} with its cathode, the end with the band, on ${base(k.net)} and its anode on ${base(a.net)}. This way round it conducts at about 0.7 V: it shorts ${base(a.net)} to ground, and either the diode burns or the supply never comes up. The cathode goes on ${base(a.net)}, the anode on ground.${twin ? ` The symbol is the two-way one, whose pins A1 and A2 have no polarity, so nothing on the schematic shows this: turn it round, or order the two-way part (its number ends in CA).` : ''}`, nets: [a.net, k.net], at: d.at });
      continue;
    }
    const sw = clamp ? lowSide(a.net) : undefined;
    if (sw) out.push({ rule: 'wiring', severity: 'fail', title: `${who(d)}: reversed on ${base(a.net)}`, detail: `${d.ref} protects ${sw.ref}, which switches ${base(a.net)} to ground. Its cathode, the end with the band, is on ground and its anode on ${base(a.net)}, so it conducts at about 0.7 V and holds ${base(a.net)} low by itself: the load stays on whatever ${sw.ref} does. The cathode goes on ${base(a.net)}, the anode on ground.`, nets: [a.net, k.net], at: d.at });
  }

  // A backup capacitor charged through a small resistor, with a diode beside the resistor to let it feed the supply.
  for (const { d, k, a } of all) {
    if (!supply(a.net) || !RECTIFIER.test(d.value.trim())) continue;
    const r = on(k.net, d).find((p) => /^R\d/i.test(p.ref) && p.pads.some((q) => q.net === a.net) && (ohms(p.value) ?? 1e9) >= 1 && (ohms(p.value) ?? 1e9) <= 1000);
    if (!r || !(/S(UPER)?_?CAP|VCAP|ULTRACAP/i.test(base(k.net)) || on(k.net, d).some((p) => isCap(p) && (/^\d+(\.\d+)?F\b/.test(p.value) || (farads(p.value) ?? 0) >= 0.01)))) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${who(d)}: backup diode reversed on ${base(k.net)}`, detail: `${r.ref} (${r.value}) charges the backup capacitor on ${base(k.net)} from ${base(a.net)}, and ${d.ref} sits beside it to let the capacitor feed ${base(a.net)} when the power goes. Its anode is on ${base(a.net)}, so it does the opposite: at power-up it goes round ${r.ref} and charges the empty capacitor with nothing to limit the current, and when the power goes the capacitor can only feed the board through ${r.ref}. Turn ${d.ref} round, with its cathode on ${base(a.net)}.`, nets: [a.net, k.net], at: d.at });
  }

  // A P-channel high-side switch turned on by a transistor through its gate resistor, with the supply on its drain.
  for (const q of b.parts.filter((p) => /^(Q|T|M)\d/i.test(p.ref) && !p.dnp)) {
    const vish = /^S[IQ]23(0[1357]|19|2[357]|33|5[13]|65|7[17]|9[139])/i.test(q.value);
    if (!vish && !PMOS.test(q.value)) continue;
    const by = (n: string) => q.pads.find((x) => pinNames(x)[0] === n), at = (n: string) => q.pads.find((x) => x.num === n);
    const bare = !q.pads.some((x) => /[A-Z]/i.test(x.fn ?? '')) && /SOT-?23(?!-?\d)/i.test(q.lib) && jedec3(q);
    const g = bare ? at('1') : by('G'), s = bare ? at('2') : by('S'), dr = bare ? at('3') : by('D');
    if (!g || !s || !dr || ![g, s, dr].every((x) => live(x.net)) || !supply(dr.net) || supply(s.net) || gnd(s.net)) continue;
    const pulled = [...viaSeries(b, g.net, 100e3)].filter((n) => !supply(n) && !gnd(n) && n !== s.net).map(lowSide).find((t) => t && t !== q);
    if (!pulled) continue;
    // The gate's pull-up says which side the supply is on: a right one goes to the source.
    const pull = (n: string) => on(g.net, q).some((p) => /^R\d/i.test(p.ref) && p.pads.some((x) => x.net === n));
    const feeds = (n: string) => on(n, q).some((p) => plug(p) || /^(F|L|FB)\d/i.test(p.ref) || p.pads.some((x) => x.net === n && x.type === 'power_out'));
    const other = on(s.net, q).some((p) => /^(Q|T|M)\d/i.test(p.ref));
    if (other || pull(s.net) || (!pull(dr.net) && feeds(s.net)) || on(dr.net, q).length < 3) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${who(q)}: source and drain swapped`, detail: `${q.ref} is a P-channel MOSFET that ${pulled.ref} turns on, to switch ${base(dr.net)} through to ${base(s.net)}. Its drain is on the supply and its source on the load. The diode inside it points from drain to source, so ${base(s.net)} is powered all the time and ${q.ref} can never switch it off. The source (pad ${s.num}) goes on ${base(dr.net)} and the drain (pad ${dr.num}) on the load.`, nets: [dr.net, s.net], at: q.at });
  }

  // A BZX84 Zener in SOT-23 has its anode on pin 1 and its cathode on pin 3, with pin 2 left out. Drawn with a
  // two-pin symbol its cathode is open and it clamps nothing.
  for (const d of b.parts.filter((p) => !p.dnp && /^(BZX84|MMBZ52\d\d)/i.test(p.value.trim()) && /SOT-?23(?!-?\d)/i.test(p.lib) && jedec3(p))) {
    const [one, two, three] = ['1', '2', '3'].map((n) => d.pads.find((x) => x.num === n)!);
    if (live(three!.net) || !live(one!.net) || !live(two!.net)) continue;
    out.push({ rule: 'wiring', severity: 'fail', title: `${who(d)}: its cathode is not connected`, detail: `A ${d.value.split(/\s/)[0]} in SOT-23 has its anode on pin 1 and its cathode on pin 3, and pin 2 is not connected inside. ${d.ref} is wired by pins 1 (${base(one!.net)}) and 2 (${base(two!.net)}), and nothing is on pin 3, so it protects nothing. Move the cathode's net to pin 3 and the anode's to pin 1.`, nets: [one!.net, two!.net], at: d.at });
  }
  return out;
}
