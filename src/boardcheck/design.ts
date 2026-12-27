/**
 * Design checks that come before signal integrity: the mistakes that stop a first board working at all
 * (a USB-C port that powers one way round only, a crystal far from its chip, copper under an antenna).
 * Read from the same board file as the other rules.
 */
import type { Board, Part, Pad, Pt } from './board';
import { base } from './intent';
import { GND, isPower, dist, type Finding } from './rules';
import { inPolyFast } from './board';
import { railVolts } from './ratings';
import { gnd as pinGnd } from './pinouts';

/** A resistance from a part value: "5.1k", "5k1", "R_5k11_0402", "5.1kohm", "22K", "0R", "4R7", "100", "10m" (a shunt). */
export function ohms(v: string): number | null {
  // A footprint's name left in the value field (R_0402_1005Metric) is a size, not a resistance.
  if (/^R_(0201|0402|0603|0805|1206|1210|1812|2010|2512)(_|$)/i.test(v)) return null;
  // The first word: "2.2K 1%", "15k 0.1%", "10k 0402" carry the tolerance or size after it.
  // A Greek kappa looks the same as a K (4.7 ΚΩ), and the ohm sign has two characters.
  // So does a bracket right after it: 0(1%), 4.7k(0402).
  // And a list after a comma (499R, 1%, 1/20W), but not a decimal comma (4,7k).
  const s = v.replace(/,(?=\s|\d+(\.\d+)?\s?%).*$/, '').replace(/^(\s*\d[^(]*)\(.*$/, '$1').replace(/[Κκ]/g, 'k').replace(/\u2126/g, 'Ω').replace(/^R_/i, '').replace(/_\d{4}.*$/, '').replace(/(\d)\s+([kKmMR]|[kKmM]?(?:Ω|[oO]hms?))(?![a-z\d])/g, '$1$2').split(/[\s/]+/)[0].replace(/Ω|ohms?/gi, '').replace(/([kKmM])R$/, '$1');
  let m = s.match(/^(\d+)([RKM])(\d+)$/i);
  if (m) return Number(`${m[1]}.${m[3]}`) * mult(m[2]);
  m = s.match(/^(\d+(?:\.\d+)?)([RKM]?)$/i);
  return m ? Number(m[1]) * mult(m[2]) : null;
}
// A small m is milli and a capital one mega: 10m, 5mR and 2.5mΩ are current shunts, 1M a bias resistor.
const mult = (u: string) => ({ k: 1e3, K: 1e3, m: 1e-3, M: 1e6 } as Record<string, number>)[u] ?? 1;

/** A capacitance (F) from a part value: "10uF", "4u7", "C_100n_0402", "0.1µF", "22µ", "100nF 16V". */
/** A capacitor by its ref: C12, or a descriptive one with a farads value (C_reg1, Cboot1, CP3). CN and CR are connectors and diodes. */
export const isCap = (p: Part) => /^C\d+/.test(p.ref) || (/^C[A-Z_]/i.test(p.ref) && !/^(CN|CON|CR)\d/i.test(p.ref) && farads(p.value) != null);

export function farads(v: string): number | null {
  const s = v.replace(/^C_/i, '').replace(/[µμ]/g, 'u').replace(/(\d)\s+([pnum]F?)\b/gi, '$1$2').split(/[\s/_,]/)[0].replace(/F$/i, '');
  const u = (c: string) => ({ p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3 } as Record<string, number>)[c.toLowerCase()];
  let m = s.match(/^(\d+)([pnum])(\d+)$/i);
  if (m) return Number(`${m[1]}.${m[3]}`) * u(m[2]);
  m = s.match(/^(\d+(?:\.\d+)?)([pnum])$/i);
  return m ? Number(m[1]) * u(m[2]) : null;
}

/** TI's USB-C port protectors (TPD6S300A, TPD4S480, TPD8S300): the CC lines pass through them to the port controller, with Rd inside for a dead battery. */
const PORT_PROTECTOR = /TPD\dS\d{3}/i;
export const ESD = /ESD|TVS|TPD\d|USBLC|PESD|RCLAMP|SP05|PRTR|NUP\d|ESDA|IP42|SRV0|SMF\d|CDSOT|ECMF/i;
const fmt = (r: number) => (r >= 1e3 ? `${+(r / 1e3).toFixed(2)} kΩ` : `${r} Ω`);

/** USB-C receptacles: a USB-C part with both CC pins (A5, B5). A plug has one CC (A5) and VCONN on B5. */
function usbCPorts(b: Board): Part[] {
  return b.parts.filter((p) => /^(J|P|CN|CON|X|USB)(_?[A-Z]{0,4})?(\d|$)/i.test(p.ref) && /USB.?C|TYPE.?C|USB4[01]\d5|UJ3\d-C|632723|GCT_USB4/i.test(`${p.lib} ${p.value}`) && !/PLUG/i.test(`${p.lib} ${p.value}`)
    && p.pads.some((q) => q.num === 'A5') && p.pads.some((q) => q.num === 'B5')
    // A plug by its pins (the GCT USB4151 on a pass-through): one CC on A5 and VCONN on B5. A receptacle's footprint
    // under a plug's symbol is a receptacle: that symbol has no B6 and B7, so the data lines work one way round only.
    && (/RECEPTACLE/i.test(p.lib) || !p.pads.some((q) => q.num === 'B5' && /^VCONN/i.test(q.fn ?? '')))
    && !ownLink(p));
}
/** A USB-C socket used as a plug for a link of the board's own (two keyboard halves): signals with other names on D+ and D−, and no USB supply on VBUS. */
function ownLink(p: Part): boolean {
  const on = (...ns: string[]) => [...new Set(p.pads.filter((q) => ns.includes(q.num) && live(q.net)).map((q) => base(q.net)))];
  const data = on('A6', 'A7', 'B6', 'B7'), bus = on('A4', 'A9', 'B4', 'B9');
  return data.length >= 2 && bus.length > 0 && data.every((n) => !/^(NET|N)-|^NET|USB|(^|[^A-Z])D(P|M|N|_P|_N|_M|\+|-|\d)?\d*([^A-Z]|$)|[+-]$|_[PN]$/i.test(n) && !GND.test(n)) && bus.every((n) => !/USB|BUS|5V|VIN|VCC|^\+|PWR|POWER|^NET-/i.test(n));
}

/**
 * USB-C ports: each CC pin needs its own termination, or the port works one way round only, or not at all
 * from a USB-C charger or a C-to-C cable (USB Type-C spec). Both D+ pins (A6, B6) and both D- pins
 * (A7, B7) carry the data, one for each way round the plug goes in. A device may load VBUS with 10 µF at
 * most (USB 2.0 spec).
 */
export function usbC(b: Board): Finding[] {
  const out: Finding[] = [];
  // Two-terminal parts counted by their pads with a net: footprints often carry extra paste or mask pads.
  const two = (p: Part) => p.pads.filter((q) => q.net).length === 2;
  const zero = (p: Part) => /^(R|JP|NT|SB)\d+/.test(p.ref) && two(p) && ohms(p.value) === 0;
  // A net and the nets a 0 Ω link or net tie joins it to (CC routed through jumpers to a controller).
  const reach = (net: string) => {
    const seen = new Set([net]);
    for (let grew = true; grew;) {
      grew = false;
      // A 0 Ω link, or a two-pad solder jumper (a CC line the builder can cut over to a switch).
      for (const p of b.parts.filter((x) => zero(x) || (/^(JP|SJ)\d/i.test(x.ref) && x.pads.length === 2))) {
        const ns = p.pads.map((q) => q.net).filter((n) => n && !/^unconnected-/i.test(n));
        if (ns.some((n) => seen.has(n)) && ns.some((n) => n && !seen.has(n))) { ns.forEach((n) => n && seen.add(n)); grew = true; }
      }
    }
    return seen;
  };
  const vbusSeen = new Set<string>();
  const sourced = new Set<string>();
  const ports = usbCPorts(b);
  for (const c of ports) {
    const pin = (n: string): Pad[] => c.pads.filter((q) => q.num === n);
    const net = (n: string) => pin(n).find((q) => q.net)?.net ?? '';
    // The connector's own VBUS, whatever its net is called (a fuse or diode's Net-(D6-A2)).
    const vbusNets = new Set(c.pads.filter((q) => q.net && !/^unconnected-/i.test(q.net) && (/^VBUS/i.test(q.fn ?? '') || ['A4', 'A9', 'B4', 'B9'].includes(q.num))).map((q) => q.net));
    // What terminates a CC net: a resistor to ground (Rd, a device) or to a rail (Rp, a host), or a chip that
    // drives it (a Type-C or PD controller; ESD parts and the connector itself don't count).
    const term = (n: string) => {
      if (!n || /^unconnected-/i.test(n)) return { kind: 'none' as const };
      const nets = reach(n);
      // A resistor marked not fitted (DNI, DNP, NC) is an option for another build, not a termination.
      // By its two nets, not two pads: a resistor for a board that fits either way up has its pads on both sides.
      const rs = b.parts.filter((p) => /^R\d+/.test(p.ref) && new Set(p.pads.map((q) => q.net).filter(Boolean)).size === 2 && !zero(p) && !/^\s*(DNI|DNP|DNF|NC|N\.C\.|NF|NOPOP|NO.?POP|NOT.?FITTED|NOSTUFF)\b/i.test(p.value) && p.pads.some((q) => nets.has(q.net)));
      for (const r of rs) {
        const other = r.pads.find((q) => q.net && !nets.has(q.net))?.net ?? '';
        const v = ohms(r.value);
        if (GND.test(base(other))) return { kind: 'rd' as const, r, v };
        if (isPower(base(other)) || /VBUS|VCC|VDD/i.test(base(other)) || vbusNets.has(other)) return { kind: 'rp' as const, r, v, rail: base(other), vbus: vbusNets.has(other) || /VBUS|^\+?5V/i.test(base(other)) };
      }
      const chip = b.parts.find((p) => p !== c && p.pads.length >= 6 && (PORT_PROTECTOR.test(p.value) || !ESD.test(`${p.lib} ${p.value}`)) && p.pads.some((q) => nets.has(q.net)));
      if (chip) return { kind: 'chip' as const, chip };
      return rs.length ? { kind: 'chip' as const, chip: rs[0] } : { kind: 'none' as const };
    };
    const cc1 = net('A5'), cc2 = net('B5');
    const t1 = term(cc1), t2 = term(cc2);
    const at = pin('A5')[0]?.at ?? c.at;
    const nets = [cc1, cc2].filter(Boolean);
    if (cc1 && cc1 === cc2 && !/^unconnected-/i.test(cc1)) {
      if (t1.kind === 'rd' || t1.kind === 'rp') out.push({ rule: 'usbc', severity: 'fail', title: `${c.ref}: CC1 and CC2 share one resistor`, detail: `Both CC pins of ${c.ref} are tied together on ${base(cc1)} with one resistor, ${t1.r.ref}. Each CC pin needs its own: an e-marked USB-C cable adds its own load on the second CC line, and a charger then reads the pair as an audio adapter and gives no power (the Raspberry Pi 4's first revision had this fault). Give CC1 and CC2 a ${t1.kind === 'rd' ? '5.1 kΩ resistor to ground' : 'pull-up'} each.`, nets, at });
      continue;
    }
    const none = [t1.kind === 'none' ? 'CC1' : '', t2.kind === 'none' ? 'CC2' : ''].filter(Boolean);
    // A USB-C socket used as a plain cable between two boards of one design (the halves of a keyboard), with a serial port on its data pins.
    const link = none.length === 2 && ['A6', 'A7'].every((n) => /(^|_)(US?ART|TX|RX|SDA|SCL|SPLIT|LINK)/i.test(base(net(n))));
    if (none.length === 2) out.push({ rule: 'usbc', severity: link ? 'warn' : 'fail', title: `${c.ref}: no resistor or controller on CC1 or CC2`, detail: `${link ? `${c.ref} carries ${base(net('A6'))} and ${base(net('A7'))} instead of USB, so it looks like a link between two boards of your own, which needs none. If a USB charger or computer ever plugs in here: ` : ''}Neither CC pin of ${c.ref} has a termination. A USB-C charger or a C-to-C cable from a laptop then sees nothing plugged in and gives no power or data: only a USB-A to C cable works. For a device, put a 5.1 kΩ resistor from each CC pin to ground; for a host, a pull-up on each (or a Type-C controller).`, nets, at });
    else if (none.length === 1) {
      const ok = none[0] === 'CC1' ? t2 : t1;
      out.push({ rule: 'usbc', severity: 'fail', title: `${c.ref}: ${none[0]} has no termination`, detail: `${none[0] === 'CC1' ? 'CC2' : 'CC1'} of ${c.ref} has ${ok.kind === 'rd' ? `a resistor to ground (${ok.r.ref})` : ok.kind === 'rp' ? `a pull-up (${ok.r.ref})` : 'a controller'}, but ${none[0]} has nothing. The plug only connects one CC line, the one on its side: turned the other way round, a USB-C charger or C-to-C cable sees nothing and gives no power. Give ${none[0]} the same ${ok.kind === 'rd' ? '5.1 kΩ to ground' : 'termination'}.`, nets, at });
    }
    // Resistor values: Rd is 5.1 kΩ; Rp is 56k, 22k or 10k to 5 V, or 36k, 12k or 4.7k to 3.3 V.
    for (const [name, t] of [['CC1', t1], ['CC2', t2]] as const) {
      if (t.kind === 'rd' && t.v != null && (t.v < 4.6e3 || t.v > 5.6e3)) out.push({ rule: 'usbc', severity: 'warn', title: `${c.ref} ${name}: ${t.r.ref} is ${fmt(t.v)} to ground, not 5.1 kΩ`, detail: `A USB-C device marks itself with 5.1 kΩ from each CC pin to ground (Rd, ±10%). The host measures the voltage this sets to see what is attached and which way round: with ${fmt(t.v)} it may read no device, or the wrong current.`, nets: [t.r.pads.find((q) => q.net)!.net], at: t.r.at });
      // 5.1 kΩ (Rd) drawn to VBUS instead of ground: the port marks itself as a source, and a charger gives no power.
      if (t.kind === 'rp' && t.v != null && t.vbus && t.v >= 4.6e3 && t.v <= 5.6e3) {
        out.push({ rule: 'usbc', severity: 'fail', title: `${c.ref} ${name}: ${t.r.ref} (${fmt(t.v)}) goes to ${t.rail}, not ground`, detail: `${t.r.ref} is the 5.1 kΩ a USB-C device puts on each CC pin (Rd), but its far end is on ${t.rail}, the port's VBUS, instead of ground. To a charger that reads as another source, so it never turns VBUS on and the board gets no power from a USB-C charger or C-to-C cable. Its other end goes to ground.`, nets: [t.r.pads.find((q) => q.net)!.net], at: t.r.at });
        continue;
      }
      // A pull-up to the port's own VBUS on a board that takes its power from this port: the port marks itself as a
      // charger, and a USB-C charger (or a C-to-C cable from a laptop) then never turns VBUS on.
      if (t.kind === 'rp' && t.vbus && vbusNets.has(t.r.pads.find((q) => q.net && !reach(name === 'CC1' ? cc1 : cc2).has(q.net))?.net ?? '')) {
        const vb = [...vbusNets][0];
        const fed = b.parts.some((p) => p !== c && p.pads.some((q) => vbusNets.has(q.net) && (/^(V?OUT\d?|VBUS_?OUT|SW|VSYS|VCONN|OUTPUT)$/i.test(pinNames(q)[0] ?? '') || /^(J|P|CN|X|BT|BAT|USB)(_?[A-Z]{0,4})?\d/i.test(p.ref))));
        // And the board does take its power from it: a chip's supply or input pin on that VBUS, or a regulator's input.
        const uses = b.parts.some((p) => p !== c && /^(U|IC|PS|VR|REG)\d/i.test(p.ref) && p.pads.some((q) => vbusNets.has(q.net) && /^(V?IN\d?|VCC|VDD|VBUS|VS|VBAT|PVIN|AVIN|IN\+|VCC_?IN)$/i.test(pinNames(q)[0] ?? '')));
        if (!fed && uses && !sourced.has(c.ref)) {
          sourced.add(c.ref);
          out.push({ rule: 'usbc', severity: 'warn', title: `${c.ref}: CC pulled up to its own VBUS`, detail: `${t.r.ref} (${t.r.value}) pulls ${name} up to ${base(vb)}, the port's own VBUS, and nothing else on the board feeds ${base(vb)}: the board takes its power from this port. A pull-up (Rp) marks a port as a power source, so a USB-C charger or a C-to-C cable sees another source and never turns VBUS on; only a USB-A to C cable works. A device puts 5.1 kΩ from each CC pin to ground instead.`, nets: [vb], at });
        }
        continue;
      }
      if (t.kind === 'rp' && t.v != null) {
        const okRp = [56e3, 22e3, 10e3, 36e3, 12e3, 4.7e3].some((x) => Math.abs(t.v! - x) / x <= 0.06);
        if (!okRp) out.push({ rule: 'usbc', severity: 'warn', title: `${c.ref} ${name}: ${t.r.ref} is ${fmt(t.v)} to ${t.rail}`, detail: `A USB-C host or charger advertises its current with a pull-up on each CC pin (Rp): 56 kΩ, 22 kΩ or 10 kΩ to 5 V, or 36 kΩ, 12 kΩ or 4.7 kΩ to 3.3 V, for default USB, 1.5 A and 3 A. ${fmt(t.v)} is none of those, so a device reads the wrong current or none.`, nets: [t.r.pads.find((q) => q.net)!.net], at: t.r.at });
      }
    }
    // Data: used at all (any of the four pins on a net), then each pair of pins must carry the same line.
    const dat = ['A6', 'B6', 'A7', 'B7'].map((n) => { const x = net(n); return x && !/^unconnected-/i.test(x) ? x : ''; });
    // D+ and D− crossed at the connector: A6/B6 (D+) on the line named or wired as D−, A7/B7 (D−) on D+.
    // Read from the net name, or from a chip's USB pin on the same net when the name says nothing.
    const sign = (n: string): '+' | '-' | null => {
      if (!n) return null;
      const t = base(n).toUpperCase();
      if (/(^|_)(D\+|DP|D_P|USB\d?_?P|USB\d?_?DP|DATA\+)\d?$/.test(t)) return '+';
      if (/(^|_)(D-|DM|DN|D_N|D_M|USB\d?_?[MN]|USB\d?_?D[MN]|DATA-)\d?$/.test(t)) return '-';
      const pins = b.parts.filter((p) => p !== c && /^(U|IC|M|MOD)\d/i.test(p.ref)).flatMap((p) => p.pads.filter((q) => q.net === n).flatMap(pinNames));
      const plus = pins.some((x) => /^(USB\d*_?)?D(\+|P)\d*$|^USB\d*_?D_?P$/.test(x)), minus = pins.some((x) => /^(USB\d*_?)?D(-|M|N)\d*$|^USB\d*_?D_?[MN]$/.test(x));
      return plus && !minus ? '+' : minus && !plus ? '-' : null;
    };
    const sg = dat.map(sign);
    // Each side of the plug on its own: A6/A7 for one way in, B6/B7 for the other.
    const crossed = ([0, 1] as const).filter((i) => sg[i] === '-' && sg[i + 2] === '+');
    if (crossed.length) {
      const both = crossed.length === 2 || (crossed[0] === 0 ? !dat[1] && !dat[3] : !dat[0] && !dat[2]);
      const side = crossed[0] === 0 ? 'A6/A7' : 'B6/B7';
      out.push({ rule: 'usbc', severity: 'fail', title: `${c.ref}: USB D+ and D− swapped at the connector${both ? '' : ` (${side})`}`, detail: `A USB-C receptacle carries D+ on A6 and B6 and D− on A7 and B7 (USB Type-C spec). On ${c.ref}, ${both ? 'A6/B6 are' : `${side.slice(0, 2)} is`} on ${base(dat[crossed[0]])}, the D− line, and ${both ? 'A7/B7' : side.slice(3)} on ${base(dat[crossed[0] + 2])}, the D+ line: ${both ? 'the host sees no device (or a broken one)' : 'with the plug in that way round the host sees no device'}. Swap the two nets on ${both ? "the connector's data pins" : `${side}`} (a symbol drawn with D+ and D− the other way round does this).`, nets: [dat[crossed[0]], dat[crossed[0] + 2]], at: c.pads.find((q) => q.num === (crossed[0] === 0 ? 'A6' : 'B6'))?.at ?? c.at });
    }
    if (dat.some(Boolean)) {
      for (const [a, bb, line] of [[0, 1, 'D+'], [2, 3, 'D-']] as const) {
        const na = dat[a], nb = dat[bb], pa = ['A6', 'B6', 'A7', 'B7'][a], pb = ['A6', 'B6', 'A7', 'B7'][bb];
        // Neither pad of a line wired (a USB-C socket used for a split keyboard's link, on D+ alone) is not a USB port.
        if (!na && !nb) continue;
        if (!na || !nb) out.push({ rule: 'usbc', severity: 'fail', title: `${c.ref}: ${line} only on ${na ? pa : pb}`, detail: `${c.ref} has ${line} on ${na ? pa : pb} but nothing on ${na ? pb : pa}. A USB-C plug carries data on one of the two only, depending on which way round it goes in: turned over, USB data does not work. Join ${pa} and ${pb} (a short trace or a via between the two pads).`, nets: [na || nb], at: pin(na ? pb : pa)[0]?.at ?? c.at });
        else if (na !== nb) out.push({ rule: 'usbc', severity: 'info', title: `${c.ref}: ${pa} and ${pb} on different nets`, detail: `${pa} is on ${base(na)} and ${pb} on ${base(nb)}. Fine if a USB switch or hub picks between them; otherwise join them, or data works one way round only.`, nets: [na, nb], at: pin(pb)[0]?.at ?? c.at });
      }
    }
    // VBUS capacitance on a device port (Rd on CC): at most 10 µF straight on VBUS.
    const vbus = ['A4', 'A9', 'B4', 'B9'].map(net).find((n) => n && !/^unconnected-/i.test(n));
    if (vbus && (t1.kind === 'rd' || t2.kind === 'rd') && !vbusSeen.has(vbus)) {
      vbusSeen.add(vbus);
      // Ports sharing one VBUS net get one finding.
      const on = ports.filter((p) => p.pads.some((q) => q.net === vbus)).map((p) => p.ref);
      const caps = b.parts.filter((p) => /^C\d+/.test(p.ref) && !p.dnp && !/^(NC|DNP|DNF|NOPOP)$/i.test(p.value) && p.pads.some((q) => q.net === vbus) && p.pads.some((q) => GND.test(base(q.net))));
      const tot = caps.reduce((s, p) => s + (farads(p.value) ?? 0), 0);
      // One 22 µF, or 10 + 10 µF: over the letter of the limit, but a small ceramic keeps about half its value at 5 V.
      if (tot > 10.5e-6) out.push({ rule: 'usbc', severity: tot > 22.5e-6 ? 'warn' : 'info', title: `${on.join(', ')}: ${+(tot * 1e6).toFixed(1)} µF straight on VBUS`, detail: `${caps.map((p) => `${p.ref} (${p.value})`).join(', ')} sit on ${base(vbus)} with no switch or limiter in between. USB 2.0 lets a device put at most 10 µF on VBUS: more draws an inrush spike at plug-in that can trip the host's port protection or reset it.${tot > 22.5e-6 ? '' : ' Small ceramics keep about half their value at 5 V, so this may still pass.'} Keep 10 µF or less there, and put the bulk capacitance behind a load switch or an inrush limiter.`, nets: [vbus], at: caps[0].at });
    }
  }
  return out;
}

/** Whether segment a-b passes through box [x0, y0, x1, y1] (Liang-Barsky clipping). */
function segHitsBox(a: Pt, b: Pt, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}

/** Four-pad surface-mount MHz crystal footprints, 2.0 × 1.6 to 7.0 × 5.0 mm. */
const XTAL4 = /(^|[^0-9])(2016|2520|3225|5032|6035|7050)([^0-9]|$)|ABM[38]|ABM1[01]|FA-?(118|128|20H|238)|TSX-?3225|SMD-?_?4P-L\d/i;
/**
 * A four-pad crystal has its quartz between pads 1 and 3, on one diagonal, and its metal case on 2 and 4 (Epson
 * FA-238, Abracon ABM8, NDK NX3225, TXC 7M and KiCad's Crystal_GND24 all agree). A two-pin symbol on that footprint
 * puts the signals on pads 1 and 2: one oscillator pin on the case, and the crystal's other end open.
 */
function caseWired(b: Board, y: Part): Finding | null {
  const lib = y.lib.split(':').pop() ?? '';
  if (!XTAL4.test(lib) || /KHZ|32[.,]?768|32K/i.test(y.value)) return null;
  const P = ['1', '2', '3', '4'].map((n) => y.pads.filter((q) => q.num === n));
  if (P.some((x) => x.length !== 1)) return null;
  const [a, c, d, e] = P.map((x) => x[0]);
  if (dist({ x: a.at.x + d.at.x, y: a.at.y + d.at.y }, { x: c.at.x + e.at.x, y: c.at.y + e.at.y }) > 0.3) return null; // not numbered around the part
  const on = [a, c, d, e].map((q) => (live(q.net) && !GND.test(base(q.net)) ? q.net : ''));
  const name = `${y.ref} (${y.value})`, nets = [...new Set(on.filter(Boolean))];
  const is = 'In a 4-pad crystal the quartz is between pads 1 and 3, on one diagonal, and pads 2 and 4 are its metal case';
  const fix = 'Put the two oscillator nets on pads 1 and 3 and ground on 2 and 4 (KiCad\'s Crystal_GND24 symbol does that).';
  if (nets.length === 2 && on.every(Boolean)) {
    if (on[0] !== on[2] || on[1] !== on[3]) return null;
    return { rule: 'clocks', severity: 'fail', title: `${name}: its two crystal pads are on one net`, detail: `${is}. Here pads 1 and 3 are both on ${base(on[0])} and the case pads both on ${base(on[1])}: the crystal is shorted out, so the oscillator has nothing to ring and the clock never starts. ${fix}`, nets, at: y.at };
  }
  // The pads the chip drives: the two wired ones, or of four different nets the two that reach a chip.
  const chip = (n: string) => b.parts.some((p) => p !== y && p.pads.length >= 6 && p.pads.some((q) => q.net === n));
  const act = nets.length === 2 ? [0, 1, 2, 3].filter((i) => on[i]) : nets.length === 4 ? [0, 1, 2, 3].filter((i) => chip(on[i])) : [];
  if (act.length === 2 && act.join() !== '0,2') {
    const [i, k] = act, both = act.join() === '1,3';
    // A library of its own may number the pads from another corner: both on the case is only certain with KiCad's order.
    if (both && !/^Crystal_SMD_/i.test(lib)) return null;
    const cs = both ? '' : [i, k].filter((x) => x % 2 === 1).map((x) => x + 1).join(), open = both ? '' : [0, 2].filter((x) => !act.includes(x)).map((x) => x + 1).join();
    return { rule: 'clocks', severity: 'fail', title: `${name}: wired to pads ${i + 1} and ${k + 1}, the crystal is on 1 and 3`, detail: `${is}. ${y.ref} has ${base(on[i])} on pad ${i + 1} and ${base(on[k])} on pad ${k + 1}, ${both ? 'both on the case' : `so pad ${cs} drives the case, and the crystal's other end, pad ${open}, is ${live([a, c, d, e][+open - 1].net) ? `on ${base([a, c, d, e][+open - 1].net)}` : 'left open'}`}: the oscillator is not driving the crystal, so the clock may not start, or may run off frequency on stray capacitance. ${fix} A rare part numbers its pads another way: its datasheet's pad drawing decides.`, nets: [on[i], on[k]], at: y.at };
  }
  // The case pads and the load capacitors' far ends joined to each other and to nothing else: ground never reached them.
  if (nets.length === 3 && on[1] && on[1] === on[3] && on[0] !== on[2]) {
    const cn = on[1], rest = b.parts.filter((p) => p !== y && p.pads.some((q) => q.net === cn));
    if (rest.length && rest.every((p) => /^C\d/.test(p.ref) && p.pads.filter((q) => q.net).length === 2)) return { rule: 'clocks', severity: 'fail', title: `${name}: its case and load capacitors are not on ground`, detail: `${y.ref}'s case pads (2 and 4) and ${rest.map((p) => p.ref).join(' and ')} are joined on ${base(cn)}, and nothing else is: that net never reaches ground. The load capacitors then have no return, so the crystal runs far off its frequency or does not start, and its metal case floats. Put ${base(cn)} on ground.`, nets: [cn], at: y.at };
  }
  return null;
}

/**
 * Crystals (passive, driven by a chip's oscillator pins): close to the chip, load capacitors close to the
 * crystal, and no other signal routed under it. The oscillator loop is a few picofarads at high impedance:
 * a long trace adds capacitance and picks up noise, and the crystal may start late, run off frequency or
 * not start at all (ST AN2867, Microchip AN826).
 */
export function crystals(b: Board): Finding[] {
  const out: Finding[] = [];
  // An X2Y filter capacitor (ref X2Y-CAN, four terminals) is not a crystal.
  // A header or connector with an X ref (ZSWatch's X503 "Current", a 1x02 pin header) is not one either.
  // Nor is the Y key of a keyboard (Y1 "y", a Cherry MX switch).
  // An X ref names many things (a SW-420 vibration sensor): it is a crystal only if its value or footprint says so.
  const xtalLike = (p: Part) => !/^X\d/i.test(p.ref) || /HZ|XTAL|CRYSTAL|RESONATOR|QUARTZ|ABM\d|ABLS|HC-?49|FA-?\d{3}|TSX|NX\d{4}|FC-?1[23]5|CSTCE|CSTNE|ECS-|\d+(\.\d+)?\s?[MK]\b|^\d+(\.\d+)?$/i.test(`${p.value} ${p.lib}`);
  for (const y of b.parts.filter((p) => xtalLike(p) && /^(Y|X|XTAL|XT)\d+/i.test(p.ref) && !/OSC|TCXO|VCXO|MEMS|SIT\d|DSC\d|ASDM|ASEM|X2Y|ANTENNA|^AE\d|W30[01]\d|2450AT|FILTER|DISCRIM|(^| )(CDA|SFE)[A-Z]*\d/i.test(`${p.ref} ${p.lib} ${p.value}`) && !/(^|:)(PinHeader|PinSocket|Connector|Jumper|TestPoint|Socket|Terminal|Button|SW_)|KEYSW|CHERRY|KAILH/i.test(p.lib))) {
    const sig = [...new Set(y.pads.map((q) => q.net).filter((n) => n && !GND.test(base(n)) && !/^unconnected/i.test(n)))];
    // An oscillator (a supply pin, or a part number of one: TXC 7C/7X, Fortune FNETHE, Epson SG, Kyocera KC): its
    // capacitors are supply decoupling, not crystal load.
    if (sig.some((n) => isPower(base(n)) || (railVolts(n) ?? 0) > 0) || /^(7[CXW]-|FNETH|SG-?\d{3,4}|KC\d{4}|ASFL|ASDMB|ECS-\d+MV|DSC1\d|SIT\d|TXETAL)/i.test(y.value)) continue;
    // An oscillator by its wiring, in the order four-pad ones share (1 enable or open, 2 ground, 3 output, 4 supply): a
    // decoupling capacitor on pad 4 and nothing on pad 1.
    {
      const at = (k: string) => y.pads.find((q) => q.num === k)?.net ?? '', open = (n: string) => !n || /^unconnected-/i.test(n);
      if (y.pads.length === 4 && open(at('1')) && GND.test(base(at('2'))) && !open(at('3')) && !open(at('4')) && b.parts.some((c) => /^C\d/.test(c.ref) && (farads(c.value) ?? 0) >= 9e-9 && c.pads.some((q) => q.net === at('4')) && c.pads.some((q) => GND.test(base(q.net))))) continue;
    }
    // Its symbol says so: an output pin and a supply pin (a TCXO drawn in a 4-pad crystal footprint, VDD on VX_OUT).
    const role = (re: RegExp) => y.pads.some((q) => q.net && !GND.test(base(q.net)) && pinNames(q).some((t) => re.test(t)));
    if ((role(/^(OUT|CLK_?OUT|FOUT|OUTPUT)$/i) && role(/^(VDD|VCC|V\+|VS|VCC_?IN)$/i)) || y.pads.some((q) => q.net && !GND.test(base(q.net)) && q.type === 'power_in')) continue;
    // One terminal on ground: more pads on ground than the package has (2-pad: none, 3-pad resonator: 1, 4-pad: 2).
    const gp = y.pads.filter((q) => GND.test(base(q.net))).length, np = y.pads.filter((q) => q.net).length;
    // An ASK receiver's reference (Synoxo's SYN480R, Microchip's MICRF) is one pin, with the crystal from it to ground.
    // So is a CMOSTEK CMT21xx transmitter's, and the FIN pin of Analog Devices' AD72x video encoders.
    const onePin = sig.length === 1 && b.parts.some((p) => p !== y && p.pads.some((q) => q.net === sig[0] && (/SYN\d{3}|MICRF\d|CMT21\d\d|AD72[2-5]/i.test(p.value) || pinNames(q)[0] === 'FIN')));
    if (sig.length === 1 && !onePin && !isPower(base(sig[0])) && ((np === 2 && gp === 1) || (np === 3 && gp === 2) || (np === 4 && gp === 3))) {
      out.push({ rule: 'clocks', severity: 'fail', title: `${y.ref} (${y.value}): a crystal pin on ground`, detail: `One of ${y.ref}'s two crystal pins is on ground, the other on ${base(sig[0])}. The crystal then hangs off one oscillator pin with nothing across it, and the oscillator never starts. One pin goes to the chip's XIN, the other to XOUT, each with its load capacitor to ground.`, nets: sig, at: y.at });
      continue;
    }
    // Both crystal terminals on one net: the crystal is shorted out and the oscillator cannot start.
    if (sig.length === 1 && !isPower(base(sig[0])) && y.pads.filter((q) => q.net === sig[0]).length >= 2 && !y.pads.some((q) => q.net && !GND.test(base(q.net)) && q.net !== sig[0] && !/^unconnected/i.test(q.net))) {
      out.push({ rule: 'clocks', severity: 'fail', title: `${y.ref} (${y.value}): both pins on ${base(sig[0])}`, detail: `Both of ${y.ref}'s crystal pins are on ${base(sig[0])}, so the crystal is shorted out: the oscillator has nothing to ring and the chip never gets its clock. One pin goes to the chip's XIN (OSC_IN, XTAL1), the other to XOUT (OSC_OUT, XTAL2), each with its own load capacitor to ground.`, nets: sig, at: y.at });
      continue;
    }
    if (sig.length > 2 && !sig.some((n) => isPower(base(n)))) { const wrong = caseWired(b, y); if (wrong) { out.push(wrong); continue; } }
    // A passive crystal: two signal nets, neither a supply (an oscillator has its supply and an output).
    if (sig.length !== 2 || sig.some((n) => isPower(base(n)))) continue;
    const wrong = caseWired(b, y);
    if (wrong) out.push(wrong);
    // The chip: on both nets, directly or through a series resistor on one of them.
    const series = (n: string) => [n, ...b.parts.filter((p) => /^R\d+/.test(p.ref) && p.pads.filter((q) => q.net).length === 2 && p.pads.some((q) => q.net === n)).flatMap((p) => p.pads.map((q) => q.net)).filter((x) => x && x !== n && !GND.test(base(x)))];
    const reach = [...new Set(sig.flatMap(series))];
    const chips = b.parts.filter((p) => p !== y && p.pads.length >= 6 && p.pads.some((q) => reach.includes(q.net)));
    const ypads = y.pads.filter((q) => sig.includes(q.net));
    // The nearest such chip: a panel repeats the same board, refs and nets (five IC1s on one X1 net).
    const gap = (p: Part) => Math.min(...p.pads.filter((q) => reach.includes(q.net)).flatMap((q) => ypads.map((yp) => dist(q.at, yp.at))));
    const closest = (ps: Part[]) => ps.reduce<Part | undefined>((m, p) => (!m || gap(p) < gap(m) ? p : m), undefined);
    const chip = closest(chips.filter((p) => sig.every((n) => series(n).some((x) => p.pads.some((q) => q.net === x))))) ?? closest(chips);
    const name = `${y.ref} (${y.value})`;
    // A discrete oscillator (transistors on the crystal, no chip on its pins): a chip further on takes its output.
    const discrete = sig.some((n) => b.parts.some((p) => /^(Q|T|VT)\d/i.test(p.ref) && p.pads.some((q) => q.net === n))) && !chips.some((p) => p.pads.some((q) => sig.includes(q.net)));
    if (chip && !discrete) {
      const pins = chip.pads.filter((q) => reach.includes(q.net));
      const d = Math.min(...pins.flatMap((q) => ypads.map((yp) => padGap(q, yp))));
      if (d > 10) out.push({ rule: 'clocks', severity: d > 25 ? 'fail' : 'warn', title: `${name}: ${d.toFixed(1)} mm from ${chip.ref}`, detail: `The crystal's nearest pin is ${d.toFixed(1)} mm from ${chip.ref} (${chip.value}). The oscillator works at high impedance with a few picofarads of load: every millimetre of trace adds stray capacitance and picks up noise, so it can run off frequency, start late or not start. Put the crystal next to the chip's oscillator pins, within about 5 mm, with nothing else routed between them.`, nets: sig, at: ypads[0].at });
    }
    // The wrong frequency for the chip: RP2040/RP2350 boot over USB only from 12 MHz; ESP32-S2/S3/C3/C6 run only
    // from 40 MHz; the classic ESP32 from 40 (or 26) MHz. Another crystal leaves USB, Wi-Fi or the UART bootloader dead.
    const mhz = (() => { const m = `${y.value}`.match(/(\d+(?:\.\d+)?)\s*M(?:HZ)?(?![A-Z])/i); return m ? parseFloat(m[1]) : null; })();
    if (chip && mhz !== null) {
      const cid = `${chip.value} ${chip.lib}`;
      const want: [RegExp, number[], string][] = [
        [/RP2040|RP2350/i, [12], 'boots over USB only from a 12 MHz crystal (its USB clock and the boot ROM assume it)'],
        [/ESP32-?(S2|S3|C3|C6|H2)(?!.*(WROOM|MINI|MODULE|WROVER))/i, [40, 32], 'runs only from a 40 MHz crystal (the ESP32-H2 from 32 MHz)'],
        [/ESP32-?D0WD|ESP32-?D2WD|ESP32-?PICO-D4|^ESP32(?!-?[A-Z])/i, [40, 26], 'runs from a 40 MHz crystal (26 MHz with a rebuilt firmware), and its ROM bootloader assumes 40 MHz'],
      ];
      const hit = want.find(([re]) => re.test(cid));
      if (hit && !hit[1].some((f) => Math.abs(f - mhz) < 0.01) && !(/H2/i.test(cid) ? mhz === 32 : false)) {
        out.push({ rule: 'clocks', severity: 'warn', title: `${name}: ${mhz} MHz for ${chip.ref} (${chip.value})`, detail: `${chip.ref} (${chip.value}) ${hit[2]}; ${y.ref} is ${y.value}. At ${mhz} MHz the chip's clocks come out ${(mhz / hit[1][0]).toFixed(2)} times off: USB does not enumerate, the radio misses its channels and the bootloader's serial baud rate is wrong. Use a ${hit[1][0]} MHz crystal.`, nets: sig, at: y.at });
      }
    }
    // Load capacitors: picofarad parts from either crystal net to ground.
    const loads = b.parts.filter((p) => /^C\d+/.test(p.ref) && p.pads.some((q) => sig.includes(q.net)) && p.pads.some((q) => GND.test(base(q.net))) && (farads(p.value) ?? 1) < 1e-9);
    // None at all, or on one side only: a crystal needs its load capacitance to oscillate at its frequency,
    // if it starts at all. Chips that carry trimmed capacitors inside (Silicon Labs EFR32, TI CC13xx/26xx,
    // STM32WB/WL, nRF53/54, Semtech SX126x, LR11xx and LR20xx with their XTA/XTB foot capacitors) and resonators
    // with theirs built in (a 3-pin CSTCE) are left alone. So is the AT6558 GNSS chip's 32.768 kHz crystal: its
    // datasheet asks for no capacitors or feedback resistor outside.
    const INSIDE = /PCF85\d\d|PCF2\d\d\d|DS13\d\d|DS32\d\d|RV-?\d|M41T|MCP79|SI5351|SI53\d\d|5P49V|CDCE9\d\d|CH334|CH335|EFR32|BGM\d|MGM\d|CC13\d\d|CC26\d\d|CC23\d\d|STM32W[BL]|NRF53|NRF54|SX12[678]\d|LR11\d\d|LR20\d\d|AT6558|RESONATOR|CSTCE|CSTNE|CSTLS|CERALOCK|AWSCR|ZTT|(MAX|AT)7456|FE1\.1|RW61\d|MSP430[FG]2|[BH]YM?8563|FM31\d|NORA-B1|MDBT53/i;
    // The OSD chips MAX7456 and AT7456E, the FE1.1 USB hub, NXP's RW61x, the MSP430F2 and G2 and FM31x clock chips have theirs inside too.
    // A 65C51 serial chip takes one on a single pin, with 1 MΩ across the crystal (WDC's datasheet).
    const oneSided = /65C?51/i.test(chip?.value ?? '');
    // Nothing that says it is a crystal, and no chip on its nets: some other part with a Y for its reference.
    const isCrystal = !!chip || /\d\s*[KM]?HZ|\d[KM]\d*$|CRYSTAL|XTAL|HC-?49|RESONATOR/i.test(`${y.value} ${y.lib}`);
    // Any capacitor to ground counts here, whatever its value says (blank, DNP, CF1): its place is there.
    const anyCap = b.parts.filter((p) => /^C(?!ON|N\d)[A-Z_]*\d/i.test(p.ref) && p.pads.some((q) => sig.includes(q.net)) && p.pads.some((q) => GND.test(base(q.net))));
    const bare = sig.filter((n) => !anyCap.some((c) => c.pads.some((q) => q.net === n)));
    if (bare.length > (oneSided ? 1 : 0) && isCrystal && !sig.some((n) => (railVolts(n) ?? 0) > 0) && !INSIDE.test(`${y.value} ${y.lib} ${chips.map((p) => p.value).join(' ')}`) && !(y.pads.length === 3 && y.pads.some((q) => GND.test(base(q.net))))) {
      out.push({ rule: 'clocks', severity: 'warn', title: `${name}: ${bare.length === 2 ? 'no load capacitors' : `no load capacitor on ${base(bare[0])}`}`, detail: `${bare.length === 2 ? 'Neither crystal pin has' : `${base(bare[0])} does not have`} a capacitor to ground. A crystal oscillates at its marked frequency only with its load capacitance (CL on its datasheet) across it: about 2 × (CL − 3 pF) on each pin, 12 to 22 pF for most. Without it, it runs fast or does not start. Unless ${chip ? `${chip.ref} (${chip.value})` : 'the chip'} has the capacitors inside (its datasheet says), add them${bare.length === 2 ? ', one per pin,' : ''} right at the crystal.`, nets: bare, at: ypads[0].at });
    }
    // A load capacitor in nanofarads: a picofarad value typed in the wrong unit (22n for 22p). That much load stops the oscillator.
    for (const c of anyCap) {
      const f = farads(c.value);
      if (f === null || f < 1e-9 || /DNP|DNF|NC|NOPOP/i.test(c.value)) continue;
      const cp = c.pads.find((q) => sig.includes(q.net))!;
      // Microfarads on a net named for the oscillator: a bulk capacitor's part number copied onto it. Elsewhere it is a supply's.
      if (f > 1e-6 && !/OSC_?(IN|OUT)|XTAL|^X[IO](N|UT)?\d?$/i.test(base(cp.net))) continue;
      // With an inductor beside it, it is the tuned circuit of a transistor oscillator (an Amiga's colour carrier).
      if (b.parts.some((p) => /^L\d/.test(p.ref) && p.pads.some((q) => q.net === cp.net))) continue;
      out.push({ rule: 'clocks', severity: 'fail', title: `${name}: load capacitor ${c.ref} is ${c.value}`, detail: `${c.ref} (${c.value}) loads ${base(cp.net)} to ground. Crystal load capacitors are picofarads, 12 to 22 pF for most (2 × (CL − 3 pF)); ${c.value} is about a ${f > 1e-6 ? 'million' : 'thousand'} times that, and the oscillator cannot drive it, so the crystal never starts. A pF value entered as nF? Use the value from the crystal's CL.`, nets: [cp.net], at: c.at });
    }
    // A panel of one board several times repeats its references: each crystal's own capacitor is the nearest of that name.
    const away = (c: Part) => { const cp = c.pads.find((q) => sig.includes(q.net))!; return Math.min(...ypads.filter((q) => q.net === cp.net).map((q) => padGap(q, cp))); };
    for (const c of loads.filter((x) => !loads.some((o) => o !== x && o.ref === x.ref && away(o) < away(x)))) {
      const cp = c.pads.find((q) => sig.includes(q.net))!;
      const d = away(c);
      if (d > 7) out.push({ rule: 'clocks', severity: 'warn', title: `${name}: load capacitor ${c.ref} ${d.toFixed(1)} mm away`, detail: `${c.ref} (${c.value}) is a load capacitor of the crystal, but sits ${d.toFixed(1)} mm from its pin. The capacitors belong right at the crystal, their ground ends close together and straight into the ground plane, so the loop stays small and the trace between them adds as little stray capacitance as possible.`, nets: [cp.net], at: cp.at });
    }
    // Other signals under the crystal: on its own layer and the one next to it.
    const xs = ypads.map((q) => q.at.x), ysx = ypads.map((q) => q.at.y), m = 0.4;
    const [x0, y0, x1, y1] = [Math.min(...xs) - m, Math.min(...ysx) - m, Math.max(...xs) + m, Math.max(...ysx) + m];
    const top = y.side === 'F', near = top ? b.copper.slice(0, 2) : b.copper.slice(-2);
    const under = [...new Set(b.tracks.filter((t) => near.includes(t.layer) && t.net && !sig.includes(t.net) && !GND.test(base(t.net)) && !isPower(base(t.net)) && !reach.includes(t.net) && segHitsBox(t.a, t.b, x0, y0, x1, y1)).map((t) => `${base(t.net)} on ${t.layer}`))];
    // A reset, a button, an enable or an LED line sits still while the board runs: it has no edges to couple.
    const still = under.every((x) => /(^|[_-])(N?RE?SE?T|N?RST|EN|ENABLE|BOOT\d?|BTN\w*|BUTTON\w*|KEY\d*|LED\w*|PG|PGOOD|DET|CD|CC[12]|VREF|VSENSE|BATT?)([_-]\w{1,4})?$/i.test(x.split(' on ')[0]));
    if (under.length) out.push({ rule: 'clocks', severity: still ? 'info' : 'warn', title: `${name}: ${under.length === 1 ? 'a signal runs' : `${under.length} signals run`} under it`, detail: `${under.slice(0, 4).join(', ')}${under.length > 4 ? ` and ${under.length - 4} more` : ''} pass${under.length === 1 ? 'es' : ''} under the crystal. Its pins sit at high impedance: a signal right below couples straight into the oscillator and shows up as jitter or a wrong frequency. Keep the area under the crystal clear, with solid ground on the layer below.`, nets: sig, at: ypads[0].at });
  }
  return out;
}

/** Whether a point is inside the board outline (Edge.Cuts segments), by counting crossings of a ray. */
function onBoard(b: Board, q: Pt): boolean {
  const edges = b.edges ?? [];
  if (!edges.length) return q.x >= b.outline.x0 && q.x <= b.outline.x1 && q.y >= b.outline.y0 && q.y <= b.outline.y1;
  let n = 0;
  for (const [a, c] of edges) if ((a.y > q.y) !== (c.y > q.y) && q.x < a.x + ((q.y - a.y) * (c.x - a.x)) / (c.y - a.y)) n++;
  return n % 2 === 1;
}

/** Modules with an antenna printed on them; the -U, -1U and -IE variants take an external one instead. */
const PCB_ANTENNA = /WROOM|WROVER|MINI-1|MINI-2|ESP-?12|ESP-?07|MDBT4|BMD-3|E73-|SOLO-1/i;
// The U and UE versions (WROOM-32U, C3-WROOM-02U, S3-WROOM-1U) take an antenna on a U.FL connector instead.
const EXT_ANTENNA = /WROOM-32UE?|-1UE?\b|-1UE?[-_]|-02UE?\b|-02UE?[-_]|-IE\b|-IE[-_]|MINI-1U|NODEMCU|DEVKIT|-U[-_]N/i;

/**
 * Copper under a module's printed antenna: a ground pour or traces there detune it and cut its range,
 * often by half or more. Espressif's module guides ask for no copper under the antenna on any layer, the
 * antenna at the board edge or over it, and a clear area around it.
 */
export function antennas(b: Board): Finding[] {
  const out: Finding[] = [];
  const copper = b.zones.filter((z) => b.copper.includes(z.layer));
  for (const m of b.parts.filter((p) => PCB_ANTENNA.test(`${p.lib} ${p.value}`) && !EXT_ANTENNA.test(`${p.lib} ${p.value}`) && !DEVBOARD.test(ident(p)) && !espBoard(p) && p.pads.length >= 10)) {
    const xs = m.pads.map((q) => q.at.x), ys = m.pads.map((q) => q.at.y);
    const pb = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    // The antenna end: where the body reaches well past the pads (the module's courtyard or outline), or,
    // for a footprint without one, the side of the pad ring with the fewest pads (WROOM modules have pads
    // on three sides).
    type Side = 'L' | 'R' | 'T' | 'B';
    let side: Side | null = null, reach = 7;
    if (m.body) {
      const e: Record<Side, number> = { L: pb.x0 - m.body.x0, R: m.body.x1 - pb.x1, T: pb.y0 - m.body.y0, B: m.body.y1 - pb.y1 };
      const opp: Record<Side, Side> = { L: 'R', R: 'L', T: 'B', B: 'T' };
      const best = (Object.keys(e) as Side[]).sort((a, c) => e[c] - e[a])[0];
      if (e[best] >= 4 && e[best] > e[opp[best]] + 3) { side = best; reach = e[best]; }
    }
    if (!side && /WROOM|WROVER/i.test(`${m.lib} ${m.value}`)) {
      const near = (s: Side) => m.pads.filter((q) => (s === 'L' ? q.at.x - pb.x0 : s === 'R' ? pb.x1 - q.at.x : s === 'T' ? q.at.y - pb.y0 : pb.y1 - q.at.y) < 1).length;
      side = (['L', 'R', 'T', 'B'] as Side[]).sort((a, c) => near(a) - near(c))[0];
    }
    if (!side) continue;
    // The antenna itself: from 2 mm past the last pads (where the module's shield ends) to 8 mm, as wide as
    // the module. Past that, a footprint's
    // courtyard that reaches further marks the clear area its maker asks for.
    const span = (d0: number, d1: number) => {
      const g = 0.5, pts: Pt[] = [];
      const [u0, u1] = side === 'L' || side === 'R' ? [pb.y0 - 0.5, pb.y1 + 0.5] : [pb.x0 - 0.5, pb.x1 + 0.5];
      for (let d = d0 + g / 2; d < d1; d += g) for (let u = u0 + g / 2; u < u1; u += g) {
        pts.push(side === 'L' ? { x: pb.x0 - d, y: u } : side === 'R' ? { x: pb.x1 + d, y: u } : side === 'T' ? { x: u, y: pb.y0 - d } : { x: u, y: pb.y1 + d });
      }
      return pts;
    };
    const covered = (pts: Pt[]) => {
      const hit = new Map<string, number>();
      let n = 0;
      // Off the board counts as clear: an antenna over the edge or a cutout is how it should be.
      for (const q of pts.filter((x) => onBoard(b, x))) {
        const zs = copper.filter((z) => z.polys.some((pl) => inPolyFast(q, pl)));
        const ts = zs.length ? [] : b.tracks.filter((t) => b.copper.includes(t.layer) && segDist(q, t.a, t.b) < t.w / 2 + 0.25);
        const on = [...zs.map((z) => `${base(z.net) || 'unconnected'} on ${z.layer}`), ...ts.map((t) => `${base(t.net)} on ${t.layer}`)];
        if (on.length) { n++; for (const k of on) hit.set(k, (hit.get(k) ?? 0) + 1); }
      }
      return { frac: pts.length ? n / pts.length : 0, what: [...hit.entries()].sort((a, c) => c[1] - a[1]).map(([k]) => k) };
    };
    const name = `${m.ref} (${m.value})`;
    const ant = span(2, Math.min(reach, 8));
    const a = covered(ant);
    const at = side === 'L' ? { x: pb.x0 - 3, y: (pb.y0 + pb.y1) / 2 } : side === 'R' ? { x: pb.x1 + 3, y: (pb.y0 + pb.y1) / 2 } : side === 'T' ? { x: (pb.x0 + pb.x1) / 2, y: pb.y0 - 3 } : { x: (pb.x0 + pb.x1) / 2, y: pb.y1 + 3 };
    if (a.frac > 0.1) out.push({ rule: 'antenna', severity: a.frac > 0.3 ? 'fail' : 'warn', title: `${name}: copper under the antenna`, detail: `About ${Math.round(a.frac * 100)}% of the area under ${m.ref}'s printed antenna has copper on some layer (${a.what.slice(0, 3).join(', ')}${a.what.length > 3 ? ', …' : ''}). Copper there, a ground pour above all, detunes the antenna and can cut the range by half or more. Clear every layer under the antenna (a keep-out zone in KiCad), and put the antenna at the board edge or over it.`, nets: [], at });
    else if (reach > 9) {
      const far = covered(span(8, reach));
      if (far.frac > 0.25) out.push({ rule: 'antenna', severity: 'warn', title: `${name}: copper in the antenna's clear area`, detail: `Past the antenna, ${m.ref}'s footprint marks a clear area that is about ${Math.round(far.frac * 100)}% covered with copper (${far.what.slice(0, 3).join(', ')}). The module maker asks for that area to stay clear: copper close to the antenna still pulls its tuning and range.`, nets: [], at });
    }
  }
  return out;
}

/** Distance from point q to segment a-b. */
function segDist(q: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy));
}

/** LDO regulators by part number: their stability rests on the capacitors at their pins. */
export const LDO = /AMS1117|LM1117|AP211[2-4]|XC62(06|10|20)|MIC52(05|19)|MIC5504|RT90(13|80)|LP5907|LP2985|LP38\d{2}|TLV7(0(?![1-4][12](?!\d))\d{2,3}|1\d{2,3}|3[3-9]|4\d|5\d|6\d)|TPS7A|MCP170[0-3]|MCP1711|HT7[35]\d\d|ME62(06|11)|SPX3819|L?D1117|LDL1117|NCP1117|L78|LM78|LM317|AP73(33|61)|BL8555|SGM20(19|36)|RT9193|AZ1117|LP2992|LDO/i;

/** eFuses and load switches: their output passes the input on, and nothing in it switches. */
const LOAD_SWITCH = /TPS266\d|TPS259\d|TPS25\d{2,}|TPS22\d{3}|TPS2[05]\d\d(?!\d)|LTC43\d\d|LM5069|LM74\d{3}|MAX1757\d|SIP32\d+|FPF\d{4}/i;

/** From one pad's copper to another's (mm), each taken as the box around it. */
function padGap(p: Pad, q: Pad): number {
  const half = (x: Pad) => { const r = ((x.rot ?? 0) * Math.PI) / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r)); return { x: (x.w * c + x.h * s) / 2, y: (x.w * s + x.h * c) / 2 }; };
  const a = half(p), c = half(q);
  return Math.hypot(Math.max(0, Math.abs(p.at.x - q.at.x) - a.x - c.x), Math.max(0, Math.abs(p.at.y - q.at.y) - a.y - c.y));
}

/**
 * Regulators. A buck converter (a chip pin driving an inductor whose other end is a rail): its input
 * capacitor right at the input pin, where the switched current flows (TI SLVA638), the inductor close to
 * the switch pin so the switch node stays small, and the feedback trace away from the switch node. An LDO:
 * a capacitor of 1 µF or more at its input and its output, which most need to stay stable.
 */
export function regulators(b: Board): Finding[] {
  const out: Finding[] = [];
  const two = (p: Part) => p.pads.filter((q) => q.net).length === 2;
  // A return joined to ground by a net tie (H_PWR-IN- through NT201) is ground for the parts on it.
  const tied = new Set(b.parts.filter((p) => (/^NT\d/i.test(p.ref) || /NetTie|Net_Tie/i.test(p.lib)) && p.pads.some((q) => anyGnd(q.net))).flatMap((p) => p.pads.map((q) => q.net)).filter((n) => n && !/^unconnected-/i.test(n)));
  const zero = returns(b);
  const gndCaps = b.parts.filter((p) => isCap(p) && two(p) && p.pads.some((q) => zero.has(q.net) || tied.has(q.net)));
  const capsOn = (net: string, min = 0) => gndCaps.filter((c) => c.pads.some((q) => q.net === net) && (farads(c.value) ?? 1e-6) >= min);
  const nearest = (net: string, pins: Pad[], min = 0, zeros?: Set<string>) => {
    let d = Infinity, ref = '';
    const more = zeros?.size ? b.parts.filter((c) => isCap(c) && two(c) && !gndCaps.includes(c) && c.pads.some((q) => q.net === net) && c.pads.some((q) => q.net !== net && zeros.has(q.net)) && (farads(c.value) ?? 1e-6) >= min) : [];
    for (const c of [...capsOn(net, min), ...more]) for (const q of c.pads.filter((x) => x.net === net)) for (const p of pins) if (dist(p.at, q.at) < d) { d = dist(p.at, q.at); ref = c.ref; }
    return { d, ref };
  };
  const inds = b.parts.filter((p) => /^L\d+/.test(p.ref) && two(p));
  // Every regulator output on the board (an inductor's rail side): never another converter's input pin.
  const outputs = new Set(inds.flatMap((L) => L.pads.filter((q) => q.net && isPower(base(q.net))).map((q) => q.net)));
  const seen = new Set<string>();
  for (const ic of b.parts.filter((p) => /^(U|IC|PS|VR|Q)\d+/.test(p.ref) && p.pads.length >= 5 && p.pads.length <= 60)) {
    for (const L of inds) {
      const [a, c] = L.pads.filter((q) => q.net);
      for (const [sw, o] of [[a, c], [c, a]]) {
        if (isPower(base(sw.net)) || GND.test(base(sw.net)) || !isPower(base(o.net))) continue;
        // A ferrite bead feeding a filtered supply looks the same, but its chip side carries a capacitor to
        // ground; a switch node carries none (its bootstrap capacitor goes to the BOOT pin).
        if (/BEAD|BLM|FERRITE|^FB|\d+R@|OHM@|Ω@/i.test(`${L.value} ${L.lib}`) || capsOn(sw.net, 1e-9).length) continue;
        const swPins = ic.pads.filter((q) => q.net === sw.net);
        if (!swPins.length || seen.has(`${ic.ref}|${L.ref}`)) continue;
        // A radio's antenna feed through its bias inductor (a GNSS module's VCC_RF to RF_IN) is no converter.
        if (swPins.every((q) => pinNames(q).some((t) => /(^|_)(RF|ANT|LNA)(_|\d|$)|^RF/.test(t)))) continue;
        // An inductor after an eFuse's or a load switch's output is a filter too.
        if (LOAD_SWITCH.test(ic.value)) continue;
        // A filter inductor before an input pin (a TPS2116's VIN1): no converter switches there.
        if (swPins.some((q) => pinNames(q).some((t) => /^(P?VIN|VCC|VDD|VBUS)\d*$/.test(t)))) continue;
        seen.add(`${ic.ref}|${L.ref}`);
        const name = `${ic.ref} (${ic.value})`;
        // The input: a pin net, not the switch node, the output or ground, carrying 1 µF or more to ground.
        // A supply by its name, and the one with the most capacitance when a chip has several (a power-bank
        // chip's VOUT pins are outputs).
        const supply = (n: string) => isPower(base(n)) || /VIN|VBUS|VBAT|VSYS|PVIN|VCC|VDD|\d+V\d*|^\+/i.test(base(n));
        const tot = (n: string) => capsOn(n, 1e-6).reduce((x, c) => x + (farads(c.value) ?? 1e-6), 0);
        // A charger's battery and system pins (BAT, SYS) are its outputs when it has a VBUS or VIN pin.
        const charger = ic.pads.some((q) => pinNames(q).some((t) => /^(V?BUS|PMID|VAC|P?VIN)$/.test(t))) && ic.pads.some((q) => pinNames(q).some((t) => /^V?BATT?$/.test(t)));
        const battery = (n: string) => charger && ic.pads.filter((q) => q.net === n).every((q) => pinNames(q).some((t) => /^V?(BATT?|SYS)$/.test(t)));
        // A rail the chip itself makes, by its pins' names: a PMIC's load switch or LDO (LSOUT1, VOUT2, LDO1), or the
        // rail one of its bucks senses (BUCK6FB).
        // Nordic's nPM1300 takes its supply on VBUS, VBAT and VSYS; its other rails are what it makes.
        const makes = (n: string) => (/^nPM1\d00/i.test(ic.value) && !/VBUS|VBAT|VSYS|PVDD|USB/i.test(base(n))) || ic.pads.filter((q) => q.net === n).every((q) => /^(P?V?OUT|LS\d?_?OUT|LDO|VLDO|VSYS_?OUT|SW_?OUT|BUCK\d*_?(FB|OUT)|V?FB|R_?SNS)/.test(pinNames(q)[0] ?? ''));
        // Power-bank chips (IP5306) boost the cell to 5 V and charge it through the same inductor: their 5 V pin is an output.
        // An AXP PMIC runs from its own IPSOUT, and its battery and output pins are no buck's input either.
        const own = /^(IP5\d{3}|AXP\d)/i.test(ic.value);
        // A VCC or VDD pin beside a VIN pin is the output of the regulator inside, for the chip's own gate drivers.
        const fedAt = ic.pads.filter((q) => q.net && pinNames(q).some((t) => /^(P?VIN|IN)\d*$/.test(t))).map((q) => q.net);
        const inner = (n: string) => fedAt.length > 0 && !fedAt.includes(n) && ic.pads.filter((q) => q.net === n).every((q) => /^(VCC|VDD|INTVCC|VDRV|PVCC|DRVCC|BIAS)$/.test(pinNames(q)[0] ?? ''));
        const vin = own ? [] : [...new Set(ic.pads.map((q) => q.net))].filter((n) => n && n !== sw.net && n !== o.net && !outputs.has(n) && !GND.test(base(n)) && supply(n) && !/OUT|EN$|ENABLE|PG$|PGOOD/i.test(base(n)) && !makes(n) && !battery(n) && !inner(n) && capsOn(n, 1e-6).length).sort((x, y) => tot(y) - tot(x)).slice(0, 1);
        // A controller's own VIN pin may sit behind a small resistor with 100 nF: the converter's input is the net on the high-side transistor.
        if (!vin.length && !own) vin.push(...b.parts.filter((p) => p !== ic && /^(Q|T|M)\d/.test(p.ref) && p.pads.some((q) => q.net === sw.net)).flatMap((p) => p.pads.map((q) => q.net)).filter((n) => n && n !== sw.net && n !== o.net && !GND.test(base(n)) && capsOn(n, 1e-6).length).slice(0, 1));
        // No supply pin with 1 µF on it: the input pin itself (VIN, PVIN, IN, or typed power_in), bare.
        if (!vin.length && !own) {
          const inPin = ic.pads.find((q) => q.net && q.net !== sw.net && q.net !== o.net && !GND.test(base(q.net)) && !inner(q.net) && supply(q.net) && (/^(P?VIN|IN|VCC|VDD|PVDD|VS)\d*$/i.test(q.fn ?? '') || (q.type === 'power_in' && !outputs.has(q.net))) && !/EN|FB|BST|BOOT/i.test(q.fn ?? ''));
          if (inPin && !capsOn(inPin.net, 1e-6).length) {
            const small = capsOn(inPin.net).length;
            // One just behind the input's transistor (a reverse-battery P-FET) still feeds the converter, from farther away.
            const behind = b.parts.find((p) => /^Q\d/.test(p.ref) && p.pads.some((q) => q.net === inPin.net) && p.pads.some((q) => q.net && q.net !== inPin.net && !GND.test(base(q.net)) && capsOn(q.net, 1e-6).length));
            out.push({ rule: 'power', severity: small || behind ? 'warn' : 'fail', title: `${name}: no input capacitor on ${base(inPin.net)}`, detail: `${behind ? `The nearest bulk capacitor sits behind ${behind.ref}, not on ${base(inPin.net)}` : small ? `Only capacitors under 1 µF sit on ${base(inPin.net)}` : `No capacitor sits on ${base(inPin.net)}`}, the input of ${ic.ref}${inPin.fn ? ` (${inPin.fn})` : ''}. A buck converter draws its input current in pulses as fast as it switches: without a few µF of ceramic right at the pin, the input rings and dips with every edge, the chip can reset or fail to regulate, and the board radiates. The datasheet gives the value (typically 10 µF, plus 100 nF at the pin).`, nets: [inPin.net], at: inPin.at });
          }
        }
        // A converter brick or SIP module (a TRACO TMR) has its switch and its input capacitor inside.
        const brick = /^Converter_(DC|AC)/i.test(ic.lib) || /^(TMR|TMA|TEN|TSR|TBA|RO[ES]|MEE|NME|IA|IB)[-_ ]?\d/i.test(ic.value);
        for (const n of brick ? [] : vin) {
          // The current is switched by the transistor between the input and the switch node: outside a controller, that is where
          // the capacitor belongs, not at the controller's own supply pin. One with five pads or more is judged as a part of its own.
          const high = b.parts.filter((p) => p !== ic && /^(Q|T|M)\d/.test(p.ref) && p.pads.some((q) => q.net === sw.net) && p.pads.some((q) => q.net === n));
          if (high.some((p) => p.pads.length >= 5)) continue;
          const at = high[0] ?? ic, name = `${at.ref} (${at.value})`;
          const near = nearest(n, at.pads.filter((q) => q.net === n), 1e-7);
          if (near.d > 5) out.push({ rule: 'power', severity: near.d > 10 ? 'fail' : 'warn', title: `${name}: input capacitor ${near.ref} ${near.d.toFixed(1)} mm from its ${base(n)} pin`, detail: `A buck converter's input capacitor carries the switched current: every cycle the current jumps between the capacitor and the chip, through the input pin and back through ground. ${near.d.toFixed(1)} mm of trace in that loop adds inductance that rings at each edge and radiates. Put a ceramic capacitor (100 nF to 10 µF) right at the ${base(n)} pin, its ground pad straight to the chip's ground with vias (TI SLVA638).`, nets: [n], at: at.pads.find((q) => q.net === n)!.at });
        }
        // Copper to copper, and from the transistor that switches when the chip is a controller: an LM2596's tab
        // package and a 12 mm inductor are 10 mm apart from centre to centre with nothing between them.
        const drive = [...swPins, ...b.parts.filter((p) => p !== ic && /^Q\d/.test(p.ref)).flatMap((p) => p.pads.filter((q) => q.net === sw.net))];
        const dL = Math.min(...drive.map((q) => padGap(q, sw)));
        if (dL > 6) out.push({ rule: 'power', severity: dL > 10 ? 'warn' : 'info', title: `${name}: inductor ${L.ref} ${dL.toFixed(1)} mm from the switch pin`, detail: `The switch node (${base(sw.net)}) swings the full input voltage at every edge: the longer the copper between the switch pin and the inductor, the more it radiates and couples into nearby traces. Put ${L.ref} right next to the switch pin and keep the switch node short and small.`, nets: [sw.net], at: swPins[0].at });
        // Feedback: a pin net on a divider from the output to ground, or named FB. Its traces should keep
        // away from the switch node and from under the inductor.
        const rs = b.parts.filter((p) => /^R\d+/.test(p.ref) && two(p));
        // A rail or ground is no feedback node, whatever resistors hang on it, nor is the FB pin of a fixed 5 V part, which sits on the output.
        const fb = [...new Set(ic.pads.map((q) => q.net))].filter((n) => n && !zero.has(n) && n !== o.net && (railVolts(n) === null || /(^|_)V?FB(_|\d|$)/i.test(base(n))) && (/(^|_)V?FB\d?$/i.test(base(n)) || (rs.some((r) => r.pads.some((q) => q.net === n) && r.pads.some((q) => q.net === o.net)) && rs.some((r) => r.pads.some((q) => q.net === n) && r.pads.some((q) => GND.test(base(q.net)))))));
        const swCu = [...b.tracks.filter((t) => t.net === sw.net).map((t) => ({ a: t.a, b: t.b, w: t.w, layer: t.layer })), ...b.parts.flatMap((p) => p.pads.filter((q) => q.net === sw.net).map((q) => ({ a: q.at, b: q.at, w: Math.max(q.w, q.h), layer: q.layers.find((l) => b.copper.includes(l)) ?? (p.side === 'F' ? b.copper[0] : b.copper[b.copper.length - 1]) })))];
        // Next to the chip the feedback and switch pins sit a pin pitch apart by design: only the route
        // beyond 1.5 mm of the chip's pads counts.
        const icPads = ic.pads.map((q) => q.at);
        const clear = (q: Pt) => icPads.every((x) => dist(x, q) > 1.5);
        for (const n of fb) {
          let worst = Infinity;
          for (const t of b.tracks.filter((x) => x.net === n)) {
            const len = dist(t.a, t.b), k = Math.max(1, Math.ceil(len / 0.25));
            for (let i = 0; i <= k; i++) {
              const q = { x: t.a.x + ((t.b.x - t.a.x) * i) / k, y: t.a.y + ((t.b.y - t.a.y) * i) / k };
              if (!clear(q)) continue;
              for (const s2 of swCu) if (s2.layer === t.layer || s2.layer === '*.Cu') worst = Math.min(worst, segDist(q, s2.a, s2.b) - s2.w / 2 - t.w / 2);
            }
          }
          if (worst < 0.5) out.push({ rule: 'power', severity: 'warn', title: `${name}: feedback trace ${worst < 0.2 ? 'right beside' : `${Math.max(worst, 0).toFixed(1)} mm from`} the switch node`, detail: `${base(n)} sets the output voltage from a high-impedance divider: running next to the switch node (${base(sw.net)}), it picks up the switching edges, and the output jitters or the converter misregulates. Route the feedback trace away from the switch node and the inductor, from the output capacitor's side, on a layer shielded by ground.`, nets: [n, sw.net], at: ic.pads.find((q) => q.net === n)?.at });
        }
      }
    }
  }
  // LDOs: a capacitor of 1 µF or more within 10 mm on each of the power nets at their pins.
  for (const ic of b.parts.filter((p) => /^(U|IC|VR)\d+/.test(p.ref) && LDO.test(p.value) && p.pads.length >= 3 && p.pads.length <= 12)) {
    // The power nets by name, or by the pin they sit on (IN, VOUT) when KiCad named the net after it: Net-(U6-OUT).
    const powerPin = (q: Pad) => pinNames(q).some((t) => /^(V?IN|V?OUT|VO|VI)$/.test(t));
    const nets = [...new Set(ic.pads.filter((q) => q.net && !/^unconnected-/i.test(q.net) && (isPower(base(q.net)) || /VBUS|VIN|VOUT|VBAT|VSYS|^\+/i.test(base(q.net)) || powerPin(q))).map((q) => q.net))].filter((n) => !GND.test(base(n)) && !/EN$|ENABLE|_EN\d?$|PG$|PGOOD|NR$|BYP/i.test(base(n)));
    // A capacitor just past a 0 Ω link or a bridged solder jumper at the pin counts as at the pin.
    const linked = (n: string) => [n, ...b.parts.filter((p) => two(p) && p.pads.some((q) => q.net === n) && ((/^R\d/.test(p.ref) && ohms(p.value) === 0) || (/^(JP|SJ)\d/i.test(p.ref) && /Bridged|Closed|SHORT/i.test(`${p.value} ${p.lib}`)))).flatMap((p) => p.pads.find((q) => q.net && q.net !== n)?.net ?? [])];
    // The 78xx and 79xx families (and the LM340) ask only for 0.33 µF at the input and 0.1 µF at the output (ST's
    // L78 datasheet), and TI's LM78xx/LM340 datasheet needs the input one only when the supply's filter is more than
    // 6 inches (152 mm) away, and the output one not at all for stability.
    const old78 = /^(L|LM|MC|UA|KA|NJM|CJ)?7[89](M|L)?\d{2}|^LM340/i.test(ic.value);
    // An LM317 asks for 0.1 µF at its input and none at its output (TI's datasheet); ST's LD1117 for 0.1 µF at its input.
    const adj = /^LM3(17|37|38|50)/i.test(ic.value);
    const min = old78 ? 9e-8 : 4.7e-7;
    // The output pin: by its name or type, or pad 5 of an LP5907 in SOT-23-5 without pin names.
    const isOut = (q: Pad) => q.type === 'power_out' || pinNames(q).some((t) => /^(V?OUT|VO)$/.test(t)) || (!q.fn && /LP5907/i.test(ic.value) && q.num === '5');
    // Its own zero: the net on its ground pin, whatever it is called, or the one an adjustable part's divider goes down to.
    const adjNet = ic.pads.find((q) => q.net && pinNames(q).some((t) => /^V?ADJ$/.test(t)))?.net, outNet = ic.pads.find((q) => q.net && isOut(q))?.net;
    const own = new Set([...ic.pads.filter((q) => q.net && pinNames(q).some((t) => /^[AP]?GND$|^VSS$|^COM$/.test(t))).map((q) => q.net), ...(adjNet ? b.parts.filter((p) => /^R\d/.test(p.ref) && two(p) && p.pads.some((q) => q.net === adjNet)).flatMap((p) => p.pads.map((q) => q.net)).filter((n) => n && n !== adjNet && n !== outNet) : [])]);
    for (const n of nets) {
      const pins = ic.pads.filter((q) => q.net === n);
      const output = pins.some(isOut);
      if ((old78 || adj) && output) continue;
      const least = !output && (adj || /^LD1117/i.test(ic.value)) ? 9e-8 : min;
      // TI's LP5907 is stable with its output capacitor up to 10 cm away; its input one has to be within 1 cm.
      const far = old78 ? 152 : output && /LP5907/i.test(ic.value) ? 100 : 10;
      const near = [...linked(n), ...(output ? pastSwitch(b, ic, n) : [])].map((m) => nearest(m, pins, least, own)).reduce((a, x) => (x.d < a.d ? x : a));
      if (near.d > far) out.push({ rule: 'power', severity: 'warn', title: `${ic.ref} (${ic.value}): ${isFinite(near.d) ? `nearest capacitor on ${base(n)} ${near.d.toFixed(1)} mm away` : `no capacitor on ${base(n)}`}`, detail: `An LDO needs a capacitor at its input and one at its output, close to the pins: most are only stable with a minimum output capacitance (often 1 µF or more, some 10 µF; the AMS1117 asks for 22 µF on its output), and the input capacitor holds the supply up through load steps. ${isFinite(near.d) ? `${near.ref} is ${near.d.toFixed(1)} mm from the ${base(n)} pin` : `${base(n)} has no capacitor of ${least < 4e-7 ? '0.1' : '0.47'} µF or more to ground`}: check the datasheet's minimum and put it right at the pin.`, nets: [n], at: ic.pads.find((q) => q.net === n)!.at });
    }
  }
  return out;
}

/**
 * The BOOT0 pin number of an STM32 in a leaded or QFN package, from its part number (family, then the pin-count
 * letter: F 20, K 32, C 48, R 64, V 100, Z 144) and the ST datasheet pinouts. Only where the footprint has that
 * many numbered pins; G0, C0, U5 and the like, whose BOOT0 shares a debug pin, are left out.
 */
function boot0Pad(ic: Part): string | null {
  const m = /STM32([FLG])(\d)\d{2}([FKCRVZ])/i.exec(ic.value);
  if (!m) return null;
  const fam = (m[1] + m[2]).toUpperCase(), pins = ({ F: 20, K: 32, C: 48, R: 64, V: 100, Z: 144 } as Record<string, number>)[m[3].toUpperCase()];
  const table: Record<number, [string, string[]]> = {
    20: ['1', ['F0']], 32: ['31', ['F0', 'F3', 'L0', 'L4']], 48: ['44', ['F0', 'F1', 'F3', 'F4', 'L0', 'L1', 'L4']],
    64: ['60', ['F0', 'F1', 'F2', 'F3', 'F4', 'F7', 'L0', 'L1', 'L4']], 100: ['94', ['F0', 'F1', 'F2', 'F3', 'F4', 'F7', 'L1', 'L4']], 144: ['138', ['F1', 'F2', 'F4', 'F7']],
  };
  const t = table[pins];
  if (!t || !t[1].includes(fam)) return null;
  const nums = ic.pads.map((q) => q.num).filter((n) => /^\d+$/.test(n)).map(Number);
  if (!nums.length || Math.max(...nums.filter((n) => n <= pins)) !== pins || nums.some((n) => n > pins + 1)) return null;
  // With pin names, the table's pin must be one that can be BOOT0 (named so, or PB8 or PH3 that share it).
  const q = ic.pads.find((x) => x.num === t[0]);
  if (!q) return null;
  const nm = pinName(q);
  return !nm || /BOOT0|^PB8|^PH3/.test(nm) ? t[0] : null;
}

/** A pin's name without the pin number some imported symbols append ("BOOT0_44" → "BOOT0"). */
/** Reset supervisors: three or four pins, one of them the reset they hold low. */
const SUPERVISOR = /^(APX8|MAX8[01]|MAX63|TPS38|TPS37|TLV8[01]|MCP1[0-3]\d|LM8[01]\d|ADM8|STM8[01]\d|NCP30|NCP80|BD4[89]|BU4|KIA70|XC61|TCM8|CAT8|IMP8|SGM8[01]\d|V?MN13|CN8)/i;
/** A supply pin its datasheet lets stay open: a cellular module's USB sense, and the raw input of a breakout fed on its 3.3 V pin. */
const optional = (ic: Part, name: string) => (/^VCC$/.test(name) && /^NT3H\d/i.test(ic.value) && ic.pads.filter((q) => /^(SCL|SDA)$/.test(pinName(q))).every((q) => !q.net || /^unconnected-/i.test(q.net))) || (/^(USB_?)?VBUS$/.test(name) && /^(BG|EG|EC|BC|RG|RM|EM)\d{2}|^SIM\d{3}|SARA|LARA|^A76\d\d/i.test(ic.value))
  || (/^(VCC|VIN|5V|RAW)$/.test(name) && ic.pads.length <= 12 && !/^(U|IC)?.*(LDO|BUCK|1117)/i.test(ic.value) && ic.pads.some((q) => /^(3V3|3\.3V|3V|3VO)$/.test(pinName(q)) && !!q.net && !/^unconnected-/i.test(q.net)));
const pinName = (q: Pad) => { const n = (q.fn ?? '').toUpperCase(); return /^VCAP_\d$/.test(n) ? n : n.replace(/_\d+$/, ''); };

/**
 * Microcontroller pins that stop a first board booting: power pins left open, an STM32's BOOT0 floating
 * or its VCAP pins without their capacitor, an ESP32's EN pin without the RC delay Espressif asks for,
 * and the 1.5 kΩ pull-up an STM32F103's USB needs on D+, which the chip does not have inside. Read from
 * the pin names KiCad 6 and later write into the board file.
 */
export function mcuPins(b: Board): Finding[] {
  const out: Finding[] = [];
  const two = (p: Part) => p.pads.filter((q) => q.net).length === 2;
  // KiCad 5 puts a pin with a no-connect flag alone on a net of its own, named after the pad.
  const count = new Map<string, number>();
  for (const p of b.parts) for (const q of p.pads) if (q.net) count.set(q.net, (count.get(q.net) ?? 0) + 1);
  const open = (n: string) => !n || /^unconnected-/i.test(n);
  // On a KiCad 5 board that pin was flagged no-connect on purpose (KiCad 6 and later mark it in the pin type).
  const flagged = (n: string) => /^Net-\(.*-Pad[^)]*\)$/i.test(n) && count.get(n) === 1;
  const res = b.parts.filter((p) => two(p) && isRes(p));
  const caps = b.parts.filter((p) => /^C\d+/.test(p.ref) && two(p));
  const other = (p: Part, n: string) => p.pads.find((q) => q.net && q.net !== n)?.net ?? '';
  const zeroNets = returns(b);
  const toGnd = (n: string, list: Part[]) => list.filter((p) => p.pads.some((q) => q.net === n) && zeroNets.has(other(p, n)));
  const toRail = (n: string, list: Part[]) => list.filter((p) => p.pads.some((q) => q.net === n) && isPower(base(other(p, n))));
  // Power pins with nothing on them (connectors, test points and mounting pads aside).
  // Dev boards and modules soldered on (a Pi Pico, a Pro Micro) are left out: their optional supply pins
  // (ADC_VREF, 3V3_EN, VBUS) are often left open on purpose.
  const MODULE = /RPI_PICO|(^|[^A-Z])PICO([^A-Z]|$)|PRO_?MICRO|ELITE-?C|NICE.?NANO|NODEMCU|DEVKIT|ZERO|XIAO|TTGO|LILYGO|WEMOS|D1.?MINI|ARDUINO|TEENSY|FEATHER|QT.?PY|KB2040|BLACK.?PILL|BLUE.?PILL|BREAKOUT|XAIO|MODULE|WROOM|WROVER|MINI-1|COMPUTE|CM[345]|SOM|SUPER_?-?MINI|ESP32-?CAM|NUCLEO|MORPHO/i;
  // A board with no connector, battery or regulator output is a fragment (a test, a module): nothing to feed from.
  const fedAtAll = b.parts.some((p) => /^(J|P|CN|BT|PS|USB)\d/i.test(p.ref) || p.pads.some((q) => q.type === 'power_out' && (railVolts(q.net) ?? 0) > 0));
  // A part with no net on any pad was placed but never wired (not yet updated from the schematic): DRC's parity check covers it,
  // and one with every pin open is told as a whole ("not connected, no pin has a net").
  // The footprint's own name, not its library's: a project library named CM5CarrierV2 says nothing about each part.
  for (const ic of b.parts.filter((p) => /^(U|IC)\d+/.test(p.ref) && !MODULE.test(ident(p)) && !espBoard(p) && (p.pads.some((q) => !open(q.net)) || (p.pads.some((q) => q.net) && (CONNECTOR(p) || p.pads.length > 64))))) {
    // KiCad 6 and later type the pins; a KiCad 5 file has only their names, so a supply pin is known by name.
    // Symbols often type supply and ground pins passive (a TPD8S009's GND, an HD3SS3220's VCC33): those count by name.
    const SUPPLY_NAME = /^(A|D|P|IO)?V(CC|DD)(A|IO|Q|CORE|INT|AUX|PLL)?\d*$|^VBAT$|^VDDA$|^VREF\+?$|^(A|D|P)?GND[AD]?\d*$|^VSS[AD]?\d*$/;
    // A VREF with no type may be an output (a current sensor's, a CAN transceiver's).
    // A ground pin marked "no connect" counts when it has no other: a fed chip without a return does not run, whatever the mark says.
    const zeroPin = (q: Pad) => /^[ADPS]?GND|^VSS/.test(pinName(q));
    const noReturn = ic.pads.some((q) => /^power_in/.test(q.type ?? '') && !zeroPin(q) && !open(q.net)) && ic.pads.filter(zeroPin).every((q) => open(q.net)) && !ic.pads.some((q) => !open(q.net) && GND.test(base(q.net)));
    const supply = (q: Pad) => q.type === 'power_in' || (noReturn && q.type === 'power_in+no_connect' && zeroPin(q)) || ((!q.type || q.type === 'passive') && SUPPLY_NAME.test(pinName(q)) && (!!q.type || pinName(q) !== 'VREF'));
    // A symbol without pin names still says the pin's name on the net KiCad gives an open pin: unconnected-(U3-VBUS-Pad8).
    const openName = (q: Pad) => pinName(q) || (q.net.match(/^unconnected-\([^-]+-(.+)-Pad[^)]*\)$/i)?.[1] ?? '').toUpperCase();
    // A backup supply (u-blox V_BCKP) is optional: its datasheet says to leave it open when no battery is fitted.
    // A cellular module's VDD_EXT (SIM7022, BG95) is its 1.8 V output for level shifters: open when nothing uses it.
    // A GNSS module's VDD_RF (Quectel L76, LC76G) is an output that feeds an active antenna or LNA, often typed power_in.
    // An FPGA's transceiver supplies, when none of its transceivers is used: AMD's guide puts them on ground (UG482, table 5-4,
    // for the Artix-7), so open ones are worth a look and are no missing supply.
    const idle = ic.pads.filter((q) => /^MGT/.test(openName(q))).every((q) => open(q.net));
    const bad = ic.pads.filter((q, i) => ic.pads.findIndex((x) => x.num === q.num && x.fn === q.fn && open(x.net)) === i && !(idle && /^MGT/.test(openName(q))) && !(/^VREF$|^V_?SPLIT$|^SPLIT$/.test(openName(q)) && /TJA1\d{3}|PCA82C25|MCP25[56]\d|SN65HVD|TCAN\d|MAX305\d|ISO1050|ATA656\d|AMIS-?42/i.test(ic.value)) && supply(q) && open(q.net) && !flagged(q.net) && !/^NC$|^DNC$|^N\.?C\.?$|^VPP_FAST$|^V_?BCKP$|^V?_?BACK_?UP$|^VBAK$|^V(DD|CC)_?RF$|^V?DD_EXT$|^V_?ANT$|^ANT_?(PWR|VCC|VDD)$|^P\d\.\d{1,2}$|^P[A-K]\d{1,2}$|^(GPIO|IO)\d+$/i.test(openName(q)) && !optional(ic, openName(q)));
    const mgt = idle ? [...new Set(ic.pads.filter((q) => q.type === 'power_in' && open(q.net) && !flagged(q.net) && /^MGT/.test(openName(q))).map((q) => q.num))] : [];
    if (mgt.length && ic.pads.some((q) => !open(q.net))) out.push({ rule: 'mcu', severity: 'warn', title: `${ic.ref} (${ic.value}): unused transceiver supplies left open`, detail: `None of the transceivers of ${ic.ref} is used, and ${mgt.length} of its MGT supply pins are on no net. AMD's guide connects MGTAVCC and MGTAVTT to ground when a whole power supply group is unused (UG482, table 5-4, for the Artix-7).`, nets: [], at: ic.pads.find((q) => q.num === mgt[0])!.at });
    // A supply pin on a net no other part is on: the rail's label is spelled another way (+3.3V for +3V3), or
    // the wire never reached it, so the pin is powered by nothing. Output pins of the chip on the same net
    // (a regulator's own VOUT, an internal LDO pin) count as a source.
    // A dev board's other supply pin (V+, 5V beside a fed 3V3) and a cellular module's VDD_EXT and AVDD are outputs.
    const gives = (q: Pad) => devkitPins(ic) || /^V?DD_EXT$/.test(pinName(q)) || (/^AVDD$/.test(pinName(q)) && ic.pads.some((x) => /^V?DD_EXT$/.test(pinName(x))));
    const stranded = !fedAtAll ? [] : ic.pads.filter((q) => q.type === 'power_in' && !gives(q) && !open(q.net) && !flagged(q.net) && !GND.test(base(q.net))
      && !b.parts.some((p) => p !== ic && p.pads.some((x) => x.net === q.net))
      && !ic.pads.some((x) => x.net === q.net && x.type && x.type !== 'power_in' && x.type !== 'passive')
      // An e-paper panel's BORDER takes a waveform voltage or stays open, by the panel; it is no supply.
      && !/^BORDER$/i.test(pinName(q))
      // A power module's SW pin is a test point: its inductor is inside.
      && !/^(SW|LX)\d?$/i.test(pinName(q))
      // A port pin typed as a supply on purpose (an STM32G4's PC13, which its symbol draws with VBAT) feeds nothing.
      && !/^P[A-K]\d{1,2}$/i.test(pinName(q))
      && !b.zones.some((z) => z.net === q.net));
    if (stranded.length) {
      const nets = [...new Set(stranded.map((q) => q.net))];
      const near = (n: string) => { const v = railVolts(n); return v ? b.nets.filter((m) => m !== n && railVolts(m) === v && b.parts.some((p) => p.pads.some((x) => x.net === m))).map(base) : []; };
      const alike = [...new Set(nets.flatMap(near))];
      out.push({ rule: 'mcu', severity: 'fail', title: `${ic.ref} (${ic.value}): ${nets.map(base).join(', ')} ${nets.length === 1 ? 'reaches' : 'reach'} no other part`, detail: `${[...new Set(stranded.map((q) => pinName(q) || q.num))].slice(0, 6).join(', ')} on ${ic.ref} ${stranded.length === 1 ? 'is a power pin' : 'are power pins'} on ${nets.map(base).join(', ')}, which no regulator, connector or capacitor is on, so nothing feeds ${stranded.length === 1 ? 'it' : 'them'}.${alike.length ? ` The board has ${alike.slice(0, 3).join(', ')} at the same voltage: if that is the rail meant, the label is spelled differently and the two are not connected.` : ' Usually a net label spelled differently from the rail it means.'}`, nets, at: stranded[0].at });
    }
    // A dev board on its header pins (5 V and 3.3 V both, in drilled holes): fed on one supply pin, the others are its outputs.
    if (devkitPins(ic) && ic.pads.filter((q) => q.drill).length > ic.pads.length / 2 && ic.pads.some((q) => supply(q) && !zeroPin(q) && !open(q.net)) && !bad.every(zeroPin)) continue;
    if (!bad.length || ic.pads.filter((q) => supply(q)).every((q) => open(q.net)) && ic.pads.filter((q) => supply(q)).length > 8) continue;
    const gndOnly = bad.every((q) => /^(GND|VSS|EP|PAD|AGND|DGND|PGND)/.test(pinName(q)));
    // Every ground pin it has is open: the chip has no return at all.
    const noGround = gndOnly && ic.pads.filter(zeroPin).every((q) => open(q.net)) && !ic.pads.some((q) => !open(q.net) && GND.test(base(q.net)) && /^$|^E?P(AD)?$|^TAB$|GND|VSS|^VEE$|^V-$/.test(pinName(q)));
    const names = [...new Set(bad.map((q) => openName(q) || q.num))];
    // In a file without pin names, nothing says whether an open pin was marked "no connect" on purpose (a second VCC, an
    // unused VBAT, a supply the chip makes itself): certain only when every supply pin the library knows is open.
    // Nor does a pin its symbol gives no name (a driver board's third ground) say what it is for.
    const nameless = bad.every((q) => !openName(q)) && ic.pads.some((q) => supply(q) && !open(q.net));
    const maybe = nameless || !!ic.named && !(ic.named === 'library' && ic.pads.filter((q) => q.type === 'power_in' && !/GND|VSS/i.test(pinName(q))).every((q) => open(q.net)));
    out.push({ rule: 'mcu', severity: (gndOnly && !noGround) || maybe ? 'warn' : 'fail', title: `${ic.ref} (${ic.value}): ${bad.length === 1 ? `power pin ${names[0]} is` : `${bad.length} power pins are`} not connected`, detail: `${names.slice(0, 6).join(', ')}${names.length > 6 ? ' and more' : ''} on ${ic.ref} ${bad.length === 1 ? 'is a power pin' : 'are power pins'} with no net. Every supply and ground pin has to be connected: a chip fed through some of its pins only can run hot, misbehave or not start, and an analog supply pin (VDDA, AVDD) left open stops its ADC or PLL. ERC flags this too; check it was not waived.`, nets: [], at: bad[0].at });
  }
  // Radio modules (an ESP32 WROOM or MINI, a u-blox NINA): the supply pin left open leaves the module dead,
  // and one of its ground pins open is a ground the RF layout counts on. Dev boards (a Pico, a D1 mini) are
  // left out: their spare ground and supply pins are often left open on purpose.
  const RADIO = /WROOM|WROVER|-MINI-\d|ESP32-[A-Z]\d-MINI|ESP-?12|NINA-|ANNA-|BMD-3|MDBT|RAK\d{4}|SARA-|LARA-/i;
  for (const m of b.parts.filter((p) => /^(U|IC|M|MOD)\d+/i.test(p.ref) && RADIO.test(ident(p)) && p.named !== 'nets' && !/DEVKIT|NODEMCU|SUPERMINI/i.test(ident(p)))) {
    const byName = new Map<string, Pad[]>();
    for (const q of m.pads) { const n = pinName(q); if (/^(3V3|3\.3V|VDD|VCC|VDD33|VBAT|GND)$/.test(n)) byName.set(n, [...(byName.get(n) ?? []), q]); }
    for (const [n, qs] of byName) {
      const open_ = qs.filter((q) => open(q.net));
      if (!open_.length) continue;
      const dead = open_.length === qs.length;
      // The ESP32-H2-MINI feeds its VBAT from its 3V3 pin inside, unless a battery is on it.
      if ((n !== 'GND' && !dead) || (n === 'VBAT' && /H2-MINI/i.test(m.value))) continue;
      out.push({ rule: 'mcu', severity: n === 'GND' && !dead ? 'warn' : 'fail', title: `${m.ref} (${m.value}): ${n} pin ${open_[0].num} is not connected`, detail: n === 'GND' ? `${m.ref}'s ground pin ${open_[0].num} has no net${dead ? ', and neither has any other: the module is not grounded at all' : ` while its other ground pins are on ${base(qs.find((q) => !open(q.net))!.net)}`}. A radio module's ground pins are its return and its antenna's ground reference: connect every one to the ground plane, with a via at each.` : `${m.ref}'s ${n} pin has no net: nothing powers the module. Connect it to the 3.3 V rail, with 10 µF and 100 nF beside it.`, nets: [], at: open_[0].at });
    }
  }
  // A dev board soldered on (SuperMini, D1 mini, Pico, XIAO, Pro Micro): powered on one of its supply pins with
  // every ground pin open, it has no return at all.
  for (const m of b.parts.filter((p) => /^(U|IC|M|MOD|A)\d+/i.test(p.ref) && (DEVBOARD.test(ident(p)) || /SUPERMINI|DEVKIT|NODEMCU|D1.?MINI/i.test(ident(p))))) {
    const g = m.pads.filter((q) => /^(GND|G|VSS)$/.test(pinName(q)));
    const fed = m.pads.find((q) => /^(5V|3V3|3\.3V|VIN|VCC|VBUS|VSYS|RAW|VBAT)$/.test(pinName(q)) && !open(q.net));
    if (!g.length || !fed || g.some((q) => !open(q.net))) continue;
    out.push({ rule: 'mcu', severity: 'fail', title: `${m.ref} (${m.value}): GND is not connected`, detail: `${m.ref} takes power on ${pinName(fed)} (${base(fed.net)}), but none of its ground pins has a net: the board has no return and does not run. Connect GND to the ground plane.`, nets: [fed.net], at: g[0].at });
  }
  for (const ic of b.parts.filter((p) => /^(U|IC)\d+/.test(p.ref) && /STM32/i.test(p.value))) {
    const name = `${ic.ref} (${ic.value})`;
    // BOOT0 by the datasheet's pin number, for symbols that name the pin otherwise (PB8 on an STM32F042) or not
    // at all: a net named BOOT0 on another pin, or the BOOT0 pin left open.
    const bp = boot0Pad(ic);
    if (bp && !ic.pads.some((x) => x.num !== bp && /(^|[-/])BOOT0($|[-/])/.test(pinName(x)))) {
      const q0 = ic.pads.find((x) => x.num === bp)!;
      const wrong = ic.pads.find((x) => x.num !== bp && live(x.net) && /(^|[_/])BOOT0$/i.test(base(x.net)) && !/BOOT0|^PB8|^PH3|^PA14/.test(pinName(x)));
      const named = /(^|[-/])BOOT0($|[-/])/.test(pinName(q0));
      // The real pad on a BOOT0 net of its own: the other one is another chip's BOOT0 that this one drives from a GPIO.
      if (wrong && q0.net !== wrong.net && !/(^|[_/])BOOT0$/i.test(base(q0.net))) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: BOOT0 net on pad ${wrong.num}${pinName(wrong) ? ` (${pinName(wrong)})` : ''}, not pad ${bp}`, detail: `On ${ic.value}'s package BOOT0 is pin ${bp} (ST datasheet pinout), but ${base(wrong.net)} goes to pad ${wrong.num}. The real BOOT0 pin is ${open(q0.net) ? 'left open, so it floats and the chip may start in its bootloader' : `on ${base(q0.net)}`}, and the boot jumper or pull-down does nothing. Move ${base(wrong.net)} to pin ${bp}.`, nets: [wrong.net], at: wrong.at });
      else if (!named && open(q0.net) && !wrong) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: BOOT0 (pad ${bp}) is floating`, detail: `On ${ic.value}'s package pin ${bp} is BOOT0 (ST datasheet pinout), and it has no net. Left open it floats, and the chip can start in its built-in bootloader instead of your program at random. Tie it to ground through 10 kΩ (with a button or jumper to 3.3 V if you want to enter the bootloader).`, nets: [], at: q0.at });
    }
    // BOOT0: tied low through a resistor (or straight to ground), or the chip may start in its bootloader.
    for (const q of ic.pads.filter((x) => /(^|[-/])BOOT0($|[-/])/.test(pinName(x)))) {
      // On the STM32G0 and C0 it shares PA14 (SWCLK), which the chip pulls down itself, and the factory setting ignores it.
      if (/PA14/.test(pinName(q)) || /^STM32(G0|C0)/i.test(ic.value)) continue;
      if (open(q.net)) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: BOOT0 is floating`, detail: `BOOT0 picks where the chip boots from at reset: left open, it floats, and the chip can start in its built-in bootloader instead of your program, at random. Tie it to ground through a 10 kΩ resistor (with a button or jumper to 3.3 V if you want to reach the bootloader).`, nets: [], at: q.at });
      else if ((railVolts(q.net) ?? 0) > 1) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: BOOT0 tied to ${base(q.net)}`, detail: `BOOT0 sits straight on ${base(q.net)}: the chip reads it high at every reset and starts its built-in bootloader, never your program. Tie BOOT0 to ground through 10 kΩ, with a button or jumper to 3.3 V to reach the bootloader when you need it.`, nets: [q.net], at: q.at });
      else if (!GND.test(base(q.net)) && !toGnd(q.net, res).length && !switchedLow(b, q.net, ic) && !b.parts.some((p) => /^(U|IC)\d+/.test(p.ref) && p !== ic && p.pads.some((x) => x.net === q.net))) out.push({ rule: 'mcu', severity: 'warn', title: `${name}: BOOT0 has no pull-down`, detail: `BOOT0 (${base(q.net)}) has no resistor to ground. If nothing holds it low (a button or jumper alone does not, when open), it floats and the chip can start in its bootloader. Add 10 kΩ to ground.`, nets: [q.net], at: q.at });
    }
    // VCAP: the core regulator's output, which needs its capacitor (ST asks for 2.2 µF, low ESR).
    // Not on a chip whose DSI is unused: ST has VCAPDSI tied to the VDD12DSI pins then, with no capacitor.
    const noDsi = (q: Pad) => pinName(q) === 'VCAPDSI' && ic.pads.some((x) => x.net === q.net && /^VDD12DSI/.test(pinName(x))) && !ic.pads.some((x) => /^DSI(HOST)?_(CK|D\d)[PN]?/.test(pinName(x)) && !open(x.net) && !GND.test(base(x.net)));
    for (const q of ic.pads.filter((x) => /^VCAP/.test(pinName(x)) && !noDsi(x))) {
      // Ground is what the chip's own VSS pins are on, whatever its name (PGND_IN, R_GND).
      const vss = new Set(ic.pads.filter((x) => /^(VSS|GND)/.test(pinName(x)) && !open(x.net)).map((x) => x.net));
      if (open(q.net) || !(toGnd(q.net, caps).length || caps.some((c) => c.pads.some((x) => x.net === q.net) && vss.has(other(c, q.net))))) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: ${pinName(q)} has no capacitor`, detail: `${pinName(q)} is the output of the chip's internal core regulator. Without its capacitor to ground (ST asks for 2.2 µF ceramic, or 4.7 µF on some parts: see the datasheet) the core supply is unstable and the chip does not run. Put the capacitor right at the pin.`, nets: open(q.net) ? [] : [q.net], at: q.at });
    }
    // NRST: ST recommends 100 nF to ground against noise on the reset line.
    for (const q of ic.pads.filter((x) => /^NRST/.test(pinName(x)))) {
      if (!open(q.net) && !toGnd(q.net, caps).length) out.push({ rule: 'mcu', severity: 'info', title: `${name}: no capacitor on NRST`, detail: `ST recommends 100 nF from NRST to ground, so noise on the reset line cannot reset the chip. Optional, but cheap.`, nets: [q.net], at: q.at });
    }
    // STM32F102/F103 USB: no pull-up on D+ inside the chip; the host needs 1.5 kΩ to 3.3 V to see the device.
    if (/STM32F10[23]/i.test(ic.value)) for (const q of ic.pads.filter((x) => /(^|\/)PA12($|\/)/.test(pinName(x)) && /D\+|DP|USB/i.test(base(x.net)))) {
      // The pull-up may sit either side of a series resistor (22 to 33 Ω) on the way to the connector.
      const nets = new Set([q.net, ...res.filter((r) => r.pads.some((x) => x.net === q.net) && (ohms(r.value) ?? 1e3) <= 100).map((r) => other(r, q.net))]);
      const ups = res.filter((r) => r.pads.some((x) => nets.has(x.net)) && (ohms(r.value) ?? 0) > 100 && !GND.test(base(r.pads.find((x) => !nets.has(x.net))?.net ?? '')));
      // A line that goes to a test point and no further is no port.
      const ends = b.parts.filter((p) => p !== ic && !res.includes(p) && p.pads.some((x) => nets.has(x.net)));
      if (ends.length && ends.every((p) => /^TP\d/i.test(p.ref) || /TestPoint/i.test(p.lib))) continue;
      const v = ups.map((r) => ohms(r.value) ?? 0);
      if (!ups.length) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: no pull-up on USB D+`, detail: `The STM32F103 has no pull-up on D+ inside: the host only sees a full-speed device when D+ is pulled to 3.3 V through 1.5 kΩ. Without it the board never enumerates. Add 1.5 kΩ from D+ to 3.3 V (or to a GPIO, to control connection).`, nets: [q.net], at: q.at });
      else if (v.every((x) => x < 1.2e3 || x > 1.8e3)) out.push({ rule: 'mcu', severity: 'warn', title: `${name}: D+ pull-up is ${fmt(v[0])}, not 1.5 kΩ`, detail: `USB asks for 1.5 kΩ on D+ (the "Blue Pill" boards shipped with 10 kΩ, and some hosts then fail to see the device). ${ups[0].ref} is ${ups[0].value}: change it to 1.5 kΩ.`, nets: [q.net], at: ups[0].at });
    }
  }
  // ESP32 EN (CHIP_PU): a pull-up and a capacitor to ground, so the chip leaves reset after the supply settles.
  // Dev boards (a XIAO, a QT Py, a Feather) carry their own reset network and may not bring EN out at all.
  // Not a header the dev board plugs into (J2 "ESP32_RIGHT_1x15").
  for (const m of b.parts.filter((p) => !/^(J|P|CN|CON|X|H)\d/i.test(p.ref) && /ESP32|ESP8266|WROOM|WROVER|MINI-1/i.test(`${p.lib} ${p.value}`) && !/NODEMCU|DEVKIT|-?CAM\b|XIAO|QT.?PY|FEATHER|SUPER.?MINI|ZERO|LOLIN|WEMOS|D1.?MINI|T-DISPLAY|TTGO|LILYGO|ESP32-P4-ETH|HUZZAH|BREAKOUT|ESP.?THING/i.test(`${p.lib} ${p.value}`) && !devkitPins(p) && !espBoard(p)
    // Named by its nets alone and with no part number of a bare module (a "~" on an ESP32_v1 footprint), it may be a dev board.
    && !(p.named === 'nets' && !/WROOM|WROVER|-MINI-|ESP-?12|ESP32-(D|PICO|[SCHP]\d)/i.test(p.value)))) {
    for (const q of m.pads.filter((x) => /^(EN|CHIP_PU|CHIP_EN)$/.test(pinName(x)))) {
      const name = `${m.ref} (${m.value})`;
      if (open(q.net)) { out.push({ rule: 'mcu', severity: 'fail', title: `${name}: EN is not connected`, detail: `EN (CHIP_PU) holds the chip in reset while low. Left open it floats and the chip may not start. Pull it to 3.3 V through 10 kΩ with 1 µF to ground (Espressif's reference design).`, nets: [], at: q.at }); continue; }
      // Or tied to the chip's own supply pins, behind a ferrite bead whose net has no name.
      if (isPower(base(q.net)) || m.pads.some((x) => x.net === q.net && /^(3V3|3\.3V|VDD|VCC|VDD33|VDD3P3(_\w+)?)$/i.test(pinName(x)))) continue;
      // Driven by another chip (an FPGA or MCU that resets it, a supervisor): its reset timing is that chip's job.
      const driven = viaSeries(b, q.net);
      if (b.parts.some((p) => p !== m && /^(U|IC)\d/.test(p.ref) && (p.pads.length >= 5 || SUPERVISOR.test(p.value)) && p.pads.some((x) => driven.has(x.net)))) continue;
      const cap = toGnd(q.net, caps).some((c) => (farads(c.value) ?? 1e-6) >= 1e-7), up = toRail(q.net, res).length > 0;
      // No pull-up at all: EN floats, and with its capacitor it sits at 0 V, holding the chip in reset for good.
      // A pull-up to the module's own 3.3 V pin, or to a regulator's output, counts whatever the net is called.
      const own = new Set(m.pads.filter((x) => /^(3V3|3\.3V|VDD|VCC|VDD33|VDD3P3)$/i.test(pinName(x))).map((x) => x.net));
      // So does the line that turns the regulator on: whenever the chip has a supply, that line is high.
      const supplied = (n: string) => own.has(n) || (railVolts(n) ?? 0) >= 2.5 || b.parts.some((p) => p.pads.some((x) => x.net === n && (x.type === 'power_out' || (p !== m && /^(U|IC|PS|VR|REG)\d/.test(p.ref) && p.pads.some((y) => /^V?OUT\d*$/.test(pinName(y))) && /^(EN\d?|CE|ENABLE|SHDN|ON\/OFF)$/.test(pinName(x))))));
      // Or through a small series resistor first (100 Ω to the button node, 10 kΩ from there to 3.3 V).
      const series = res.filter((r) => r.pads.some((x) => x.net === q.net) && (ohms(r.value) ?? 1e9) <= 1e3).map((r) => other(r, q.net));
      const pulled = up || res.some((p) => p.pads.some((x) => x.net === q.net) && supplied(other(p, q.net)))
        || series.some((mid) => res.some((p) => p.pads.some((x) => x.net === mid) && other(p, mid) !== q.net && supplied(other(p, mid))));
      // EN brought out to a connector with no RC parts here: the board it plugs into may hold them. A capacitor
      // here says the reset network was meant to sit on this board, so its pull-up is missing.
      const header = b.parts.find((p) => /^(J|P|CN|X|CON)\d/.test(p.ref) && p.pads.some((x) => x.net === q.net));
      if (!pulled && header && !cap && !res.some((p) => p.pads.some((x) => x.net === q.net))) {
        out.push({ rule: 'mcu', severity: 'info', title: `${name}: EN goes out on ${header.ref} with no pull-up here`, detail: `EN (${base(q.net)}) has no pull-up on this board and runs to ${header.ref}. If the board it plugs into does not pull it to 3.3 V (10 kΩ, with 1 µF to ground), the chip stays in reset or resets at random.`, nets: [q.net], at: q.at });
        continue;
      } else if (!pulled) {
        out.push({ rule: 'mcu', severity: 'fail', title: `${name}: EN has no pull-up`, detail: `Nothing pulls EN (${base(q.net)}) up to 3.3 V${cap ? ': its capacitor holds it at 0 V' : ''}, and Espressif's datasheets say not to leave it floating: the chip stays in reset, or starts and resets at random. Add 10 kΩ from EN to 3.3 V${cap ? '' : ', with 1 µF to ground'}.`, nets: [q.net], at: q.at });
        continue;
      }
      if (!cap) out.push({ rule: 'mcu', severity: 'warn', title: `${name}: no RC delay on EN`, detail: `Espressif's reference design puts 1 µF from EN to ground, with 10 kΩ to 3.3 V: the chip then leaves reset only after the supply has settled. Without it, a slow-rising supply can leave it stuck or booting badly.${pulled ? '' : ' There is no pull-up on EN either.'}`, nets: [q.net], at: q.at });
    }
  }
  return out;
}

/** Parts a programmer, cable or test probe connects to: connectors, headers and test points. */
export const CONNECTOR = (p: Part) => /^(J|P|CN|CON|TP|USB[A-C]?|EXT|UEXT|HDR|JTAG|SWD|PROG)\d/i.test(p.ref) || /^USB[A-C]?$/i.test(p.ref) || /^(J|CN|TP)[_-][A-Z0-9]/i.test(p.ref) || /Connector|TestPoint|Test_?Point|PinHeader|PinSocket|Conn_|Tag-?Connect|TC20[3-5]0|JTAG|SWD|Pogo|HN\dx\d|Header|mikroBUS/i.test(p.lib);
export const USB_UART = /CH34[0-3]|CH910\d|CP210\d|CP2104|FT23[01]X|FT232R|FT2232|FT4232|PL2303|MCP2200|MCP2221/i;
/** Dev boards and modules that carry their own USB and programmer: not bare chips. */
export const DEVBOARD = /XIAO|ESP32(-S\d)?-?CAM|-ZERO|ZERO\b|PICO|SEEED|DEVKIT|SUPERMINI|NODEMCU|PRO.?MICRO|NICE.?NANO|TTGO|-DIP\b|\bDIP\b|FEATHER|ITSYBITSY|QT.?PY|LOLIN|WEMOS|XAIO|NUCLEO|CY8CKIT|LAUNCHXL|-DISC\d?\b|BLACK.?PILL|BLUE.?PILL|PRO.?MINI|DEV.?BO?AO?RD|WAVESHARE.*(TINY|MINI|ONE)|ESP-0[1-9]/i;
/** A chip's identity: its value and footprint name (not the library nickname, which can be a project name). */
export const ident = (p: Part) => `${p.value} ${p.lib.split(':').pop()}`.replace(/_FILLED\b/gi, ''); // KiCad's D_Schottky_Filled is no LED
/** A pin's names: symbols often join alternate functions with a slash (GPIO1/U0TXD/CLK_OUT3). */
export const pinNames = (q: { fn?: string }) => (q.fn ?? '').toUpperCase().replace(/_\{([^}]*)\}/g, '$1').replace(/^NC\((.*)\)$/, '$1').split(/[/,\s]+/).map((t) => (/^VCAP_\d$/.test(t) ? t : t.replace(/_\d+$/, ''))).filter(Boolean);
/** A dev board drawn as one part under its chip's name (an ESP32 DevKitC as "ESP32"): a 5 V input pin beside a 3.3 V one, which no bare chip or module has. */
/** A ground named for its side of an isolator or its half of the board (GND2, GND_R, GND_ISO1) is a ground too. */
const RETURNS = new WeakMap<Board, Set<string>>();
/**
 * The nets a supply's capacitors return to: ground by any name (GND, CAN_GND, GNDo), and a net that three or more
 * capacitors share with supplies on a part of the board with its own zero: a high-side driver's COM, a cell stack's
 * BAT_N, a simulator's 0.
 */
export function returns(b: Board): Set<string> {
  const known = RETURNS.get(b);
  if (known) return known;
  const parts = new Map<string, number>(), shared = new Map<string, number>();
  for (const p of b.parts) {
    const nets = [...new Set(p.pads.map((q) => q.net))].filter((n) => n && !/^unconnected-/i.test(n));
    for (const n of nets) parts.set(n, (parts.get(n) ?? 0) + 1);
    if (/^C\d/.test(p.ref) && nets.length === 2) for (const [n, o] of [nets, [...nets].reverse()]) if (isPower(base(o)) && !isPower(base(n))) shared.set(n, (shared.get(n) ?? 0) + 1);
  }
  const out = new Set(b.nets.filter((n) => anyGnd(n) || pinGnd(n) || ((parts.get(n) ?? 0) >= 8 && (shared.get(n) ?? 0) >= 3)));
  RETURNS.set(b, out);
  return out;
}
export const anyGnd = (n: string) => GND.test(base(n)) || (/^(A|D|P|S|C|I)?GND(_?[A-Z]?\d*|_[A-Z0-9]+)$/i.test(base(n)) && !/SENSE|DET|EN$|SW$/i.test(base(n)));
export const devkitPins = (p: Part) => { const n = p.pads.flatMap((q) => pinNames(q)); return n.some((t) => /^(5V|5V0|\+5V|VIN|VUSB)$/.test(t)) && n.some((t) => /^(3V3|3\.3V|\+3V3)$/.test(t)); };
/**
 * An ESP32 or ESP8266 dev board under its chip's name (ESP32S_38P): it has its own USB socket, for power and for programming.
 * Told by its supply pins, or by every pad being a drilled hole: Espressif's own modules solder flat.
 */
export const espBoard = (p: Part) => (/ESP-?(32|8266)/i.test(ident(p)) && devkitPins(p)) || (/ESP-?32/i.test(ident(p)) && p.pads.length >= 16 && p.pads.every((q) => q.drill));
const pinIs = (q: { fn?: string }, re: RegExp) => pinNames(q).some((t) => re.test(t));
/** A supply by name: USB's VBUS and 3.3V are rails here too, so a pull-up to one is a pull-up. */
export const rail = (n: string) => !!n && !GND.test(base(n)) && !/^(PG|PGOOD|POK)_/i.test(base(n)) && (isPower(base(n)) || /(^|_)(VCC|VDD|VIO|VDDIO|DVDD|AVDD|IOVDD|3V3|1V8|2V5|5V|VREF|VBUS|VUSB)(_|$)|I2C_VCC|^\+?\d{1,2}\.\d{1,2}V$/i.test(base(n)));
/** Resistors by reference, and by a descriptive one with a resistance for a value (R_SCL, 4.7k). */
const isRes = (p: Part) => /^(R|RN|RA|RM|RP)\d/.test(p.ref) || (two(p) && ((/_R\d+$/i.test(p.ref) && ohms(p.value) != null) || (/^R_[A-Z0-9]/i.test(p.ref) && ohms(p.value) != null) || (/^(R|\d)/i.test(p.ref) && /(^|:)R(ES)?_\d{4}/i.test(`${p.lib} ${p.value}`)) || /^R\W/i.test(p.ref)));
const two = (p: Part) => p.pads.filter((q) => q.net).length === 2;
const live = (n: string) => !!n && !/^unconnected-/i.test(n);

/** Nets a signal reaches through series resistors (two signal nets, never a rail or ground): a 22 Ω on a USB line, a 470 Ω on a UART, a 10 kΩ isolating an I2C branch. */
export function viaSeries(b: Board, net: string, max = 1000): Set<string> {
  const out = new Set([net]);
  for (let pass = 0; pass < 2; pass++)
    for (const r of b.parts.filter((p) => /^R\d+/.test(p.ref) && two(p) && (ohms(p.value) ?? 1e9) <= max))
      if (r.pads.some((q) => out.has(q.net)) && r.pads.every((q) => !q.net || (!rail(q.net) && !GND.test(base(q.net))))) for (const q of r.pads) if (q.net) out.add(q.net);
  return out;
}

/** A microcontroller pin that drives a net, straight or through a small resistor, as "U1's GPIO5". */
export function logicPin(b: Board, net: string): string | null {
  // A gate held on a supply is not driven: a pull-up from that supply to some pin does not make it so.
  if ((railVolts(net) ?? 0) > 0 || rail(net)) return null;
  const nets = viaSeries(b, net, 1000);
  for (const p of b.parts) {
    if (!/^(U|IC|M|MOD|A)\d/i.test(p.ref) || p.pads.length < 8) continue;
    const x = p.pads.find((y) => nets.has(y.net) && pinNames(y).some((t) => /^(GPIO|GP|IO|P[A-K]|D|RA|RB|RC|RD|RE)\d{1,2}$|^P\d[._]\d{1,2}$/.test(t)));
    if (x) return `${p.ref}'s ${pinNames(x).find((t) => /\d/.test(t))}`;
  }
  return null;
}

/** Whether a boot pin is held low through a resistor and then a slide switch or a 3-pin jumper with ground on one side, or a second resistor to ground: the usual BOOT0 circuit. */
function switchedLow(b: Board, net: string, ic: Part): boolean {
  // Ground is what the chip's own VSS pins are on, whatever its name (PGND_IN, R_GND).
  const vss = new Set(ic.pads.filter((q) => /^(VSS|GND)/.test(pinNames(q)[0] ?? '') && live(q.net)).map((q) => q.net));
  const ground = (n: string) => anyGnd(n) || vss.has(n);
  const far = (p: Part, n: string) => [...new Set(p.pads.map((q) => q.net))].filter((x) => live(x) && x !== n);
  const on = (n: string) => b.parts.filter((p) => p.pads.some((q) => q.net === n));
  const toGround = (n: string) => on(n).some((r) => /^R/i.test(r.ref) && two(r) && far(r, n).some(ground));
  // A contact that is closed one way or the other: a changeover switch, or a boot jumper on three pins or two rows of three.
  const picks = (p: Part) => !/PUSH|TACT|BUTTON/i.test(ident(p)) && p.pads.length >= 2 && p.pads.length <= 10
    && (/[SD]PDT|JS202011|SLIDE/i.test(ident(p)) || (/^(SW|S)\d/i.test(p.ref) && p.pads.length >= 3) || (/^(J|JP|SJ|P|H|X|BOOT)\d*$/i.test(p.ref) && [3, 6].includes(p.pads.length) && far(p, '').length <= 4));
  const low = (n: string) => toGround(n) || on(n).some((p) => picks(p) && far(p, n).some((x) => ground(x) || (!rail(x) && toGround(x))));
  return low(net) || on(net).filter((r) => /^R/i.test(r.ref) && two(r)).flatMap((r) => far(r, net)).some((n) => !rail(n) && low(n));
}

/**
 * The nets a programming line reaches on its way to a connector: through small series resistors (one drawn without
 * a value too), resistor arrays, solder jumpers and the diode some boards put in a UART line. Never a rail or ground.
 */
function lineNets(b: Board, net: string): Set<string> {
  const out = new Set([net]);
  const signal = (n: string) => live(n) && !rail(n) && !anyGnd(n);
  const small = (v: string) => (ohms(v) ?? (/^R$/i.test(v.trim()) ? 0 : 1e9)) <= 1000;
  for (let pass = 0; pass < 3; pass++) for (const p of b.parts) {
    const pads = p.pads.filter((q) => live(q.net)), nets = [...new Set(pads.map((q) => q.net))];
    if (/^(R|D|JP|SJ|L|FB)[A-Z]*_?\d/i.test(p.ref) && nets.length === 2) {
      if (/^R/i.test(p.ref) && !small(p.value)) continue;
      if (nets.every(signal) && nets.some((n) => out.has(n))) nets.forEach((n) => out.add(n));
    } else if (/^R[A-Z]*\d/i.test(p.ref) && [4, 8, 16].includes(p.pads.length) && small(p.value)) {
      // An array of separate resistors: pin 1 faces the last one, 2 the one before it.
      for (const q of pads) {
        const o = pads.find((x) => Number(x.num) === p.pads.length + 1 - Number(q.num));
        if (o && out.has(q.net) && signal(o.net)) out.add(o.net);
      }
    }
  }
  return out;
}

/** Each ESP32's download pins: native USB D+ and D-, UART0 TX and RX, and the boot pin held low to enter the download mode. */
const ESP: [RegExp, { usb?: [number, number]; uart: [number, number]; boot: number }][] = [
  [/S2|S3(?!\d)/i, { usb: [20, 19], uart: [43, 44], boot: 0 }],
  [/C3/i, { usb: [19, 18], uart: [21, 20], boot: 9 }],
  [/C6(?!\d)/i, { usb: [13, 12], uart: [16, 17], boot: 9 }],
  [/C5/i, { usb: [14, 13], uart: [11, 12], boot: 28 }],
  [/H2/i, { usb: [27, 26], uart: [24, 23], boot: 9 }],
  [/P4/i, { usb: [25, 24], uart: [37, 38], boot: 35 }],
  [/ESP32(?!-?[A-Z]\d)|WROOM-(32|02)|WROVER|ESP8266|ESP8285|ESP-WROOM/i, { uart: [1, 3], boot: 0 }],
];

/**
 * Whether the board can be programmed: an STM32's SWD pins (PA13, PA14), USB or UART bootloader pins
 * reaching a connector, test point or another chip; an RP2040's USB or SWD; an ESP32's native USB, or its
 * UART0 with IO0 for the download mode. A board nobody can flash is a dead board.
 */
export function programming(b: Board): Finding[] {
  const out: Finding[] = [];
  // A symbol may join a port pin's names its own way (PA13_SWDIO, PA14-BOOT0, PA13(JTMS, PA11[PA9]): each part counts.
  // Only after a port pin's own name: GNSS_TXD is another UART, not TXD0.
  const named = (q: Pad, re: RegExp) => pinNames(q).some((t) => re.test(t) || (/^(P[A-K]\d{1,2}|GPIO\d+|IO\d+)[_\-([]/.test(t) && t.split(/[_\-()[\]]+/).some((x) => re.test(x))));
  const reaches = (ic: Part, names: RegExp, ok: (p: Part) => boolean) => ic.pads.some((q) => {
    if (!named(q, names) || !live(q.net)) return false;
    const ns = lineNets(b, q.net);
    return b.parts.some((p) => p !== ic && ok(p) && p.pads.some((x) => ns.has(x.net)));
  });
  const chip = (p: Part) => /^(U|IC)\d/.test(p.ref) && p.pads.length >= 6 && !ESD.test(ident(p));
  // A pin header numbered as a hole (H1) or by its use is one when its pads carry several nets.
  const port = (p: Part) => CONNECTOR(p) || (/^(H|JP)\d/i.test(p.ref) && new Set(p.pads.map((q) => q.net).filter(live)).size >= 3);
  const any = (p: Part) => port(p) || chip(p) || /MODULE|MDBT/i.test(ident(p));
  // A USB line reaches a port when it meets a connector, a hub or switch, or the port's ESD array (some boards plug in by PCB fingers, with no connector part).
  const usbEnd = (p: Part) => port(p) || chip(p) || ESD.test(ident(p));
  const usbOk = (ic: Part, dp: RegExp, dm: RegExp) => reaches(ic, dp, usbEnd) && reaches(ic, dm, usbEnd);
  for (const ic of b.parts.filter((p) => /^(U|IC)\d/.test(p.ref) && p.pads.some((q) => q.fn) && p.named !== 'nets' && !DEVBOARD.test(ident(p)) && !espBoard(p))) {
    const v = ident(ic), name = `${ic.ref} (${ic.value})`;
    let ok: boolean | null = null, how = '', why = `None of ${ic.ref}'s programming paths reaches a connector, a test point or another chip on this board.`;
    // The line meant for a programming pin, by its net's name, that sits on another pin: [what it is, the right pins, its net's name].
    let lines: [string, RegExp, RegExp][] = [];
    if (/STM32/i.test(v)) {
      // The STM32WB0 radios have their debug port on PA2 and PA3; every other STM32 has it on PA13 and PA14.
      const [dio, clk] = /STM32WB0/i.test(v) ? ['PA2', 'PA3'] : ['PA13', 'PA14'];
      const swdio = new RegExp(`^${dio}$|SWDIO$`), swclk = new RegExp(`^${clk}$|SWCLK$`);
      ok = (reaches(ic, swdio, any) && reaches(ic, swclk, any)) || usbOk(ic, /^(PA12|USB_?DP|USB_OTG_FS_DP)$/, /^(PA11|USB_?DM|USB_OTG_FS_DM)$/) || (reaches(ic, /^PA9$/, any) && reaches(ic, /^PA10$/, any));
      how = `Bring SWDIO (${dio}), SWCLK (${clk}), NRST and ground to a header or test pads for an ST-Link; or use the USB or UART bootloader (USB on PA11/PA12, or UART on PA9/PA10), with BOOT0 reachable.`;
      lines = [[`SWDIO's pin is ${dio}`, swdio, /^(.*[_-])?SWDIO$/], [`SWCLK's pin is ${clk}`, swclk, /^(.*[_-])?SWCLK$/]];
    } else if (/RP2040|RP2350/i.test(v)) {
      ok = usbOk(ic, /^USB_DP$/, /^USB_DM$/) || (reaches(ic, /^SWCLK$/, any) && reaches(ic, /^SWD(IO)?$/, any));
      how = 'Bring USB_DP and USB_DM to a USB connector (with QSPI_SS reachable for the BOOTSEL button), or SWCLK and SWD to a header or test pads.';
    } else if (/ESP32|ESP8266|WROOM|WROVER/i.test(v)) {
      const pins = ESP.find(([re]) => re.test(ic.value))?.[1];
      // A family newer than this table: its pins are not known, so nothing is said.
      if (!pins) continue;
      const io = (n: number, ...also: string[]) => new RegExp(`^((IO|GPIO)${n}${also.map((t) => `|${t}`).join('')})$`);
      const [dp, dm] = pins.usb ?? [-1, -1], [tx, rx] = pins.uart;
      const TX = io(tx, 'TXD0?', 'TX0', 'U0TXD', 'U0TX'), RX = io(rx, 'RXD0?', 'RX0', 'U0RXD', 'U0RX'), BOOT = io(pins.boot, 'BOOT');
      const usb = !!pins.usb && usbOk(ic, io(dp, 'USB_D\\+', 'USB_JTAG_DP'), io(dm, 'USB_D-', 'USB_JTAG_DN'));
      const uartEnd = (p: Part) => port(p) || USB_UART.test(ident(p));
      const wired = reaches(ic, TX, uartEnd) && reaches(ic, RX, uartEnd);
      const bootOk = (p: Part) => uartEnd(p) || /^(SW|S|BTN|K|B|BOOT|JP|SJ)\d/i.test(p.ref) || /^(Q|T)\d/.test(p.ref) || /^D\d/.test(p.ref) || p.pads.some((x) => GND.test(base(x.net)));
      const uart = wired && reaches(ic, BOOT, bootOk);
      // Behind another chip (an FPGA or MCU passes the UART through and drives IO0): it programs the module.
      const bridged = reaches(ic, TX, chip) && reaches(ic, RX, chip) && reaches(ic, BOOT, (p) => chip(p) || /^(SW|S|BTN|JP|SJ)\d/i.test(p.ref));
      ok = usb || uart || bridged;
      const boot = `IO${pins.boot}`;
      if (wired) why = `UART0 reaches a connector or a USB-UART chip, but ${boot} reaches nothing that can pull it low at reset, which is what starts ${ic.ref}'s download mode.`;
      how = wired ? `Put a button from ${boot} to ground, or drive it from the USB-UART chip's DTR and RTS lines.`
        : pins.usb ? `Bring its native USB (D+ on IO${dp}, D- on IO${dm}) to a USB connector, or UART0 (TX on IO${tx}, RX on IO${rx}) to a header or a USB-UART chip with ${boot} on a button or the chip's auto-reset.`
          : 'Bring UART0 (TXD0, RXD0) to a header or a USB-UART chip (CH340, CP2102), with IO0 on a BOOT button or the auto-reset transistors, and EN on a RESET button.';
      if (pins.usb) lines = [[`USB D+ is IO${dp}`, io(dp), /^(USB[_-]?)?D(\+|P)$|^USB\+$/], [`USB D- is IO${dm}`, io(dm), /^(USB[_-]?)?D(-|N|M)$|^USB-$/]];
    }
    if (ok !== false) continue;
    // The line is there and goes to a connector, but from the wrong pin: the pin's own finding says more than "no way".
    const wrong = lines.flatMap(([what, right, net]) => ic.pads.filter((q) => live(q.net) && net.test(base(q.net)) && pinNames(q).length && !named(q, right) && b.parts.some((p) => p !== ic && port(p) && p.pads.some((x) => lineNets(b, q.net).has(x.net)))).map((q) => ({ what, q })));
    if (wrong.length) {
      out.push({ rule: 'mcu', severity: 'fail', title: `${name}: ${wrong.map(({ q }) => `${base(q.net)} is on ${pinNames(q)[0]}`).join(', ')}`, detail: `${wrong.map(({ what, q }) => `${base(q.net)} runs from a connector to pad ${q.num} (${pinNames(q)[0]}), but on this chip ${what}`).join('. ')}. The port is fixed in silicon, so ${ic.ref} cannot be programmed through it, and no other way in was found on this board. Move ${wrong.length > 1 ? 'the lines to their pins' : 'the line to its pin'}.`, nets: wrong.map(({ q }) => q.net), at: wrong[0].q.at });
      continue;
    }
    out.push({ rule: 'mcu', severity: 'warn', title: `${name}: no way to program it found`, detail: `${why} A blank chip that cannot be flashed makes the whole board a brick. ${how}`, nets: [], at: ic.at });
  }
  return out;
}

/** A pin's pull: 'up' through a resistor or straight to a rail, 'down' to ground, or null. */
function pullOf(b: Board, net: string): 'up' | 'down' | null {
  if (!live(net)) return null;
  if (GND.test(base(net))) return 'down';
  if (rail(net)) return 'up';
  for (const r of b.parts.filter((p) => /^R\d+/.test(p.ref) && two(p) && p.pads.some((q) => q.net === net) && (ohms(p.value) ?? 1e9) <= 100e3)) {
    const o = r.pads.find((q) => q.net && q.net !== net)?.net ?? '';
    if (GND.test(base(o))) return 'down';
    if (rail(o)) return 'up';
  }
  return null;
}

/**
 * ESP32 strapping pins: read at reset to pick the boot mode and the flash voltage. A pull-up on IO12
 * (MTDI) of an ESP32 with 3.3 V flash sets 1.8 V and it never boots; IO0 (IO9 on the C3) held low starts
 * the download mode every time; IO2, IO46 and IO8 pulled the wrong way block flashing over UART.
 */
export function strapping(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const m of b.parts.filter((p) => /ESP32|WROOM|WROVER/i.test(ident(p)) && !DEVBOARD.test(ident(p)) && p.pads.some((q) => q.fn))) {
    const name = `${m.ref} (${m.value})`, v = m.value.toUpperCase();
    const fam = /C3|C2|C6|C5|H2/.test(v) ? 'c3' : /S2|S3/.test(v) ? 's3' : 'esp32';
    const check = (re: RegExp, bad: 'up' | 'down', sev: 'fail' | 'warn', title: string, why: string) => {
      const q = m.pads.find((x) => pinIs(x, re));
      if (q && pullOf(b, q.net) === bad) out.push({ rule: 'strapping', severity: sev, title: `${name}: ${title}`, detail: `${why} (${base(q.net)} is ${GND.test(base(q.net)) || rail(q.net) ? 'tied' : 'pulled'} ${bad === 'up' ? 'up' : 'down'}.)`, nets: [q.net], at: q.at });
    };
    if (fam === 'esp32') {
      check(/^(IO12|GPIO12|MTDI)$/, 'up', 'fail', 'IO12 is pulled up', 'IO12 (MTDI) sets the flash voltage at reset: high selects 1.8 V, and modules with 3.3 V flash (the WROOM-32 and most WROVERs) then fail to boot. Leave IO12 low at reset, or burn the VDD_SDIO eFuse to fix the voltage.');
      check(/^(IO0|GPIO0)$/, 'down', 'fail', 'IO0 is held low', 'IO0 low at reset starts the serial download mode instead of your program: held low, the chip never runs it. Pull IO0 up (10 kΩ) and put the BOOT button to ground.');
      check(/^(IO2|GPIO2)$/, 'up', 'warn', 'IO2 is pulled up', 'IO2 must be low or floating to enter the download mode: pulled up, flashing over UART fails.');
    } else if (fam === 's3') {
      check(/^(IO0|GPIO0)$/, 'down', 'fail', 'IO0 is held low', 'IO0 low at reset starts the download mode instead of your program. Pull IO0 up and put the BOOT button to ground.');
      check(/^(IO46|GPIO46)$/, 'up', 'warn', 'IO46 is pulled up', 'IO46 high at reset blocks the serial download mode (IO0 low with IO46 high is not a valid boot mode). Leave IO46 low or floating at reset.');
      check(/^(IO45|GPIO45)$/, 'up', 'warn', 'IO45 is pulled up', 'IO45 sets the flash voltage at reset: high selects 1.8 V, which only modules with 1.8 V flash want. Leave it low for 3.3 V flash.');
    } else {
      check(/^(IO9|GPIO9)$/, 'down', 'fail', 'IO9 is held low', 'IO9 low at reset starts the download mode instead of your program. Pull IO9 up and put the BOOT button to ground.');
      check(/^(IO8|GPIO8)$/, 'down', 'warn', 'IO8 is pulled down', 'IO8 must be high to enter the serial download mode: pulled down, flashing over UART fails. Pull it up, or leave it floating.');
    }
  }
  return out;
}

/** I2C lines by name: SDA and SCL, with a bus prefix or number (I2C1_SDA, SDA0, /Sensors/SCL). I3C is push-pull and left out. */
const I2C = /(^|[^A-Z])(SDA|SCL)(\d|[^A-Z]|$)/;
/** The nets just past the only other part on a regulator's output: a series P-FET (an ideal diode, a power switch), or the slide switch or solder jumper that picks the supply. */
export function pastSwitch(b: Board, u: Part, out: string): string[] {
  const on = b.parts.filter((p) => p.ref !== u.ref && p.pads.some((q) => q.net === out));
  if (on.length !== 1 || !/^(Q|SW|S|JP|SJ)\d/.test(on[0].ref)) return [];
  return [...new Set(on[0].pads.map((q) => q.net).filter((n) => n && n !== out && !/^unconnected-/i.test(n) && !anyGnd(n)))];
}
/** A display's SPI data and clock, which most of them call SDA and SCL: by a DC or CS net beside the line, or a display on it with a DC pin, or with SDA and SCK (which KiCad's MCP23017 has too, on I2C). */
export function displaySpi(b: Board, net: string): boolean {
  const pre = base(net).toUpperCase().replace(/S(DA|CL)\d*$/, '');
  if (pre && b.nets.some((n) => [`${pre}DC`, `${pre}CS`, `${pre}RS`, `${pre}MOSI`].includes(base(n).toUpperCase()))) return true;
  return b.parts.some((p) => {
    if (!p.pads.some((q) => q.net === net)) return false;
    const has = (re: RegExp) => p.pads.some((q) => re.test((q.fn ?? '').toUpperCase().replace(/_\d+$/, '')));
    return has(/^SDA$/) && (has(/^(DC|D\/C|DCX|D\/CX)$/) || (has(/^(SCK|SCLK)$/) && !has(/^SCL$/) && (has(/^~?\{?(CS|CSX|CSN|SS|NSS)\}?$/) || /LCD|TFT|DISP/i.test(`${p.ref} ${p.value} ${p.lib}`))));
  });
}
/** Parts that may carry an I2C bus's pull-ups on their far side: level shifters, switches and muxes, modules and board connectors. */
const ELSEWHERE = /PCA951[57]|TCA951[57]|TCA4311|LTC4311|P82B|TXS0|TXB0|NTS0|NTB0|NLV?SX4[35]7\d|PCA930|PCA954|TCA954|PI4MSD|LSF0|TXU0|GTL200|TS3USB|TS5A|MAX1484|SOM|BREAKOUT|QWIIC|STEMMA|CONN|SODIMM|M\.2|MIKROBUS|OLED[-_ ]?\d+X\d+|OLED[^ ]*I2C|I2C.?OLED|OLED.?MOD|^OLED|MODUL|[_ ]BOARD\b|\bGY-?\d{2,3}\b|TCA9406|TCA980\d/i;
/** Microcontroller modules and dev boards: the bus master, with no I2C pull-ups of their own (an ESP32-WROOM, a Pico, a XIAO). */
/** Parts that can run the bus: microcontrollers, FPGAs, SoCs and USB bridges. A board with none of them on it and a connector gets its clock from the other side of the connector. */
const MASTER = /STM32|STM8|ESP32|ESP8266|RP2040|RP2350|ATMEGA|ATTINY|ATXMEGA|ATSAM|SAM[DEL]\d|NRF5\d|NRF91|NRF54|PIC\d|DSPIC|MSP430|MSPM0|EFM32|EFR32|GD32|CH32|CH5\d\d|AT32|LPC\d|MKL?\d|I?MXRT|R7FA|XMC\d|CC13\d|CC26\d|HC32|APM32|PY32|MM32|ICE40|ECP5|LFE5|XC7|CM4|CM5|RASPBERRY|BEAGLE|FT2232|FT4232|FT232H|MCP2221|CP2112|CH341|TEENSY|ARDUINO|RTL87|FPGA|MCU/i;
const MCU_MODULE = /WROOM|WROVER|ESP32-(S[23]|C[356]|H2)-(MINI|WROOM)|ESP-?WROOM|ESP-?12|NINA-|BMD-3|MDBT|RAK\d|RP2040|PICO|XIAO|ZERO|TTGO|PRO.?MICRO|NICE|DEVKIT|SUPERMINI|NODEMCU|FEATHER|ITSYBITSY|QT.?PY|LOLIN|WEMOS|SEEED/i;

/**
 * Board-level mistakes that stop parts working: I2C buses without pull-ups (open drain: nothing pulls the
 * lines high), LEDs without a series resistor, and a power input with no capacitance at all.
 */
export function basics(b: Board): Finding[] {
  const out: Finding[] = [];
  const res = b.parts.filter(isRes);
  // I2C: a resistor (or a resistor array) from each line to a rail.
  const seen = new Set<string>();
  for (const net of b.nets.filter((n) => I2C.test(base(n).toUpperCase()) && !/I3C|I2S/i.test(n))) {
    if (seen.has(net)) continue;
    const ns = viaSeries(b, net, 47e3);
    ns.forEach((n) => seen.add(n));
    const on = b.parts.filter((p) => p.pads.some((q) => ns.has(q.net)));
    const chips = on.filter((p) => /^(U|IC)\d/.test(p.ref) && p.pads.length >= 4);
    // A net that pulls up both an SDA and an SCL line is the bus supply, whatever it is called (VEXP, a switched 3.3 V).
    const busSupply = (n: string) => live(n) && !GND.test(base(n)) && !I2C.test(base(n).toUpperCase()) && !/SDA|SCL/i.test(base(n)) && ['SDA', 'SCL'].every((l) => res.some((r) => r.pads.some((q) => q.net === n) && r.pads.some((q) => q.net !== n && new RegExp(`${l}\\d*$`, 'i').test(base(q.net)))));
    if (on.length < 2 || res.some((r) => r.pads.some((q) => ns.has(q.net)) && r.pads.some((q) => rail(q.net) || busSupply(q.net)))) continue;
    // A net KiCad named after one pin (Net-(U14-RB1/AN10/INT1/SCK/SCL)) is I2C only by that pin's list of
    // alternate functions: unless a second part on it has an SDA or SCL pin, it is a plain GPIO.
    const i2cPin = (p: Part) => p.pads.some((q) => ns.has(q.net) && pinNames(q).some((t) => /^(I2C\d?_?)?(SDA|SCL)\d?$/.test(t)));
    if (/Net-\([^)]*\/[^)]*\)$/i.test(net) && on.filter(i2cPin).length < 2) continue;
    // Displays name their SPI data and clock pins SDA and SCL: a DC or CS line beside them gives it away.
    if (displaySpi(b, net)) continue;
    // Nor is a clock named for SPI (SCL_SPI), the two wires of an HX711 load-cell amplifier, or a transistor's gate on a
    // spare pin that kept its bus name.
    if (/SPI/i.test(base(net)) || on.some((p) => /^HX71\d/i.test(p.value)) || (on.some((p) => /^(Q|T)\d/.test(p.ref)) && !on.some(i2cPin))) continue;
    // KiCad's own name for a supply pin's net (Net-(A1-+5V)): the pin tells it is a supply.
    const supplied = (n: string) => live(n) && !anyGnd(n) && !ns.has(n) && b.parts.some((p) => p.pads.some((q) => q.net === n && pinNames(q).some((t) => /^\+?(5V0?|3V3|3\.3V|VCC|VDD)$/.test(t))));
    if (res.some((r) => r.pads.some((q) => ns.has(q.net)) && r.pads.some((q) => supplied(q.net)))) continue;
    // A Raspberry Pi has 1.8 kΩ on its first I2C port, pins 3 and 5 of its header (GPIO2 and GPIO3).
    if (on.some((p) => /RASPBERRY.?PI(?!.?PICO)|\bRPI/i.test(ident(p)) && p.pads.some((q) => ns.has(q.net) && (/^(3|5)$/.test(q.num) || pinNames(q).some((t) => /^GPIO[23]$/.test(t)))))) continue;
    // A resistor from the line to ground and none to a rail: a pull-up drawn to the wrong net. The line can never go high.
    const down = res.find((r) => r.pads.some((q) => ns.has(q.net)) && r.pads.some((q) => GND.test(base(q.net))) && (ohms(r.value) ?? 0) >= 470);
    // Nothing to talk to on it but one chip (a USB hub's SDA pin held low): a strap, not a bus.
    if (down && on.filter((p) => !isRes(p) && !/^(C|TP|JP|SJ)\d/i.test(p.ref)).length < 2) continue;
    // A hub's LED line that doubles as its EEPROM clock (an FE2.1's LED1) is driven both ways: an LED hangs on it.
    const led = (n: string) => !GND.test(base(n)) && b.parts.some((p) => two(p) && /LED/i.test(`${p.ref} ${p.lib} ${p.value}`) && p.pads.some((q) => q.net === n));
    if (down && ([...ns].some(led) || res.some((r) => r.pads.some((q) => ns.has(q.net)) && r.pads.some((q) => live(q.net) && led(q.net))))) continue;
    if (down) {
      out.push({ rule: 'basics', severity: 'fail', title: `${base(net)}: ${down.ref} pulls it to ground, nothing pulls it up`, detail: `${down.ref} (${down.value}) runs from ${base(net)} to ground, and no resistor goes to a supply. I2C lines are open drain: parts only pull them low, so a resistor to ground keeps the line low for good and the bus never works. If ${down.ref} is the pull-up, its other end belongs on the bus supply (3.3 V), not ground.`, nets: [...ns], at: down.at });
      continue;
    }
    if (chips.length < 1) continue;
    // A module, level shifter or dev board on the bus may carry the pull-ups. A plain connector may too, but
    // not for a bus with a master and a part to talk to on this board: those have to work with nothing
    // plugged in, so the pull-ups belong here.
    const plain = (p: Part) => CONNECTOR(p) && !/SODIMM|M\.2|SOM|MODULE|QWIIC|STEMMA|PICO|XIAO|DEVKIT/i.test(ident(p));
    const mcu = (p: Part) => MCU_MODULE.test(ident(p));
    // A sensor board on pins (a GY-91, a compass module): a chip never comes with one row of through-hole pins.
    const breakout = (p: Part) => !mcu(p) && !plain(p) && p.pads.length >= 4 && p.pads.every((q) => q.drill) && !/DIP/i.test(ident(p)) && !MASTER.test(ident(p));
    const module = on.some((p) => breakout(p) || /OLED|LCD/i.test(p.value) || /^(SW|JP|S)\d/.test(p.ref) || (!plain(p) && !mcu(p) && (ELSEWHERE.test(ident(p)) || DEVBOARD.test(ident(p)))));
    const own = on.filter((p, i) => on.findIndex((x) => x.ref === p.ref) === i).filter((p) => mcu(p) || (chips.includes(p) && !ELSEWHERE.test(ident(p)) && !DEVBOARD.test(ident(p)) && !CONNECTOR(p)));
    // With no microcontroller on the bus, the master is across the connector, and its board holds the pull-ups.
    const master = on.some((p) => mcu(p) || MASTER.test(ident(p)));
    const off = module || (on.some((p) => CONNECTOR(p) || /2\.54 ?mm.*P\b/i.test(p.value)) && (own.length < 2 || !master));
    // Its two resistors are there, but in the line instead of from it to the supply: the usual slip.
    const bus = (n: string) => I2C.test(base(n)) || on.some((p) => !isRes(p) && p.pads.some((q) => q.net === n && pinNames(q).some((t) => /SDA|SCL|^GPIO\d|^P[A-K]\d/.test(t))));
    const inline = res.find((r) => two(r) && (ohms(r.value) ?? 0) >= 1500 && r.pads.every((q) => ns.has(q.net) && bus(q.net)));
    out.push({ rule: 'basics', severity: off && !inline ? 'info' : 'warn', title: `${base(net)}: no I2C pull-up`, detail: `I2C lines are open drain: every part only pulls them low, and a resistor to the supply pulls them high. ${base(net)} has none on this board, so the bus cannot work${off ? ', unless a module, a level shifter or a board on the connector carries the pull-ups' : ''}. Microcontrollers' internal pull-ups (30 to 50 kΩ) are too weak for anything but a slow, short bus. ${inline ? `${inline.ref} (${inline.value}) sits in series with the line, from ${base(inline.pads[0].net)} to ${base(inline.pads[1].net)}: as a pull-up, one end belongs on the bus supply.` : 'Add 2.2 to 4.7 kΩ to the bus supply on SDA and SCL.'}`, nets: [...ns], at: chips[0].pads.find((q) => ns.has(q.net))?.at });
  }
  // LEDs: two-terminal parts named LED, with no resistor, driver or transistor on either side.
  const driver = (p: Part) => /^(U|IC)\d/.test(p.ref) && /LED|TLC59|IS31|PCA96|AL\d{4}|LM3\d{3}|PT4115|BCR\d|NSI\d|CAT4|ULN|TPIC/i.test(ident(p));
  for (const led of b.parts.filter((p) => /^(D|LED|DS)\d/i.test(p.ref) && two(p) && /LED/i.test(ident(p)) && !/WS28|SK68|APA10|SK98|NEOPIXEL/i.test(ident(p)))) {
    const nets = led.pads.filter((q) => q.net).map((q) => q.net);
    const others = (n: string) => b.parts.filter((p) => p !== led && p.pads.some((q) => q.net === n));
    if (nets.some((n) => others(n).some((p) => isRes(p) || (two(p) && /(^|:)(R_|Resistor)/i.test(p.lib)) || /^(Q|T|FB|L)\d/.test(p.ref) || driver(p) || /^(D|LED|DS)\d/.test(p.ref)))) continue;
    const rails = nets.filter((n) => GND.test(base(n)) || rail(n));
    const gpio = nets.find((n) => others(n).some((p) => /^(U|IC)\d/.test(p.ref)));
    if (rails.length === 2) out.push({ rule: 'basics', severity: 'fail', title: `${led.ref}: LED straight across ${base(nets[0])} and ${base(nets[1])}`, detail: `${led.ref} (${led.value}) sits between two supplies with no resistor: nothing limits its current, and it burns out (or drags the supply down) at power-up. Put a resistor in series: (supply − LED voltage) / current, about 1 kΩ for a few milliamps from 3.3 V.`, nets, at: led.at });
    else if (gpio) out.push({ rule: 'basics', severity: 'warn', title: `${led.ref}: LED with no series resistor`, detail: `${led.ref} (${led.value}) is driven from ${others(gpio).find((p) => /^(U|IC)\d/.test(p.ref))!.ref} with no resistor in series: only the pin's own drive limits the current, which overloads the pin and can damage it. Add a resistor in series (about 1 kΩ from 3.3 V).`, nets, at: led.at });
  }
  // Power inputs: a barrel jack, or a USB device port's VBUS, needs some capacitance near the input (USB asks a
  // device for at least 1 µF on VBUS), directly or through a fuse, diode, ferrite, sense resistor, switch or ideal diode.
  const through = (p: Part) => (two(p) && (/^(F|FB|L|D|PTC)\d/.test(p.ref) || (/^R\d/.test(p.ref) && (ohms(p.value.split(/[±\s,]/)[0]) ?? 9) <= 1))) || (/^R\d/.test(p.ref) && /Sense|Shunt/i.test(p.lib)) || /^(Q|T)\d/.test(p.ref) || (/^(U|IC)\d/.test(p.ref) && /CH21\d|TPS20|TPS25|AP2\d{3}|SY6280|MIC20|STMPS|LTC44|LM66|IDEAL|LOAD.?SW|TPS22|SiP3|RT97|AOZ13|MAX1456|NIS5|STUSB|FUSB30|CYPD|HUSB|IP27|CH22/i.test(ident(p)));
  const hop = (s: Set<string>) => { for (const p of b.parts.filter((x) => through(x) && x.pads.some((q) => s.has(q.net)))) p.pads.forEach((q) => live(q.net) && !GND.test(base(q.net)) && s.add(q.net)); return s; };
  const capOn = (ns: Set<string>) => b.parts.filter((p) => /^C\d+/.test(p.ref) && two(p) && p.pads.some((q) => ns.has(q.net)) && p.pads.some((q) => GND.test(base(q.net)))).reduce((s, c) => s + (farads(c.value) ?? 1), 0);
  const usbConns = b.parts.filter((p) => /USB/i.test(ident(p)) && CONNECTOR(p));
  for (const j of b.parts.filter((p) => /^(J|P|CN|CON|X|USB)\d/i.test(p.ref))) {
    const v = ident(j);
    let net = '';
    if (/BARREL|DC_?JACK|JACK_DC|PJ-0\d\d|DCJ|DC-0\d\d|DC-IN/i.test(v)) net = j.pads.map((q) => q.net).find((n) => live(n) && !GND.test(base(n))) ?? '';
    else if (/USB/i.test(v) && !/USB3?_A.*Receptacle|Receptacle.*USB3?_A|USB_A_Female/i.test(v)) net = j.pads.map((q) => q.net).find((n) => n && /VBUS|USB_?5V|5V_?USB/i.test(base(n))) ?? '';
    if (!net) continue;
    // VBUS passed between two ports (a sniffer, a splitter) is not this board's input.
    if (usbConns.filter((p) => p.pads.some((q) => q.net === net)).length > 1) continue;
    const ns = hop(hop(hop(new Set([net]))));
    const c = capOn(ns);
    if (c >= 0.9e-6) continue;
    // A VBUS that only feeds a detect divider or the port's ESD array powers nothing: the board runs from elsewhere.
    const loads = b.parts.filter((p) => p !== j && p.pads.some((q) => ns.has(q.net)) && !/^(TP|C)\d/.test(p.ref) && !ESD.test(ident(p)) && !(/^D\d/.test(p.ref) && p.pads.some((q) => GND.test(base(q.net)))) && !(isRes(p) && (ohms(p.value.split(/[±\s,]/)[0]) ?? 0) > 1));
    if (!loads.length) continue;
    // Past a transistor switch the bulk capacitance can sit further on than this check follows.
    const onward = loads.every((p) => CONNECTOR(p)) || loads.some((p) => /^(Q|T)\d/.test(p.ref));
    const usb = /USB/i.test(v);
    out.push({ rule: 'basics', severity: c > 0 || onward ? 'info' : 'warn', title: `${j.ref}: ${c > 0 ? 'under 1 µF' : 'no capacitor'} on the input ${base(net)}`, detail: `The power coming in on ${j.ref} (${base(net)}) has ${c > 0 ? 'less than 1 µF' : 'no capacitor'} near the input. The cable's inductance then rings at plug-in, and the supply sags at every load step${usb ? ': USB asks a device for at least 1 µF on VBUS (and at most 10 µF)' : ''}. Put ${usb ? '4.7 to 10 µF' : '10 to 100 µF'} on the input, close to the connector.`, nets: [net], at: j.at });
  }
  return out;
}
