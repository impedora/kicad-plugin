// Parts wired so they can never work, each found on boards whose makers ordered them: a battery plug with its + on
// ground, a push button whose own legs join its two nets, an I2C clock joined to the SPI clock or loaded by an LED,
// an optocoupler with its enable pin on ground.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { GND, isPower, type Finding } from './rules';
import { CONNECTOR, anyGnd, ident, ohms, pinNames, rail } from './design';
import { railVolts } from './ratings';
import { ledVf } from './values';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const inOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Battery and power plugs wired backwards, by the + and − on their own footprint or KiCad's own AMASS XT pads. */
function plugs(b: Board): Finding[] {
  const out: Finding[] = [];
  // A return named for its polarity (BATT_RAW_N, VBAT-) against a supply named for the other.
  const neg = (n: string) => anyGnd(n) || /(^|[A-Z0-9_])(-|_N|_NEG|_MINUS)$/i.test(base(n)) || /^(B|BAT|BATT|VBAT|VIN|V)-$/i.test(base(n));
  const pos = (n: string) => ((railVolts(n) ?? 0) > 0 || rail(n) || isPower(base(n)) || /BAT|VIN|VBUS|VM\b|_OUT$|(\+|_P|_POS|_PLUS)$/i.test(base(n)));
  // All the supply's current goes through one diode, forward for a plug the right way round: the other way it blocks.
  const blocked = (supply: string, gnd: string): string | null => {
    const at = b.parts.filter((p) => !CONNECTOR(p) && !/^(X|JB|BT|BAT|TP|H|MH)\d/i.test(p.ref) && p.pads.some((q) => q.net === supply));
    const d = at.length === 1 && /^D\d/i.test(at[0]!.ref) ? at[0]! : null;
    if (!d || new Set(d.pads.map((q) => q.net)).size !== 2 || d.pads.some((q) => q.net === gnd)) return null;
    const anode = d.pads.find((q) => pinNames(q).some((t) => /^(A|ANODE)$/.test(t))) ?? d.pads.find((q) => q.num === '2');
    return anode?.net === supply ? `a battery or supply plugged in reaches the board backwards. ${d.ref} (${d.value}) blocks it, so nothing burns out, but the board never powers up` : null;
  };
  const alike = new Map<string, { f: Finding; refs: string[] }>();
  for (const p of b.parts.filter((x) => CONNECTOR(x) || /^(BT|BAT|X|JB)\d/i.test(x.ref) || /BATT|AMASS|XT[369]0/i.test(ident(x)))) {
    const pads = p.pads.filter((q) => q.num && live(q.net) && !/^(MP|SH|S\d)$/i.test(q.num));
    if (new Set(pads.map((q) => q.num)).size !== 2) continue;
    const near = (at: { x: number; y: number }) => pads.reduce((m, q) => (gap(q.at, at) < gap(m.at, at) ? q : m));
    const drawn = p.marks ? { plus: near(p.marks.plus), minus: near(p.marks.minus) } : null;
    // KiCad's own XT30, XT60 and XT90: pad 1 is the chamfered end, the −. A copy whose marks say otherwise is left alone.
    const kicad = /^Connector_AMASS:AMASS_XT(30|60|90)/i.test(p.lib) ? { plus: pads.find((q) => q.num === '2'), minus: pads.find((q) => q.num === '1') } : null;
    if (kicad && drawn && drawn.plus !== kicad.plus) continue;
    const plus = (kicad ?? drawn)?.plus, minus = (kicad ?? drawn)?.minus;
    if (!plus || !minus || plus === minus || !neg(plus.net) || neg(minus.net) || /^-/.test(base(minus.net)) || (railVolts(minus.net) ?? 0) < 0) continue;
    // Ground on the + is enough; a net only named for the minus (BATT_N) needs a supply's name on the other pad.
    if (!anyGnd(plus.net) && !pos(minus.net)) continue;
    // Four motor outputs on the same plug are one mistake.
    const same = alike.get(p.lib);
    if (same) { same.refs.push(p.ref); same.f.nets.push(...[plus.net, minus.net].filter((n) => !same.f.nets.includes(n))); continue; }
    const f: Finding = {
      rule: 'wiring', severity: 'fail', title: `${p.ref} (${p.value}): + and − swapped`,
      detail: `${p.ref}'s ${drawn ? 'footprint marks + beside' : '+ contact is'} pad ${plus.num}, which is on ${base(plus.net)}, and its − ${drawn ? 'beside' : 'contact is'} pad ${minus.num}, on ${base(minus.net)}. ${/XT[369]0/i.test(ident(p)) ? 'The plug has the same marks moulded in it, and it only goes in one way round' : 'Whoever wires it follows those marks'}: ${blocked(minus.net, plus.net) ?? 'a battery or supply plugged in puts its voltage on the board backwards, which burns out most of what is on it'}. Swap the two nets in the schematic.`,
      nets: [plus.net, minus.net], at: p.at,
    };
    alike.set(p.lib, { f, refs: [p.ref] });
    out.push(f);
  }
  for (const { f, refs } of alike.values()) if (refs.length > 1) {
    const first = refs[0]!, more = refs.slice(1).sort(inOrder);
    refs.sort(inOrder);
    f.title = `${refs.length > 4 ? `${refs.slice(0, 3).join(', ')} and ${refs.length - 3} more` : `${refs.slice(0, -1).join(', ')} and ${refs[refs.length - 1]}`}${f.title.slice(first!.length)}`;
    f.detail = `${f.detail} ${more.join(', ')} ${more.length > 1 ? 'are' : 'is'} wired the same.`;
  }
  return out;
}

/**
 * Tactile switches whose legs join the two nets for good. The four legs are two pieces of metal, each running
 * across the switch's longer side (6.5 mm on a 6 × 6 mm one, whose rows are 4.5 mm apart), and pressing joins one
 * piece to the other. A signal on one end of a piece and ground on its other end are joined without a press.
 */
function buttons(b: Board): Finding[] {
  const bad: { p: Part; a: Pad; z: Pad }[] = [];
  for (const p of b.parts) {
    const id = ident(p);
    if (!/SW|TACT|BUTTON|BTN|KEY|PUSH|PTS\d|B3F|EVQ/i.test(`${id} ${p.ref}`) || /FUSE|JACK|SLIDE|DIP|DPDT|SPDT|DP3T|TOGGLE|ROTARY|ENCODER|HOT.?SWAP|SOCKET|CHERRY|KAILH|_MX_|ALPS_MX|RIGHT|ANGLE|SIDE|HORIZ|RELAY/i.test(id) || /^(F|J|K|RL)\d/i.test(p.ref)) continue;
    const named = p.pads.filter((q) => /^\w+$/.test(q.num) && !/^(MP|SH|EP|S\d|G\d?|H\d)$/i.test(q.num));
    const four = named.length > 4 ? named.filter((q) => /^[1-4]$/.test(q.num)) : named;
    if (four.length !== 4 || named.some((q) => !four.includes(q) && live(q.net) && !GND.test(base(q.net)))) continue;
    // The four on the corners of a rectangle: from the first, the near one, the far one along the side, the diagonal.
    const [a, ...rest] = four, [s, l, d] = rest.sort((x, y) => gap(a!.at, x.at) - gap(a!.at, y.at));
    const short = gap(a!.at, s!.at), long = gap(a!.at, l!.at);
    if (Math.abs(gap(l!.at, d!.at) - short) > 0.15 || Math.abs(gap(s!.at, d!.at) - long) > 0.15 || Math.abs(Math.hypot(short, long) - gap(a!.at, d!.at)) > 0.15) continue;
    // 5.1 × 5.1, 6 × 6 and 12 × 12 mm switches. Smaller and side-pressed ones join their legs in other ways, but for Panasonic's EVQPU.
    if (long < 1.25 * short || !((short > 3.4 && short < 5.6 && long > 5.8 && long < 13.2) || (/EVQ-?PU/i.test(id) && long > 5))) continue;
    for (const [x, y, o] of [[a!, l!, [s!, d!]], [s!, d!, [a!, l!]]] as [Pad, Pad, Pad[]][]) {
      // Two nets on one piece and a third on the other is a leg used as a jumper, on purpose.
      if (!live(x.net) || !live(y.net) || x.net === y.net || o.some((q) => live(q.net) && q.net !== x.net && q.net !== y.net)) continue;
      bad.push({ p, a: x, z: y });
      break;
    }
  }
  // One footprint, one mistake: told once for all the buttons on it.
  const out: Finding[] = [];
  for (const lib of new Set(bad.map((x) => x.p.lib))) {
    const same = bad.filter((x) => x.p.lib === lib).sort((x, y) => inOrder(x.p.ref, y.p.ref)), { p, a, z } = same[0]!;
    const sig = (x: { a: Pad; z: Pad }) => (GND.test(base(x.a.net)) || rail(x.a.net) ? x.z.net : x.a.net);
    const refs = same.map((x) => x.p.ref), names = [...new Set(same.map((x) => base(sig(x))))], one = same.length === 1;
    const reset = names.find((n) => /RST|RESET|^(CHIP_)?(EN|PU)$|^RUN$|PROGRAM_B|MCLR/i.test(n)), boot = names.find((n) => /BOOT|^(GP)?IO0$/i.test(n));
    out.push({
      rule: 'wiring', severity: 'fail', title: `${refs.slice(0, 3).join(', ')}${refs.length > 3 ? ` and ${refs.length - 3} more` : ''}: always pressed, two joined legs on two nets`,
      detail: `A four-leg push button is two pieces of metal, and each runs across its longer side: here ${p.ref}'s pads ${a.num}${a.num === z.num ? '' : ` and ${z.num}`}, ${gap(a.at, z.at).toFixed(1)} mm apart, are one piece. They are on ${base(a.net)} and ${base(z.net)}, so the button joins the two all the time, pressed or not${one ? '' : `, and ${refs.length === 2 ? `${refs[1]} is` : `${refs.slice(1).join(', ')} are`} wired the same`}. ${reset ? `${reset} is held as if the button were down, so what it resets never starts. ` : boot ? `${boot} is held as if the button were down, so the chip starts in its boot loader every time. ` : ''}Put one net on each piece: ${base(a.net)} on both legs of one side, ${base(z.net)} on both legs of the other (the two rows ${gap(s0(p, a), a.at).toFixed(1)} mm apart).`,
      nets: [...new Set(same.map(sig))], at: p.at,
    });
  }
  return out;
}
/** The pad beside `a` on the switch's other piece: the nearest of the rest. */
const s0 = (p: Part, a: Pad) => p.pads.filter((q) => q !== a && q.num).reduce((m, q) => (gap(q.at, a.at) < gap(m.at, a.at) ? q : m)).at;

/**
 * An I2C line that cannot carry I2C: an LED on it, which holds it near 2 V however strong the pull-up (chips read
 * high from 0.7 × their supply), or the microcontroller's SPI clock pin wired to the I2C clock (both named SCK).
 */
function clocks(b: Board): Finding[] {
  const out: Finding[] = [];
  const PIN = /^(GPIO|IO|GP|P[A-K]|P\d[._]|RA|RB|RC|RD|RE|D)\d{1,2}$/;
  const on = new Map<string, { p: Part; q: Pad }[]>();
  for (const p of b.parts) for (const q of p.pads) if (live(q.net) && !GND.test(base(q.net))) (on.get(q.net) ?? on.set(q.net, []).get(q.net)!).push({ p, q });
  const far = (p: Part, n: string) => p.pads.find((q) => live(q.net) && q.net !== n)?.net;
  for (const [net, list] of on) {
    // A chip's pin that is only an I2C one: SCL or SDA with no other job beside it.
    const slaves = list.filter((x) => /^(U|IC)\d/i.test(x.p.ref) && !CONNECTOR(x.p) && pinNames(x.q).length === 1 && /^(SCL|SDA)$/.test(pinNames(x.q)[0]!));
    if (!slaves.length) continue;
    const what = pinNames(slaves[0]!.q)[0]!, refs = [...new Set(slaves.map((x) => x.p.ref))].sort(inOrder);
    const pull = list.find((x) => /^R\d/.test(x.p.ref) && x.p.pads.length === 2 && (() => { const o = far(x.p, net); return !!o && ((railVolts(o) ?? 0) > 0 || rail(o)); })());
    const Rp = pull ? ohms(pull.p.value) : null, vdd = pull ? railVolts(far(pull.p, net)!) : null;
    // LED to ground: on the line itself with its resistor below it, or behind its resistor.
    let led: { d: Part; r: number } | null = null;
    for (const { p } of list) {
      const isLed = (x: Part) => /^(D|LED|DS)\d/i.test(x.ref) && /LED/i.test(ident(x)) && x.pads.length === 2;
      const o = p.pads.length === 2 ? far(p, net) : undefined;
      if (!o || !(isLed(p) || /^R\d/.test(p.ref))) continue;
      const next = (on.get(o) ?? []).filter((x) => x.p !== p).map((x) => x.p);
      const [d, r] = isLed(p) ? [p, next.find((x) => /^R\d/.test(x.ref) && x.pads.length === 2 && x.pads.some((q) => anyGnd(q.net)))] : [next.find((x) => isLed(x) && x.pads.some((q) => anyGnd(q.net))), p];
      if (d && r && next.length === 1 && ohms(r.value) != null) led = { d, r: ohms(r.value)! };
    }
    const supply = vdd ?? 5, vf = led ? ledVf(led.d) ?? 2 : 0;
    const high = led && Rp ? vf + ((supply - vf) * led.r) / (led.r + Rp) : null;
    const dim = led && high !== null && high < 0.65 * supply;
    const glow = dim ? `${led!.d.ref} on it lights through the pull-up ${pull!.p.ref} (${pull!.p.value}), and holds the line near ${high!.toFixed(1)} V when nothing pulls it low. ${refs.join(' and ')} read${refs.length > 1 ? '' : 's'} a high from about 0.7 × the supply${vdd ? '' : ' (5 V assumed)'}, ${(0.7 * supply).toFixed(1)} V, so the bus never works` : '';
    // Two pins of one microcontroller on the line.
    const m = b.parts.find((p) => new Set(p.pads.map((q) => q.num)).size >= 20 && new Set(list.filter((x) => x.p === p).flatMap((x) => pinNames(x.q).filter((t) => PIN.test(t)).slice(0, 1))).size > 1);
    if (m) {
      const two = [...new Set(list.filter((x) => x.p === m).map((x) => pinNames(x.q).find((t) => PIN.test(t))).filter((t): t is string => !!t))].slice(0, 2);
      const avr = /ATMEGA(8|48|88|168|328)/i.test(ident(m)) && two.includes('PB5') && two.includes('PC5');
      out.push({
        rule: 'wiring', severity: dim ? 'fail' : 'warn', title: `${m.ref} (${m.value}): ${avr ? 'SPI clock PB5 and I2C clock PC5 joined' : `${two.join(' and ')} joined on an I2C line`} (${base(net)})`,
        detail: `${m.ref}'s ${two.join(' and ')} are both on ${base(net)}, the ${what} line of ${refs.join(', ')}. ${avr
          ? 'PB5 is the SPI clock (SCK) and PC5 the I2C clock (SCL): one net name was used for both, so any SPI use, the programming header included, clocks the I2C chips too.'
          : `One net name was probably used for two signals, and a program that drives ${two[0]} holds the I2C line.`}${dim ? ` ${glow}.` : ''} Give the two their own nets.`,
        nets: [net], at: m.at,
      });
    } else if (dim) out.push({ rule: 'wiring', severity: 'fail', title: `${led!.d.ref}: an LED on the I2C line ${base(net)}`, detail: `${base(net)} is the ${what} line of ${refs.join(', ')}. ${glow}. Move the LED to a pin of its own.`, nets: [net], at: led!.d.at });
  }
  return out;
}

/** A fast optocoupler (6N137 and its kin, one channel in eight pins) with its enable on ground. A regulator's is told in values.ts. */
function switchedOff(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => !CONNECTOR(p) && /6N137|HCPL-?(26[01][12]|06[01][01])|VO26[01]1|VO06[01]1|EL26[01]1|EL06[01]1|LTV-?26[01]1|HCNW-?(137|26[01]1)|TLP2601/i.test(ident(p)))) {
    // Pin 7 (VE) low holds the output off; open, it is on.
    const e = u.pads.find((q) => q.num === '7'), g = u.pads.find((q) => q.num === '5');
    if (e && g && live(e.net) && e.net === g.net) out.push({ rule: 'wiring', severity: 'fail', title: `${u.ref} (${u.value}): its enable pin is on ground, the output stays off`, detail: `Pin 7 of a ${u.value} (VE) enables the output when high, and an internal pull-up does that when it is left open. ${u.ref}'s is on ${base(e.net)}, so its output is off whatever its LED does and stays at the pull-up's level. Leave pin 7 open, or tie it to pin 8 (VCC).`, nets: [e.net], at: e.at });
  }
  return out;
}

export const stuck = (b: Board): Finding[] => [...plugs(b), ...buttons(b), ...clocks(b), ...switchedOff(b)];
