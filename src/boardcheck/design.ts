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

/** A resistance from a part value: "5.1k", "5k1", "R_5k11_0402", "5.1kohm", "22K", "0R", "4R7", "100". */
export function ohms(v: string): number | null {
  // The first word: "2.2K 1%", "15k 0.1%", "10k 0402" carry the tolerance or size after it.
  const s = v.replace(/^R_/i, '').replace(/_\d{4}.*$/, '').replace(/(\d)\s+([kKmMR]|Ω|ohms?)\b/g, '$1$2').split(/[\s/]+/)[0].replace(/Ω|ohms?/gi, '');
  let m = s.match(/^(\d+)([RKM])(\d+)$/i);
  if (m) return Number(`${m[1]}.${m[3]}`) * mult(m[2]);
  m = s.match(/^(\d+(?:\.\d+)?)([RKM]?)$/i);
  return m ? Number(m[1]) * mult(m[2]) : null;
}
const mult = (u: string) => ({ k: 1e3, m: 1e6 } as Record<string, number>)[u.toLowerCase()] ?? 1;

/** A capacitance (F) from a part value: "10uF", "4u7", "C_100n_0402", "0.1µF", "22µ", "100nF 16V". */
export function farads(v: string): number | null {
  const s = v.replace(/^C_/i, '').replace(/[µμ]/g, 'u').replace(/(\d)\s+([pnum]F?)\b/gi, '$1$2').split(/[\s/_,]/)[0].replace(/F$/i, '');
  const u = (c: string) => ({ p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3 } as Record<string, number>)[c.toLowerCase()];
  let m = s.match(/^(\d+)([pnum])(\d+)$/i);
  if (m) return Number(`${m[1]}.${m[3]}`) * u(m[2]);
  m = s.match(/^(\d+(?:\.\d+)?)([pnum])$/i);
  return m ? Number(m[1]) * u(m[2]) : null;
}

export const ESD = /ESD|TVS|TPD\d|USBLC|PESD|RCLAMP|SP05|PRTR|NUP\d|ESDA|IP42|SRV0|SMF\d|CDSOT|ECMF/i;
const fmt = (r: number) => (r >= 1e3 ? `${+(r / 1e3).toFixed(2)} kΩ` : `${r} Ω`);

/** USB-C receptacles: a USB-C part with both CC pins (A5, B5). A plug has one CC (A5) and VCONN on B5. */
function usbCPorts(b: Board): Part[] {
  return b.parts.filter((p) => /^(J|P|CN|CON|X|USB)(_?[A-Z]{0,4})?(\d|$)/i.test(p.ref) && /USB.?C|TYPE.?C|USB4[01]\d5|UJ3\d-C|632723|GCT_USB4/i.test(`${p.lib} ${p.value}`) && !/PLUG/i.test(`${p.lib} ${p.value}`)
    && p.pads.some((q) => q.num === 'A5') && p.pads.some((q) => q.num === 'B5'));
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
      for (const p of b.parts.filter(zero)) {
        const ns = p.pads.map((q) => q.net);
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
      const rs = b.parts.filter((p) => /^R\d+/.test(p.ref) && two(p) && !zero(p) && !/^\s*(DNI|DNP|DNF|NC|N\.C\.|NF|NOPOP|NO.?POP|NOT.?FITTED|NOSTUFF)\b/i.test(p.value) && p.pads.some((q) => nets.has(q.net)));
      for (const r of rs) {
        const other = r.pads.find((q) => q.net && !nets.has(q.net))?.net ?? '';
        const v = ohms(r.value);
        if (GND.test(base(other))) return { kind: 'rd' as const, r, v };
        if (isPower(base(other)) || /VBUS|VCC|VDD/i.test(base(other)) || vbusNets.has(other)) return { kind: 'rp' as const, r, v, rail: base(other), vbus: vbusNets.has(other) || /VBUS|^\+?5V/i.test(base(other)) };
      }
      const chip = b.parts.find((p) => p !== c && p.pads.length >= 6 && !ESD.test(`${p.lib} ${p.value}`) && p.pads.some((q) => nets.has(q.net)));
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
    if (none.length === 2) out.push({ rule: 'usbc', severity: 'fail', title: `${c.ref}: no resistor or controller on CC1 or CC2`, detail: `Neither CC pin of ${c.ref} has a termination. A USB-C charger or a C-to-C cable from a laptop then sees nothing plugged in and gives no power or data: only a USB-A to C cable works. For a device, put a 5.1 kΩ resistor from each CC pin to ground; for a host, a pull-up on each (or a Type-C controller).`, nets, at });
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
      const caps = b.parts.filter((p) => /^C\d+/.test(p.ref) && p.pads.some((q) => q.net === vbus) && p.pads.some((q) => GND.test(base(q.net))));
      const tot = caps.reduce((s, p) => s + (farads(p.value) ?? 0), 0);
      if (tot > 10.5e-6) out.push({ rule: 'usbc', severity: 'warn', title: `${on.join(', ')}: ${+(tot * 1e6).toFixed(1)} µF straight on VBUS`, detail: `${caps.map((p) => `${p.ref} (${p.value})`).join(', ')} sit on ${base(vbus)} with no switch or limiter in between. USB 2.0 lets a device put at most 10 µF on VBUS: more draws an inrush spike at plug-in that can trip the host's port protection or reset it. Keep 10 µF or less there, and put the bulk capacitance behind a load switch or an inrush limiter.`, nets: [vbus], at: caps[0].at });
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

/**
 * Crystals (passive, driven by a chip's oscillator pins): close to the chip, load capacitors close to the
 * crystal, and no other signal routed under it. The oscillator loop is a few picofarads at high impedance:
 * a long trace adds capacitance and picks up noise, and the crystal may start late, run off frequency or
 * not start at all (ST AN2867, Microchip AN826).
 */
export function crystals(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const y of b.parts.filter((p) => /^(Y|X|XTAL|XT)\d+/i.test(p.ref) && !/OSC|TCXO|VCXO|MEMS|SIT\d|DSC\d|ASDM|ASEM/i.test(`${p.lib} ${p.value}`))) {
    const sig = [...new Set(y.pads.map((q) => q.net).filter((n) => n && !GND.test(base(n)) && !/^unconnected/i.test(n)))];
    // An oscillator (a supply pin, or a part number of one: TXC 7C/7X, Fortune FNETHE, Epson SG, Kyocera KC): its
    // capacitors are supply decoupling, not crystal load.
    if (sig.some((n) => isPower(base(n)) || (railVolts(n) ?? 0) > 0) || /^(7[CXW]-|FNETH|SG-?\d{3,4}|KC\d{4}|ASFL|ASDMB|ECS-\d+MV|DSC1\d|SIT\d)/i.test(y.value)) continue;
    // One terminal on ground: more pads on ground than the package has (2-pad: none, 3-pad resonator: 1, 4-pad: 2).
    const gp = y.pads.filter((q) => GND.test(base(q.net))).length, np = y.pads.filter((q) => q.net).length;
    if (sig.length === 1 && !isPower(base(sig[0])) && ((np === 2 && gp === 1) || (np === 3 && gp === 2) || (np === 4 && gp === 3))) {
      out.push({ rule: 'clocks', severity: 'fail', title: `${y.ref} (${y.value}): a crystal pin on ground`, detail: `One of ${y.ref}'s two crystal pins is on ground, the other on ${base(sig[0])}. The crystal then hangs off one oscillator pin with nothing across it, and the oscillator never starts. One pin goes to the chip's XIN, the other to XOUT, each with its load capacitor to ground.`, nets: sig, at: y.at });
      continue;
    }
    // Both crystal terminals on one net: the crystal is shorted out and the oscillator cannot start.
    if (sig.length === 1 && !isPower(base(sig[0])) && y.pads.filter((q) => q.net === sig[0]).length >= 2 && !y.pads.some((q) => q.net && !GND.test(base(q.net)) && q.net !== sig[0] && !/^unconnected/i.test(q.net))) {
      out.push({ rule: 'clocks', severity: 'fail', title: `${y.ref} (${y.value}): both pins on ${base(sig[0])}`, detail: `Both of ${y.ref}'s crystal pins are on ${base(sig[0])}, so the crystal is shorted out: the oscillator has nothing to ring and the chip never gets its clock. One pin goes to the chip's XIN (OSC_IN, XTAL1), the other to XOUT (OSC_OUT, XTAL2), each with its own load capacitor to ground.`, nets: sig, at: y.at });
      continue;
    }
    // A passive crystal: two signal nets, neither a supply (an oscillator has its supply and an output).
    if (sig.length !== 2 || sig.some((n) => isPower(base(n)))) continue;
    // The chip: on both nets, directly or through a series resistor on one of them.
    const series = (n: string) => [n, ...b.parts.filter((p) => /^R\d+/.test(p.ref) && p.pads.filter((q) => q.net).length === 2 && p.pads.some((q) => q.net === n)).flatMap((p) => p.pads.map((q) => q.net)).filter((x) => x && x !== n && !GND.test(base(x)))];
    const reach = [...new Set(sig.flatMap(series))];
    const chips = b.parts.filter((p) => p !== y && p.pads.length >= 6 && p.pads.some((q) => reach.includes(q.net)));
    const chip = chips.find((p) => sig.every((n) => series(n).some((x) => p.pads.some((q) => q.net === x)))) ?? chips[0];
    const ypads = y.pads.filter((q) => sig.includes(q.net));
    const name = `${y.ref} (${y.value})`;
    if (chip) {
      const pins = chip.pads.filter((q) => reach.includes(q.net));
      const d = Math.min(...pins.flatMap((q) => ypads.map((yp) => dist(q.at, yp.at))));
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
    // STM32WB/WL, nRF53/54) and resonators with theirs built in (a 3-pin CSTCE) are left alone.
    const INSIDE = /PCF85\d\d|PCF2\d\d\d|DS13\d\d|DS32\d\d|RV-?\d|M41T|MCP79|SI5351|SI53\d\d|5P49V|CDCE9\d\d|CH334|CH335|EFR32|BGM\d|MGM\d|CC13\d\d|CC26\d\d|CC23\d\d|STM32W[BL]|NRF53|NRF54|RESONATOR|CSTCE|CSTNE|CSTLS|CERALOCK|AWSCR|ZTT/i;
    // Any capacitor to ground counts here, whatever its value says (blank, DNP, CF1): its place is there.
    const anyCap = b.parts.filter((p) => /^C(?!ON|N\d)[A-Z_]*\d/i.test(p.ref) && p.pads.some((q) => sig.includes(q.net)) && p.pads.some((q) => GND.test(base(q.net))));
    const bare = sig.filter((n) => !anyCap.some((c) => c.pads.some((q) => q.net === n)));
    if (bare.length && !sig.some((n) => (railVolts(n) ?? 0) > 0) && !INSIDE.test(`${y.value} ${y.lib} ${chips.map((p) => p.value).join(' ')}`) && !(y.pads.length === 3 && y.pads.some((q) => GND.test(base(q.net))))) {
      out.push({ rule: 'clocks', severity: 'warn', title: `${name}: ${bare.length === 2 ? 'no load capacitors' : `no load capacitor on ${base(bare[0])}`}`, detail: `${bare.length === 2 ? 'Neither crystal pin has' : `${base(bare[0])} has no`} a capacitor to ground. A crystal oscillates at its marked frequency only with its load capacitance (CL on its datasheet) across it: about 2 × (CL − 3 pF) on each pin, 12 to 22 pF for most. Without it, it runs fast or does not start. Unless ${chip ? `${chip.ref} (${chip.value})` : 'the chip'} has the capacitors inside (its datasheet says), add them${bare.length === 2 ? ', one per pin,' : ''} right at the crystal.`, nets: bare, at: ypads[0].at });
    }
    // A load capacitor in nanofarads: a picofarad value typed in the wrong unit (22n for 22p). That much load stops the oscillator.
    for (const c of anyCap) {
      const f = farads(c.value);
      if (f === null || f < 1e-9 || f > 1e-6 || /DNP|DNF|NC|NOPOP/i.test(c.value)) continue;
      const cp = c.pads.find((q) => sig.includes(q.net))!;
      out.push({ rule: 'clocks', severity: 'fail', title: `${name}: load capacitor ${c.ref} is ${c.value}`, detail: `${c.ref} (${c.value}) loads ${base(cp.net)} to ground. Crystal load capacitors are picofarads, 12 to 22 pF for most (2 × (CL − 3 pF)); ${c.value} is about a thousand times that, and the oscillator cannot drive it, so the crystal never starts. A pF value entered as nF? Use the value from the crystal's CL.`, nets: [cp.net], at: c.at });
    }
    for (const c of loads) {
      const cp = c.pads.find((q) => sig.includes(q.net))!;
      const d = Math.min(...ypads.filter((q) => q.net === cp.net).map((q) => dist(q.at, cp.at)));
      if (d > 7) out.push({ rule: 'clocks', severity: 'warn', title: `${name}: load capacitor ${c.ref} ${d.toFixed(1)} mm away`, detail: `${c.ref} (${c.value}) is a load capacitor of the crystal, but sits ${d.toFixed(1)} mm from its pin. The capacitors belong right at the crystal, their ground ends close together and straight into the ground plane, so the loop stays small and the trace between them adds as little stray capacitance as possible.`, nets: [cp.net], at: cp.at });
    }
    // Other signals under the crystal: on its own layer and the one next to it.
    const xs = ypads.map((q) => q.at.x), ysx = ypads.map((q) => q.at.y), m = 0.4;
    const [x0, y0, x1, y1] = [Math.min(...xs) - m, Math.min(...ysx) - m, Math.max(...xs) + m, Math.max(...ysx) + m];
    const top = y.side === 'F', near = top ? b.copper.slice(0, 2) : b.copper.slice(-2);
    const under = [...new Set(b.tracks.filter((t) => near.includes(t.layer) && t.net && !sig.includes(t.net) && !GND.test(base(t.net)) && !isPower(base(t.net)) && !reach.includes(t.net) && segHitsBox(t.a, t.b, x0, y0, x1, y1)).map((t) => `${base(t.net)} on ${t.layer}`))];
    if (under.length) out.push({ rule: 'clocks', severity: 'warn', title: `${name}: ${under.length === 1 ? 'a signal runs' : `${under.length} signals run`} under it`, detail: `${under.slice(0, 4).join(', ')}${under.length > 4 ? ` and ${under.length - 4} more` : ''} pass${under.length === 1 ? 'es' : ''} under the crystal. Its pins sit at high impedance: a signal right below couples straight into the oscillator and shows up as jitter or a wrong frequency. Keep the area under the crystal clear, with solid ground on the layer below.`, nets: sig, at: ypads[0].at });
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
const EXT_ANTENNA = /WROOM-32U|-1U\b|-1U[-_]|-IE\b|-IE[-_]|MINI-1U|NODEMCU|DEVKIT|-U[-_]N/i;

/**
 * Copper under a module's printed antenna: a ground pour or traces there detune it and cut its range,
 * often by half or more. Espressif's module guides ask for no copper under the antenna on any layer, the
 * antenna at the board edge or over it, and a clear area around it.
 */
export function antennas(b: Board): Finding[] {
  const out: Finding[] = [];
  const copper = b.zones.filter((z) => b.copper.includes(z.layer));
  for (const m of b.parts.filter((p) => PCB_ANTENNA.test(`${p.lib} ${p.value}`) && !EXT_ANTENNA.test(`${p.lib} ${p.value}`) && p.pads.length >= 10)) {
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
const LDO = /AMS1117|LM1117|AP211[2-4]|XC62(06|10|20)|MIC52(05|19)|MIC5504|RT90(13|80)|LP5907|LP2985|LP38\d{2}|TLV7(0\d{3}|1\d{2,3}|3[3-9]|4\d|5\d|6\d)|TPS7A|MCP170[0-3]|MCP1711|HT7[35]\d\d|ME62(06|11)|SPX3819|L?D1117|LDL1117|NCP1117|L78|LM78|LM317|AP73(33|61)|BL8555|SGM20(19|36)|RT9193|AZ1117|LP2992|LDO/i;

/**
 * Regulators. A buck converter (a chip pin driving an inductor whose other end is a rail): its input
 * capacitor right at the input pin, where the switched current flows (TI SLVA638), the inductor close to
 * the switch pin so the switch node stays small, and the feedback trace away from the switch node. An LDO:
 * a capacitor of 1 µF or more at its input and its output, which most need to stay stable.
 */
export function regulators(b: Board): Finding[] {
  const out: Finding[] = [];
  const two = (p: Part) => p.pads.filter((q) => q.net).length === 2;
  const gndCaps = b.parts.filter((p) => /^C\d+/.test(p.ref) && two(p) && p.pads.some((q) => GND.test(base(q.net))));
  const capsOn = (net: string, min = 0) => gndCaps.filter((c) => c.pads.some((q) => q.net === net) && (farads(c.value) ?? 1e-6) >= min);
  const nearest = (net: string, pins: Pad[], min = 0) => {
    let d = Infinity, ref = '';
    for (const c of capsOn(net, min)) for (const q of c.pads.filter((x) => x.net === net)) for (const p of pins) if (dist(p.at, q.at) < d) { d = dist(p.at, q.at); ref = c.ref; }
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
        seen.add(`${ic.ref}|${L.ref}`);
        const name = `${ic.ref} (${ic.value})`;
        // The input: a pin net, not the switch node, the output or ground, carrying 1 µF or more to ground.
        // A supply by its name, and the one with the most capacitance when a chip has several (a power-bank
        // chip's VOUT pins are outputs).
        const supply = (n: string) => isPower(base(n)) || /VIN|VBUS|VBAT|VSYS|PVIN|VCC|VDD|\d+V\d*|^\+/i.test(base(n));
        const tot = (n: string) => capsOn(n, 1e-6).reduce((x, c) => x + (farads(c.value) ?? 1e-6), 0);
        const vin = [...new Set(ic.pads.map((q) => q.net))].filter((n) => n && n !== sw.net && n !== o.net && !outputs.has(n) && !GND.test(base(n)) && supply(n) && !/OUT|EN$|ENABLE|PG$|PGOOD/i.test(base(n)) && capsOn(n, 1e-6).length).sort((x, y) => tot(y) - tot(x)).slice(0, 1);
        // No supply pin with 1 µF on it: the input pin itself (VIN, PVIN, IN, or typed power_in), bare.
        if (!vin.length) {
          const inPin = ic.pads.find((q) => q.net && q.net !== sw.net && q.net !== o.net && !GND.test(base(q.net)) && supply(q.net) && (/^(P?VIN|IN|VCC|VDD|PVDD|VS)\d*$/i.test(q.fn ?? '') || (q.type === 'power_in' && !outputs.has(q.net))) && !/EN|FB|BST|BOOT/i.test(q.fn ?? ''));
          if (inPin && !capsOn(inPin.net, 1e-6).length) {
            const small = capsOn(inPin.net).length;
            out.push({ rule: 'power', severity: small ? 'warn' : 'fail', title: `${name}: no input capacitor on ${base(inPin.net)}`, detail: `${small ? `Only capacitors under 1 µF sit on ${base(inPin.net)}` : `No capacitor sits on ${base(inPin.net)}`}, the input of ${ic.ref}${inPin.fn ? ` (${inPin.fn})` : ''}. A buck converter draws its input current in pulses as fast as it switches: without a few µF of ceramic right at the pin, the input rings and dips with every edge, the chip can reset or fail to regulate, and the board radiates. The datasheet gives the value (typically 10 µF, plus 100 nF at the pin).`, nets: [inPin.net], at: inPin.at });
          }
        }
        for (const n of vin) {
          const near = nearest(n, ic.pads.filter((q) => q.net === n), 1e-7);
          if (near.d > 5) out.push({ rule: 'power', severity: near.d > 10 ? 'fail' : 'warn', title: `${name}: input capacitor ${near.ref} ${near.d.toFixed(1)} mm from its ${base(n)} pin`, detail: `A buck converter's input capacitor carries the switched current: every cycle the current jumps between the capacitor and the chip, through the input pin and back through ground. ${near.d.toFixed(1)} mm of trace in that loop adds inductance that rings at each edge and radiates. Put a ceramic capacitor (100 nF to 10 µF) right at the ${base(n)} pin, its ground pad straight to the chip's ground with vias (TI SLVA638).`, nets: [n], at: ic.pads.find((q) => q.net === n)!.at });
        }
        const dL = Math.min(...swPins.map((q) => Math.min(dist(q.at, a.at), dist(q.at, c.at))));
        if (dL > 6) out.push({ rule: 'power', severity: dL > 10 ? 'warn' : 'info', title: `${name}: inductor ${L.ref} ${dL.toFixed(1)} mm from the switch pin`, detail: `The switch node (${base(sw.net)}) swings the full input voltage at every edge: the longer the copper between the switch pin and the inductor, the more it radiates and couples into nearby traces. Put ${L.ref} right next to the switch pin and keep the switch node short and small.`, nets: [sw.net], at: swPins[0].at });
        // Feedback: a pin net on a divider from the output to ground, or named FB. Its traces should keep
        // away from the switch node and from under the inductor.
        const rs = b.parts.filter((p) => /^R\d+/.test(p.ref) && two(p));
        const fb = [...new Set(ic.pads.map((q) => q.net))].filter((n) => n && (/(^|_)V?FB\d?$/i.test(base(n)) || (rs.some((r) => r.pads.some((q) => q.net === n) && r.pads.some((q) => q.net === o.net)) && rs.some((r) => r.pads.some((q) => q.net === n) && r.pads.some((q) => GND.test(base(q.net)))))));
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
    const nets = [...new Set(ic.pads.filter((q) => q.net && (isPower(base(q.net)) || /VBUS|VIN|VOUT|VBAT|VSYS|^\+/i.test(base(q.net)) || powerPin(q))).map((q) => q.net))].filter((n) => !GND.test(base(n)) && !/EN$|ENABLE|_EN\d?$|PG$|PGOOD|NR$|BYP/i.test(base(n)));
    // A capacitor just past a 0 Ω link or a bridged solder jumper at the pin counts as at the pin.
    const linked = (n: string) => [n, ...b.parts.filter((p) => two(p) && p.pads.some((q) => q.net === n) && ((/^R\d/.test(p.ref) && ohms(p.value) === 0) || (/^(JP|SJ)\d/i.test(p.ref) && /Bridged|Closed|SHORT/i.test(`${p.value} ${p.lib}`)))).map((p) => p.pads.find((q) => q.net !== n)!.net)];
    for (const n of nets) {
      const pins = ic.pads.filter((q) => q.net === n);
      const near = linked(n).map((m) => nearest(m, pins, 4.7e-7)).reduce((a, x) => (x.d < a.d ? x : a));
      if (near.d > 10) out.push({ rule: 'power', severity: 'warn', title: `${ic.ref} (${ic.value}): ${isFinite(near.d) ? `nearest capacitor on ${base(n)} ${near.d.toFixed(1)} mm away` : `no capacitor on ${base(n)}`}`, detail: `An LDO needs a capacitor at its input and one at its output, close to the pins: most are only stable with a minimum output capacitance (often 1 µF or more, some 10 µF; the AMS1117 asks for 22 µF on its output), and the input capacitor holds the supply up through load steps. ${isFinite(near.d) ? `${near.ref} is ${near.d.toFixed(1)} mm from the ${base(n)} pin` : `${base(n)} has no capacitor of 0.47 µF or more to ground`}: check the datasheet's minimum and put it right at the pin.`, nets: [n], at: ic.pads.find((q) => q.net === n)!.at });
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
  const res = b.parts.filter((p) => /^R\d+/.test(p.ref) && two(p));
  const caps = b.parts.filter((p) => /^C\d+/.test(p.ref) && two(p));
  const other = (p: Part, n: string) => p.pads.find((q) => q.net && q.net !== n)?.net ?? '';
  const toGnd = (n: string, list: Part[]) => list.filter((p) => p.pads.some((q) => q.net === n) && GND.test(base(other(p, n))));
  const toRail = (n: string, list: Part[]) => list.filter((p) => p.pads.some((q) => q.net === n) && isPower(base(other(p, n))));
  // Power pins with nothing on them (connectors, test points and mounting pads aside).
  // Dev boards and modules soldered on (a Pi Pico, a Pro Micro) are left out: their optional supply pins
  // (ADC_VREF, 3V3_EN, VBUS) are often left open on purpose.
  const MODULE = /RPI_PICO|(^|[^A-Z])PICO([^A-Z]|$)|PRO_?MICRO|ELITE-?C|NICE.?NANO|NODEMCU|DEVKIT|ZERO|XIAO|TTGO|LILYGO|WEMOS|D1.?MINI|ARDUINO|TEENSY|FEATHER|QT.?PY|KB2040|BLACK.?PILL|BLUE.?PILL|BREAKOUT|MODULE|WROOM|WROVER|MINI-1|COMPUTE|CM[345]|SOM/i;
  // A board with no connector, battery or regulator output is a fragment (a test, a module): nothing to feed from.
  const fedAtAll = b.parts.some((p) => /^(J|P|CN|BT|PS|USB)\d/i.test(p.ref) || p.pads.some((q) => q.type === 'power_out' && (railVolts(q.net) ?? 0) > 0));
  // A part with no net on any pad was placed but never wired (not yet updated from the schematic): DRC's parity check covers it.
  // The footprint's own name, not its library's: a project library named CM5CarrierV2 says nothing about each part.
  for (const ic of b.parts.filter((p) => /^(U|IC)\d+/.test(p.ref) && !MODULE.test(ident(p)) && p.pads.some((q) => q.net))) {
    // KiCad 6 and later type the pins; a KiCad 5 file has only their names, so a supply pin is known by name.
    // Symbols often type supply and ground pins passive (a TPD8S009's GND, an HD3SS3220's VCC33): those count by name.
    const SUPPLY_NAME = /^(A|D|P|IO)?V(CC|DD)(A|IO|Q|CORE|INT|AUX|PLL)?\d*$|^VBAT$|^VDDA$|^VREF\+?$|^(A|D|P)?GND[AD]?\d*$|^VSS[AD]?\d*$/;
    const supply = (q: Pad) => q.type === 'power_in' || ((!q.type || q.type === 'passive') && SUPPLY_NAME.test(pinName(q)));
    const bad = ic.pads.filter((q) => supply(q) && open(q.net) && !flagged(q.net) && !/^NC$|^DNC$|^N\.?C\.?$|^VPP_FAST$/i.test(pinName(q)));
    // A supply pin on a net no other part is on: the rail's label is spelled another way (+3.3V for +3V3), or
    // the wire never reached it, so the pin is powered by nothing. Output pins of the chip on the same net
    // (a regulator's own VOUT, an internal LDO pin) count as a source.
    const stranded = !fedAtAll ? [] : ic.pads.filter((q) => q.type === 'power_in' && !open(q.net) && !flagged(q.net) && !GND.test(base(q.net))
      && !b.parts.some((p) => p !== ic && p.pads.some((x) => x.net === q.net))
      && !ic.pads.some((x) => x.net === q.net && x.type && x.type !== 'power_in' && x.type !== 'passive')
      && !b.zones.some((z) => z.net === q.net));
    if (stranded.length) {
      const nets = [...new Set(stranded.map((q) => q.net))];
      const near = (n: string) => { const v = railVolts(n); return v ? b.nets.filter((m) => m !== n && railVolts(m) === v && b.parts.some((p) => p.pads.some((x) => x.net === m))).map(base) : []; };
      const alike = [...new Set(nets.flatMap(near))];
      out.push({ rule: 'mcu', severity: 'fail', title: `${ic.ref} (${ic.value}): ${nets.map(base).join(', ')} ${nets.length === 1 ? 'reaches' : 'reach'} no other part`, detail: `${[...new Set(stranded.map((q) => pinName(q) || q.num))].slice(0, 6).join(', ')} on ${ic.ref} ${stranded.length === 1 ? 'is a power pin' : 'are power pins'} on ${nets.map(base).join(', ')}, which no regulator, connector or capacitor is on, so nothing feeds ${stranded.length === 1 ? 'it' : 'them'}.${alike.length ? ` The board has ${alike.slice(0, 3).join(', ')} at the same voltage: if that is the rail meant, the label is spelled differently and the two are not connected.` : ' Usually a net label spelled differently from the rail it means.'}`, nets, at: stranded[0].at });
    }
    if (!bad.length || bad.length === ic.pads.filter((q) => supply(q)).length && bad.length > 8) continue;
    const gndOnly = bad.every((q) => /^(GND|VSS|EP|PAD|AGND|DGND|PGND)/.test(pinName(q)));
    const names = [...new Set(bad.map((q) => pinName(q) || q.num))];
    out.push({ rule: 'mcu', severity: gndOnly ? 'warn' : 'fail', title: `${ic.ref} (${ic.value}): ${bad.length === 1 ? `power pin ${names[0]} is` : `${bad.length} power pins are`} not connected`, detail: `${names.slice(0, 6).join(', ')}${names.length > 6 ? ' and more' : ''} on ${ic.ref} ${bad.length === 1 ? 'is a power pin' : 'are power pins'} with no net. Every supply and ground pin has to be connected: a chip fed through some of its pins only can run hot, misbehave or not start, and an analog supply pin (VDDA, AVDD) left open stops its ADC or PLL. ERC flags this too; check it was not waived.`, nets: [], at: bad[0].at });
  }
  // Radio modules (an ESP32 WROOM or MINI, a u-blox NINA): the supply pin left open leaves the module dead,
  // and one of its ground pins open is a ground the RF layout counts on. Dev boards (a Pico, a D1 mini) are
  // left out: their spare ground and supply pins are often left open on purpose.
  const RADIO = /WROOM|WROVER|-MINI-\d|ESP32-[A-Z]\d-MINI|ESP-?12|NINA-|ANNA-|BMD-3|MDBT|RAK\d{4}|SARA-|LARA-/i;
  for (const m of b.parts.filter((p) => /^(U|IC|M|MOD)\d+/i.test(p.ref) && RADIO.test(ident(p)) && !/DEVKIT|NODEMCU|SUPERMINI/i.test(ident(p)))) {
    const byName = new Map<string, Pad[]>();
    for (const q of m.pads) { const n = pinName(q); if (/^(3V3|3\.3V|VDD|VCC|VDD33|VBAT|GND)$/.test(n)) byName.set(n, [...(byName.get(n) ?? []), q]); }
    for (const [n, qs] of byName) {
      const open_ = qs.filter((q) => open(q.net));
      if (!open_.length) continue;
      const dead = open_.length === qs.length;
      if (n !== 'GND' && !dead) continue;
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
      if (wrong && q0.net !== wrong.net) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: BOOT0 net on pad ${wrong.num}${pinName(wrong) ? ` (${pinName(wrong)})` : ''}, not pad ${bp}`, detail: `On ${ic.value}'s package BOOT0 is pin ${bp} (ST datasheet pinout), but ${base(wrong.net)} goes to pad ${wrong.num}. The real BOOT0 pin is ${open(q0.net) ? 'left open, so it floats and the chip may start in its bootloader' : `on ${base(q0.net)}`}, and the boot jumper or pull-down does nothing. Move ${base(wrong.net)} to pin ${bp}.`, nets: [wrong.net], at: wrong.at });
      else if (!named && open(q0.net) && !wrong) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: BOOT0 (pad ${bp}) is floating`, detail: `On ${ic.value}'s package pin ${bp} is BOOT0 (ST datasheet pinout), and it has no net. Left open it floats, and the chip can start in its built-in bootloader instead of your program at random. Tie it to ground through 10 kΩ (with a button or jumper to 3.3 V if you want to enter the bootloader).`, nets: [], at: q0.at });
    }
    // BOOT0: tied low through a resistor (or straight to ground), or the chip may start in its bootloader.
    for (const q of ic.pads.filter((x) => /(^|[-/])BOOT0($|[-/])/.test(pinName(x)))) {
      if (open(q.net)) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: BOOT0 is floating`, detail: `BOOT0 picks where the chip boots from at reset: left open, it floats, and the chip can start in its built-in bootloader instead of your program, at random. Tie it to ground through a 10 kΩ resistor (with a button or jumper to 3.3 V if you want to reach the bootloader).`, nets: [], at: q.at });
      else if ((railVolts(q.net) ?? 0) > 1) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: BOOT0 tied to ${base(q.net)}`, detail: `BOOT0 sits straight on ${base(q.net)}: the chip reads it high at every reset and starts its built-in bootloader, never your program. Tie BOOT0 to ground through 10 kΩ, with a button or jumper to 3.3 V to reach the bootloader when you need it.`, nets: [q.net], at: q.at });
      else if (!GND.test(base(q.net)) && !toGnd(q.net, res).length && !b.parts.some((p) => /^(U|IC)\d+/.test(p.ref) && p !== ic && p.pads.some((x) => x.net === q.net))) out.push({ rule: 'mcu', severity: 'warn', title: `${name}: BOOT0 has no pull-down`, detail: `BOOT0 (${base(q.net)}) has no resistor to ground. If nothing holds it low (a button or jumper alone does not, when open), it floats and the chip can start in its bootloader. Add 10 kΩ to ground.`, nets: [q.net], at: q.at });
    }
    // VCAP: the core regulator's output, which needs its capacitor (ST asks for 2.2 µF, low ESR).
    for (const q of ic.pads.filter((x) => /^VCAP/.test(pinName(x)))) {
      if (open(q.net) || !toGnd(q.net, caps).length) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: ${pinName(q)} has no capacitor`, detail: `${pinName(q)} is the output of the chip's internal core regulator. Without its capacitor to ground (ST asks for 2.2 µF ceramic, or 4.7 µF on some parts: see the datasheet) the core supply is unstable and the chip does not run. Put the capacitor right at the pin.`, nets: open(q.net) ? [] : [q.net], at: q.at });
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
      const v = ups.map((r) => ohms(r.value) ?? 0);
      if (!ups.length) out.push({ rule: 'mcu', severity: 'fail', title: `${name}: no pull-up on USB D+`, detail: `The STM32F103 has no pull-up on D+ inside: the host only sees a full-speed device when D+ is pulled to 3.3 V through 1.5 kΩ. Without it the board never enumerates. Add 1.5 kΩ from D+ to 3.3 V (or to a GPIO, to control connection).`, nets: [q.net], at: q.at });
      else if (v.every((x) => x < 1.2e3 || x > 1.8e3)) out.push({ rule: 'mcu', severity: 'warn', title: `${name}: D+ pull-up is ${fmt(v[0])}, not 1.5 kΩ`, detail: `USB asks for 1.5 kΩ on D+ (the "Blue Pill" boards shipped with 10 kΩ, and some hosts then fail to see the device). ${ups[0].ref} is ${ups[0].value}: change it to 1.5 kΩ.`, nets: [q.net], at: ups[0].at });
    }
  }
  // ESP32 EN (CHIP_PU): a pull-up and a capacitor to ground, so the chip leaves reset after the supply settles.
  for (const m of b.parts.filter((p) => /ESP32|ESP8266|WROOM|WROVER|MINI-1/i.test(`${p.lib} ${p.value}`) && !/NODEMCU|DEVKIT/i.test(`${p.lib} ${p.value}`))) {
    for (const q of m.pads.filter((x) => /^(EN|CHIP_PU|CHIP_EN)$/.test(pinName(x)))) {
      const name = `${m.ref} (${m.value})`;
      if (open(q.net)) { out.push({ rule: 'mcu', severity: 'fail', title: `${name}: EN is not connected`, detail: `EN (CHIP_PU) holds the chip in reset while low. Left open it floats and the chip may not start. Pull it to 3.3 V through 10 kΩ with 1 µF to ground (Espressif's reference design).`, nets: [], at: q.at }); continue; }
      if (isPower(base(q.net))) continue;
      // Driven by another chip (an FPGA or MCU that resets it, a supervisor): its reset timing is that chip's job.
      const driven = viaSeries(b, q.net);
      if (b.parts.some((p) => p !== m && /^(U|IC)\d/.test(p.ref) && p.pads.length >= 5 && p.pads.some((x) => driven.has(x.net)))) continue;
      const cap = toGnd(q.net, caps).some((c) => (farads(c.value) ?? 1e-6) >= 1e-7), up = toRail(q.net, res).length > 0;
      // No pull-up at all: EN floats, and with its capacitor it sits at 0 V, holding the chip in reset for good.
      // A pull-up to the module's own 3.3 V pin, or to a regulator's output, counts whatever the net is called.
      const own = new Set(m.pads.filter((x) => /^(3V3|3\.3V|VDD|VCC|VDD33|VDD3P3)$/i.test(pinName(x))).map((x) => x.net));
      const supplied = (n: string) => own.has(n) || (railVolts(n) ?? 0) >= 2.5 || b.parts.some((p) => p.pads.some((x) => x.net === n && x.type === 'power_out'));
      const pulled = up || res.some((p) => p.pads.some((x) => x.net === q.net) && supplied(other(p, q.net)));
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
export const CONNECTOR = (p: Part) => /^(J|P|CN|CON|TP|USB|EXT|UEXT|HDR|JTAG|SWD|PROG)\d/i.test(p.ref) || /Connector|TestPoint|Test_?Point|PinHeader|PinSocket|Conn_|Tag-?Connect|TC20[3-5]0|JTAG|SWD|Pogo|HN\dx\d|Header/i.test(p.lib);
export const USB_UART = /CH34[0-3]|CH910\d|CP210\d|CP2104|FT23[01]X|FT232R|FT2232|FT4232|PL2303|MCP2200|MCP2221/i;
/** Dev boards and modules that carry their own USB and programmer: not bare chips. */
export const DEVBOARD = /XIAO|-ZERO|ZERO\b|PICO|SEEED|DEVKIT|SUPERMINI|NODEMCU|PRO.?MICRO|NICE.?NANO|TTGO|-DIP\b|\bDIP\b|FEATHER|ITSYBITSY|QT.?PY|LOLIN|WEMOS/i;
/** A chip's identity: its value and footprint name (not the library nickname, which can be a project name). */
export const ident = (p: Part) => `${p.value} ${p.lib.split(':').pop()}`;
/** A pin's names: symbols often join alternate functions with a slash (GPIO1/U0TXD/CLK_OUT3). */
export const pinNames = (q: { fn?: string }) => (q.fn ?? '').toUpperCase().replace(/_\{([^}]*)\}/g, '$1').replace(/^NC\((.*)\)$/, '$1').split(/[/,\s]+/).map((t) => (/^VCAP_\d$/.test(t) ? t : t.replace(/_\d+$/, ''))).filter(Boolean);
const pinIs = (q: { fn?: string }, re: RegExp) => pinNames(q).some((t) => re.test(t));
export const rail = (n: string) => !!n && !GND.test(base(n)) && (isPower(base(n)) || /(^|_)(VCC|VDD|VIO|VDDIO|3V3|1V8|2V5|5V|VREF)(_|$)|I2C_VCC/i.test(base(n)));
const isRes = (p: Part) => /^(R|RN|RA|RM|RP)\d/.test(p.ref);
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

/**
 * Whether the board can be programmed: an STM32's SWD pins (PA13, PA14), USB or UART bootloader pins
 * reaching a connector, test point or another chip; an RP2040's USB or SWD; an ESP32's native USB, or its
 * UART0 with IO0 for the download mode. A board nobody can flash is a dead board.
 */
export function programming(b: Board): Finding[] {
  const out: Finding[] = [];
  const reaches = (ic: Part, names: RegExp, ok: (p: Part) => boolean) => {
    const pins = ic.pads.filter((q) => pinIs(q, names) && live(q.net));
    if (!pins.length) return false;
    return pins.some((q) => { const ns = viaSeries(b, q.net); return b.parts.some((p) => p !== ic && ok(p) && p.pads.some((x) => ns.has(x.net))); });
  };
  const chip = (p: Part) => /^(U|IC)\d/.test(p.ref) && p.pads.length >= 6 && !ESD.test(ident(p));
  const any = (p: Part) => CONNECTOR(p) || chip(p);
  // A USB line reaches a port when it meets a connector, a hub or switch, or the port's ESD array (some boards plug in by PCB fingers, with no connector part).
  const usbEnd = (p: Part) => CONNECTOR(p) || chip(p) || ESD.test(ident(p));
  const usbOk = (ic: Part, dp: RegExp, dm: RegExp) => reaches(ic, dp, usbEnd) && reaches(ic, dm, usbEnd);
  for (const ic of b.parts.filter((p) => /^(U|IC)\d/.test(p.ref) && p.pads.some((q) => q.fn) && !DEVBOARD.test(ident(p)))) {
    const v = ident(ic), name = `${ic.ref} (${ic.value})`;
    let ok: boolean | null = null, how = '';
    if (/STM32/i.test(v)) {
      ok = (reaches(ic, /^PA13$|^SWDIO$/, any) && reaches(ic, /^PA14$|^SWCLK$/, any)) || usbOk(ic, /^PA12$/, /^PA11$/) || (reaches(ic, /^PA9$/, any) && reaches(ic, /^PA10$/, any));
      how = 'Bring SWDIO (PA13), SWCLK (PA14), NRST and ground to a header or test pads for an ST-Link; or use the USB or UART bootloader (USB on PA11/PA12, or UART on PA9/PA10), with BOOT0 reachable.';
    } else if (/RP2040|RP2350/i.test(v)) {
      ok = usbOk(ic, /^USB_DP$/, /^USB_DM$/) || (reaches(ic, /^SWCLK$/, any) && reaches(ic, /^SWD(IO)?$/, any));
      how = 'Bring USB_DP and USB_DM to a USB connector (with QSPI_SS reachable for the BOOTSEL button), or SWCLK and SWD to a header or test pads.';
    } else if (/ESP32|ESP8266|WROOM|WROVER/i.test(v)) {
      const native = /S2|S3|C3|C5|C6|H2|P4/i.test(ic.value);
      const usb = native && usbOk(ic, /^(USB_D\+|IO20|GPIO20|IO19|GPIO19)$/, /^(USB_D-|IO19|GPIO19|IO18|GPIO18)$/);
      const uartEnd = (p: Part) => CONNECTOR(p) || USB_UART.test(ident(p));
      const uart = reaches(ic, /^(TXD0?|U0TXD)$/, uartEnd) && reaches(ic, /^(RXD0?|U0RXD)$/, uartEnd)
        && reaches(ic, /^(IO0|GPIO0|IO9|GPIO9|BOOT)$/, (p) => uartEnd(p) || /^(SW|S|BTN|K|B)\d/i.test(p.ref) || /^(Q|T)\d/.test(p.ref) || /^D\d/.test(p.ref) || p.pads.some((x) => GND.test(base(x.net))));
      // Behind another chip (an FPGA or MCU passes the UART through and drives IO0): it programs the module.
      const bridged = reaches(ic, /^(TXD0?|U0TXD)$/, chip) && reaches(ic, /^(RXD0?|U0RXD)$/, chip) && reaches(ic, /^(IO0|GPIO0|IO9|GPIO9|BOOT)$/, chip);
      ok = usb || uart || bridged;
      how = native ? 'Bring its native USB (D+ and D-) to a USB connector, or UART0 (TXD0, RXD0) to a header or a USB-UART chip with the boot pin (IO0, or IO9 on the C3) on a button or the chip\'s auto-reset.' : 'Bring UART0 (TXD0, RXD0) to a header or a USB-UART chip (CH340, CP2102), with IO0 on a BOOT button or the auto-reset transistors, and EN on a RESET button.';
    }
    if (ok === false) out.push({ rule: 'mcu', severity: 'warn', title: `${name}: no way to program it found`, detail: `None of ${ic.ref}'s programming paths reaches a connector, a test point or another chip on this board. A blank chip that cannot be flashed makes the whole board a brick. ${how}`, nets: [], at: ic.at });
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
/** Parts that may carry an I2C bus's pull-ups on their far side: level shifters, switches and muxes, modules and board connectors. */
const ELSEWHERE = /PCA951[57]|TCA951[57]|TCA4311|LTC4311|P82B|TXS0|TXB0|NTS0|NTB0|PCA930|PCA954|TCA954|PI4MSD|LSF0|TXU0|GTL200|TS3USB|TS5A|MAX1484|SOM|BREAKOUT|QWIIC|STEMMA|CONN|SODIMM|M\.2/i;
/** Microcontroller modules and dev boards: the bus master, with no I2C pull-ups of their own (an ESP32-WROOM, a Pico, a XIAO). */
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
  for (const net of b.nets.filter((n) => I2C.test(base(n).toUpperCase()) && !/I3C/i.test(n))) {
    if (seen.has(net)) continue;
    const ns = viaSeries(b, net, 47e3);
    ns.forEach((n) => seen.add(n));
    const on = b.parts.filter((p) => p.pads.some((q) => ns.has(q.net)));
    const chips = on.filter((p) => /^(U|IC)\d/.test(p.ref) && p.pads.length >= 4);
    if (on.length < 2 || res.some((r) => r.pads.some((q) => ns.has(q.net)) && r.pads.some((q) => rail(q.net)))) continue;
    // Displays name their SPI data and clock pins SDA and SCL: a DC or CS line beside them gives it away.
    const pre = base(net).toUpperCase().replace(/S(DA|CL)\d*$/, '');
    if (pre && b.nets.some((n) => [`${pre}DC`, `${pre}CS`, `${pre}RS`, `${pre}MOSI`].includes(base(n).toUpperCase()))) continue;
    // A resistor from the line to ground and none to a rail: a pull-up drawn to the wrong net. The line can never go high.
    const down = res.find((r) => r.pads.some((q) => ns.has(q.net)) && r.pads.some((q) => GND.test(base(q.net))) && (ohms(r.value) ?? 0) >= 470);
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
    const module = on.some((p) => /^(SW|JP|S)\d/.test(p.ref) || (!plain(p) && !mcu(p) && (ELSEWHERE.test(ident(p)) || DEVBOARD.test(ident(p)))));
    const own = on.filter((p) => mcu(p) || (chips.includes(p) && !ELSEWHERE.test(ident(p)) && !DEVBOARD.test(ident(p)) && !CONNECTOR(p)));
    const off = module || (on.some(CONNECTOR) && own.length < 2);
    out.push({ rule: 'basics', severity: off ? 'info' : 'warn', title: `${base(net)}: no I2C pull-up`, detail: `I2C lines are open drain: every part only pulls them low, and a resistor to the supply pulls them high. ${base(net)} has none on this board, so the bus cannot work${off ? ', unless a module, a level shifter or a board on the connector carries the pull-ups' : ''}. Microcontrollers' internal pull-ups (30 to 50 kΩ) are too weak for anything but a slow, short bus. Add 2.2 to 4.7 kΩ to the bus supply on SDA and SCL.`, nets: [...ns], at: chips[0].pads.find((q) => ns.has(q.net))?.at });
  }
  // LEDs: two-terminal parts named LED, with no resistor, driver or transistor on either side.
  const driver = (p: Part) => /^(U|IC)\d/.test(p.ref) && /LED|TLC59|IS31|PCA96|AL\d{4}|LM3\d{3}|PT4115|BCR\d|NSI\d|CAT4|ULN|TPIC/i.test(ident(p));
  for (const led of b.parts.filter((p) => /^(D|LED|DS)\d/i.test(p.ref) && two(p) && /LED/i.test(ident(p)) && !/WS28|SK68|APA10|SK98|NEOPIXEL/i.test(ident(p)))) {
    const nets = led.pads.filter((q) => q.net).map((q) => q.net);
    const others = (n: string) => b.parts.filter((p) => p !== led && p.pads.some((q) => q.net === n));
    if (nets.some((n) => others(n).some((p) => isRes(p) || /^(Q|T|FB|L)\d/.test(p.ref) || driver(p) || /^(D|LED|DS)\d/.test(p.ref)))) continue;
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
