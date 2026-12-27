// Voltages a pin cannot take, and a crystal loaded for another: a pull-up to 5 V on a 3.3 V-only chip
// (an ESP32 or RP2040 on a 5 V I2C bus), a divider that puts more than a chip's supply on its ADC pin (a
// battery or VBUS sense at the wrong ratio), and load capacitors far from what the crystal is cut for.
import type { Board, Part, Pad } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { ohms, farads, pinNames, ident, DEVBOARD } from './design';
import { railVolts } from './ratings';
import { fixedVolts } from './values';

const fmtR = (r: number) => (r >= 1e3 ? `${+(r / 1e3).toPrecision(3)} kΩ` : `${Math.round(r)} Ω`);
const live = (n: string) => !!n && !/^unconnected-/i.test(n);
const nets = (p: Part) => [...new Set(p.pads.map((q) => q.net).filter(live))];
const on = (p: Part, n: string) => p.pads.some((q) => q.net === n);
const SENSE = /(_PG(_|$)|PGOOD|PWR_?GOOD|DET|SENS|SNS|MON|ADC|DIV|MEAS|_FB|LVL|LEVEL)/i;
/** A net's voltage: its name's, or a battery's full charge (4.2 V), or USB's 5 V. */
export const volts = (n: string): number | null => {
  const v = railVolts(n);
  if (v !== null) return v;
  if (/^\+?(VBAT|BAT|VBATT|BATT|BATTERY|LIPO|VCELL)\+?$/i.test(base(n))) return 4.2;
  // A sense or detect tap (VBUS_DET, VBUS_SENSE) is the divided-down copy, not the rail.
  if (/VBUS/i.test(base(n)) && !SENSE.test(base(n))) return 5;
  return null;
};
/** The supply a chip runs from: the highest of the rails its supply pins sit on. */
function vdd(u: Part): number | null {
  const on = u.pads.filter((q) => live(q.net) && !GND.test(base(q.net)) && (q.type === 'power_in' || pinNames(q).some((t) => /^((A|D|IO|U)?V(CC|DD)\w*|VIO|3V3)$/.test(t)))).map((q) => railVolts(q.net));
  const vs = on.filter((v): v is number => v !== null && v > 0);
  // Its core rail, and pins on a rail whose voltage its name does not tell: the highest is not known.
  if (vs.length && Math.max(...vs) <= 1.6 && on.includes(null)) return null;
  // Without a name on any supply pin, the highest rail that reaches the chip. A core rail alone (an iCE40's 1.2 V)
  // says nothing about its pins.
  if (!vs.length && u.named !== 'library' && !u.pads.some((q) => q.type)) vs.push(...u.pads.filter((q) => live(q.net)).map((q) => railVolts(q.net)).filter((v): v is number => v !== null && v > 1.6));
  // Nor does a named core pin (an RP2040's DVDD at 1.1 V) when the voltage of the pins' own supply cannot be read.
  const unread = u.pads.some((q) => live(q.net) && pinNames(q).some((t) => /^(IOVDD|VDDIO|VCCIO|VIO|VDD|VCC|3V3)\w*$/.test(t)) && railVolts(q.net) === null);
  return vs.length && !(unread && Math.max(...vs) < 1.6) ? Math.max(...vs) : null;
}
/** Chips whose pins are not 5 V tolerant (STM32's FT pins are, and are left out). */
// Not the RP2350 (RP235x): its GPIOs are 5 V tolerant while IOVDD is powered (datasheet, "GPIO").
export const LOW_VOLT = /ESP32|ESP8266|WROOM|WROVER|RP2040|NRF5\d|NRF91|SAMD\d|ATSAMD|SAML\d|EFR32|CC13\d\d|CC26\d\d|ICE40|LFE5|ECP5|XC7|ZYNQ|GW1N|BL60\d|BL70\d|W806|CH32V0|RA4M|IMXRT|MIMXRT/i;
const isSignalPin = (q: Pad) => q.type !== 'power_in' && q.type !== 'power_out' && !pinNames(q).some((t) => /^(V(CC|DD)|GND|VSS|AVDD|DVDD|IOVDD|VBAT|VIN|VOUT)/.test(t));

function overVoltage(b: Board): Finding[] {
  const out: Finding[] = [];
  const said = new Set<string>();
  for (const r of b.parts.filter((p) => /^(R|RN)\d/.test(p.ref) && nets(p).length === 2)) {
    for (const sig of nets(r)) {
      const top = nets(r).find((n) => n !== sig)!, vt = railVolts(top);
      if (!vt || vt <= 0 || volts(sig) !== null || GND.test(base(sig))) continue;
      // A resistor to ground as well makes it a divider: judged by its ratio below, not here.
      // The lower half may be two resistors in series, for a value nobody sells.
      const toGround = (n: string, not: Part[], deep: number): boolean => b.parts.some((x) => !not.includes(x) && /^R\d/.test(x.ref) && on(x, n) && nets(x).some((m) => m !== n && (GND.test(base(m)) || (deep > 0 && /^Net-\(/i.test(m) && toGround(m, [...not, x], deep - 1)))));
      if (toGround(sig, [r], 1)) continue;
      for (const u of b.parts.filter((p) => p !== r && LOW_VOLT.test(ident(p)))) {
        const q = u.pads.find((x) => x.net === sig && isSignalPin(x));
        const v = vdd(u) ?? 3.3;
        if (!q || vt <= v + 0.5 || said.has(`${u.ref}|${sig}`)) continue;
        said.add(`${u.ref}|${sig}`);
        out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): ${base(sig)} pulled up to ${vt} V`, detail: `${r.ref} (${r.value}) pulls ${base(sig)} to ${base(top)}, ${vt} V, and ${u.ref}'s ${pinNames(q)[0] ?? q.num} pin is on it. ${u.value} runs at ${v} V and its pins are not ${vt} V tolerant: the pin's protection diode clamps the line and feeds current into ${u.ref}'s supply, slowly damaging it, and the high level is never ${vt} V anyway. Pull up to ${v} V instead; for a ${vt} V part on the same bus use a level shifter (a BSS138 pair or PCA9306 for I2C).`, nets: [sig, top], at: q.at });
      }
    }
  }
  return out;
}

/** A divider from a rail to ground whose middle reaches a chip pin at more than the chip's supply. */
function dividers(b: Board): Finding[] {
  const out: Finding[] = [];
  const rs = b.parts.filter((p) => /^R\d/.test(p.ref) && nets(p).length === 2);
  for (const lo of rs.filter((r) => nets(r).some((n) => GND.test(base(n))))) {
    const tap = nets(lo).find((n) => !GND.test(base(n)));
    if (!tap || volts(tap) !== null) continue;
    const highs = rs.filter((r) => r !== lo && on(r, tap) && nets(r).some((n) => n !== tap && (volts(n) ?? 0) > 0));
    if (highs.length !== 1 || rs.filter((r) => on(r, tap)).length !== 2) continue;
    const hi = highs[0], top = nets(hi).find((n) => n !== tap)!, vt = volts(top)!;
    const R1 = ohms(hi.value), R2 = ohms(lo.value);
    if (!R1 || !R2) continue;
    const vtap = (vt * R2) / (R1 + R2);
    for (const u of b.parts.filter((p) => /^(U|IC|M|MOD)\d/i.test(p.ref) && !/LDO|REG|BUCK|BOOST|TPS|LM\d|AMS|AP\d|MP\d|MT\d|SY\d|XL\d|RT\d|LMR|TLV6|TLV7|MCP1/i.test(p.value))) {
      const q = u.pads.find((x) => x.net === tap && isSignalPin(x));
      // Logic with 5.5 V tolerant inputs (74LVC, 74LV-A, 74AHC, 74LVT) takes up to 5.5 V on any supply, and so do
      // the I/O expanders with 5 V tolerant ports (TCA9535, PCA9555, TCA6416).
      const v = vdd(u) === null ? null : /74(LVC|LV\d+A|AHCT?|LVT|ALVC)|SN74LV\d+A|(TCA|PCA)(95[35][4-9]|64(08|16|24))/i.test(u.value) ? Math.max(vdd(u)!, 5.2) : vdd(u);
      if (!q || !v || vtap <= v + 0.3) continue;
      // An I2C line's pull-up beside a weak pull-down (2.2k and 1M) is no divider: open-drain pins take the bus supply.
      if (R2 > 50 * R1 && (/SDA|SCL/i.test(base(tap)) || pinNames(q).some((t) => /^(SDA|SCL)\d?$/.test(t)))) continue;
      out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): ${+vtap.toFixed(2)} V on ${pinNames(q)[0] ?? q.num} from ${base(top)}`, detail: `${hi.ref} (${hi.value}) and ${lo.ref} (${lo.value}) divide ${base(top)} (${vt} V${/BAT/i.test(top) ? ', a charged Li-ion cell' : /VBUS/i.test(top) ? ', USB' : ''}) to ${vtap.toFixed(2)} V on ${base(tap)}, and ${u.ref}'s ${pinNames(q)[0] ?? q.num} pin reads it: above its ${v} V supply. The pin's protection diode clamps it, the reading saturates, and the current flows into ${u.ref}. For at most ${(v * 0.9).toFixed(1)} V at the pin, make ${lo.ref} at most ${fmtR((R1 * v * 0.9) / (vt - v * 0.9))} with ${hi.ref} at ${hi.value}.`, nets: [tap, top], at: q.at });
    }
  }
  return out;
}

/**
 * A crystal's load capacitance (CL, in its value or description) against its capacitors: two equal ones in
 * series, plus about 3 pF of pins and traces. Far off, it runs off frequency or, with a low-CL crystal on
 * 22 pF, may not start.
 */
function crystalLoad(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const y of b.parts.filter((p) => /^(Y|X|XTAL)\d/i.test(p.ref) && !/OSC|TCXO|VCXO|SIT\d|DSC\d/i.test(ident(p)))) {
    const text = `${y.value} ${Object.values(y.props ?? {}).join(' ')}`;
    const cl = text.match(/C\s*-?\s*(?:L|LOAD)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*p\s*F/i) ?? (text.match(/(\d+(?:\.\d+)?)\s*p\s*F/gi)?.length === 1 ? text.match(/(\d+(?:\.\d+)?)\s*p\s*F/i) : null);
    if (!cl) continue;
    const CL = +cl[1];
    if (CL < 4 || CL > 30) continue;
    const sig = nets(y).filter((n) => !GND.test(base(n)));
    if (sig.length !== 2) continue;
    const caps = sig.map((n) => b.parts.filter((c) => /^C\d/.test(c.ref) && on(c, n) && nets(c).some((m) => GND.test(base(m)))).map((c) => farads(c.value)).filter((f): f is number => !!f && f < 1e-9));
    if (caps.some((c) => c.length !== 1)) continue;
    const [c1, c2] = caps.map((c) => c[0] * 1e12);
    const eff = (c1 * c2) / (c1 + c2) + 3;
    const off = (eff - CL) / CL;
    if (Math.abs(off) <= 0.4) continue;
    const want = Math.max(1, Math.round(2 * (CL - 3)));
    out.push({ rule: 'clocks', severity: 'warn', title: `${y.ref} (${y.value.slice(0, 30)}): ${+c1.toFixed(1)} pF loads give ${eff.toFixed(1)} pF, the crystal wants ${CL} pF`, detail: `${y.ref} is cut for a load of ${CL} pF. Its capacitors, ${+c1.toFixed(1)} pF and ${+c2.toFixed(1)} pF, in series with about 3 pF of pins and traces, give it ${eff.toFixed(1)} pF${off > 0 ? ': too much load slows it and lowers the loop gain, and a low-CL crystal may not start' : ': too little load runs it fast'}. Use about ${want} pF on each side (2 × (CL − 3 pF)), then trim on the first board.`, nets: sig, at: y.at });
  }
  return out;
}

/**
 * A 3.3 V chip's supply pin on a 5 V rail (or VBUS): STM32, ESP32, RP2040, nRF52, SAMD and FPGAs take 3.6 V
 * at most on VDD. Dev boards and modules with a 5 V input (a Pico's VSYS, a XIAO's 5V) are left out, and so
 * are the pins made for 5 V (nRF52's VDDH, an STM32's VBUS sense, a VIN or VBUS input).
 */
export const MAX36 = /STM32|ESP32|ESP8266|WROOM|WROVER|ESP-?12|RP2040|RP235\d|NRF52|NRF53|NRF91|ATSAM[DLE]|SAM[DLE]\d|EFR32|EFM32|CC13\d\d|CC26\d\d|ICE40|LFE5|ECP5|GD32F|MIMXRT|IMXRT/i;
function supplyOver(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts.filter((p) => /^(U|IC|M|MOD|A)\d/i.test(p.ref) && p.pads.length >= 8 && (MAX36.test(ident(p)) || DEVBOARD.test(ident(p))))) {
    // A dev board's 3V3 pin is its regulator's output (or a 3.3 V input): never 5 V. Its 5V or VIN pin is the one for 5 V.
    // An ESP32-CAM's "3V3/5V" pin gives either, by a link on the module.
    const dev = DEVBOARD.test(ident(u));
    const high = (q: Pad) => live(q.net) && (volts(q.net) ?? 0) >= 4.5 && !/BAT/i.test(base(q.net));
    const supply = (q: Pad) => dev ? pinNames(q).some((t) => /^\+?(3V3|3\.3V?|3V)$/.test(t)) && !pinNames(q).some((t) => /5V|VIN/.test(t))
      : pinNames(q).some((t) => /^(V(CC|DD)(IO|A|D|_?IO|33|3P3|_3V3|_SPI|3P3_RTC|3P3_CPU|_USB|USB)?|IOVDD|DVDD|AVDD|ADC_AVDD|USB_VDD|VDDIO_\d|3V3|3\.3V|\+3V3|VBAT)$/.test(t)) && !pinNames(q).some((t) => /VDDH|VBUS|VIN|VSYS|5V|VUSB/.test(t));
    const bad = u.pads.filter((q) => high(q) && supply(q));
    // An add-on board (a FeatherWing) on a Feather's header takes what its own chips take.
    if (!bad.length || (/Feather/i.test(u.lib) && /WING|^ADAFRUIT[ _]\d{3,4}$/i.test(u.value))) continue;
    // A net called +5V that a 3.3 V regulator makes carries 3.3 V (values.ts tells the wrong name).
    if (b.parts.some((r) => /^(U|IC|VR|PS)\d/i.test(r.ref) && r !== u && (fixedVolts(r.value) ?? 9) <= 3.6 && r.pads.some((q) => q.net === bad[0].net && pinNames(q).some((t) => /^V?O(UT)?$/.test(t))))) continue;
    const n = bad[0].net, pins = [...new Set(bad.map((q) => pinNames(q)[0]))];
    out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): ${pins.slice(0, 3).join(', ')} on ${base(n)}`, detail: `${u.ref}'s supply pin${pins.length > 1 ? 's' : ''} ${pins.join(', ')} ${pins.length > 1 ? 'are' : 'is'} on ${base(n)}, ${volts(n)} V. ${dev ? `That pin is the board's 3.3 V (its regulator's output, or a 3.3 V input): ${volts(n)} V there goes straight into its 3.3 V chip and back into the regulator, and kills them. 5 V belongs on its 5V or VIN pin.` : `${u.value} runs from 3.3 V and its datasheet's absolute maximum is about 3.6 to 4 V: at ${volts(n)} V it overheats and fails at power-up. Feed ${pins.length > 1 ? 'them' : 'it'} from the 3.3 V regulator's output.`}`, nets: [n], at: bad[0].at });
  }
  return out;
}

export function ioLevels(b: Board): Finding[] {
  return [...overVoltage(b), ...dividers(b), ...crystalLoad(b), ...supplyOver(b)];
}
