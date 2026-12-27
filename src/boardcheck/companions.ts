// Parts a chip cannot work without, and buses that cannot work with both of their chips on them. The mistakes of a
// schematic drawn from a chip's pin list alone: the regulator pin with no capacitor on it, a second sensor at the same
// I2C address, pull-ups that go to a rail nobody made, a capacitor soldered to nothing.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { ident, isCap, ohms, pinNames, rail } from './design';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
const ends = (p: Part) => p.pads.filter((q) => live(q.net));
const list = (xs: string[], n = 6) => `${xs.slice(0, n).join(', ')}${xs.length > n ? ' and more' : ''}`;
const isR = (p: Part) => /^R[A-Z_]*\d/i.test(p.ref);
/** A module or breakout carries the chip's own parts: its value may still be the chip's name. */
const CARRIER = /MODUL|BREAKOUT|BOARD|GY-?\d|SHUTTLE|HEADER|PINSOCKET|ADAFRUIT|SPARKFUN|POLOLU|STEP_?STICK|DIP-?\d|MINI$/i;

/** Pins that are the output of the chip's own regulator or charge pump: which chip, which pins, what each needs. */
const OWN: { chip: RegExp; pins: Record<string, string>; why: string }[] = [
  { chip: /^AD983[3-8]/i, pins: { 'CAP|2.5V': '100 nF to digital ground' }, why: 'the 2.5 V regulator that runs its digital side' },
  { chip: /^CH340[CGTEBK]/i, pins: { V3: '100 nF to ground (or a wire to VCC when the chip runs from 3.3 V)' }, why: 'the 3.3 V regulator its USB side runs from' },
  { chip: /^FT23[0-4]|^FT2232|^FT4232/i, pins: { '3V3OUT': '100 nF to ground' }, why: 'the 3.3 V regulator its USB side runs from' },
  { chip: /^W5500/i, pins: { '1V2O': '10 nF to ground', TOCAP: '4.7 µF to ground' }, why: 'its internal supply and reference' },
  { chip: /^LAN87[24]0/i, pins: { VDDCR: '1 µF and 470 pF to ground' }, why: 'its 1.2 V core regulator' },
  // The B parts (USB2514B, USB2514Bi) may leave both open: Microchip DS00001692C, table 3-2.
  { chip: /^USB251[2-7](?!B)/i, pins: { CRFILT: '1 µF to ground', PLLFILT: '1 µF to ground' }, why: 'its core and PLL regulators' },
  { chip: /^DRV8833/i, pins: { VINT: '2.2 µF to ground', VCP: '10 nF to VM' }, why: 'its logic supply and the charge pump that turns the high-side switches on' },
  { chip: /^DRV882[45]/i, pins: { V3P3OUT: '470 nF to ground', VCP: '100 nF to VM' }, why: 'its 3.3 V regulator and the charge pump that turns the high-side switches on' },
  { chip: /^A4988/i, pins: { VREG: '220 nF to ground', VCP: '100 nF to VBB' }, why: 'its gate-drive regulator and charge pump' },
  { chip: /^TMC22(08|09|25|26)/i, pins: { '5VOUT': '2.2 to 4.7 µF to ground', VCP: '100 nF to VS' }, why: 'its 5 V regulator and the charge pump that turns the high-side switches on' },
  { chip: /^PCM510[0-2]/i, pins: { LDOO: '100 nF and 10 µF to ground', VNEG: '2.2 µF to ground', CAPP: '2.2 µF to CAPM' }, why: 'its logic supply and the charge pump that makes its negative rail' },
  { chip: /^STUSB4500/i, pins: { VREG_1V2: '1 µF to ground', VREG_2V7: '1 µF to ground' }, why: 'its internal regulators' },
  { chip: /MEGA(8|16|32)U[24]/i, pins: { UCAP: '1 µF to ground' }, why: 'the 3.3 V regulator its USB side runs from' },
  { chip: /^NRF52[0-9]{3}/i, pins: { DEC1: '100 nF to ground', DEC4: '1 µF to ground' }, why: 'its core regulators' },
  { chip: /^MPU-?(60[05]0|9250|6500)|^ICM-?20(948|602|689)/i, pins: { REGOUT: '100 nF to ground', CPOUT: '2.2 nF to ground' }, why: 'the regulator and charge pump its sensors run from' },
  { chip: /^BNO0(55|8[05])/i, pins: { CAP: '100 nF to ground' }, why: 'its internal supply' },
  { chip: /^MPR121/i, pins: { VREG: '100 nF to ground' }, why: 'its internal regulator' },
];

export function ownCaps(b: Board): Finding[] {
  const out: Finding[] = [];
  if (b.legacy) return out;
  for (const u of b.parts.filter((p) => /^(U|IC)\d/i.test(p.ref) && !CARRIER.test(ident(p)))) {
    const own = OWN.find((o) => o.chip.test(u.value));
    if (!own) continue;
    const bare = u.pads.flatMap((q) => {
      const need = Object.entries(own.pins).find(([k]) => k.split('|').some((n) => pinNames(q)[0] === n));
      if (!need || !q.fn) return [];
      const on = live(q.net) ? b.parts.filter((p) => p !== u && p.pads.some((y) => y.net === q.net)) : [];
      // Alone, or only with resistors: a capacitor, a rail, a connector or another chip may be doing the job.
      return on.every(isR) ? [{ q, name: pinNames(q)[0], need: need[1] }] : [];
    });
    if (!bare.length) continue;
    const names = [...new Set(bare.map((x) => x.name))];
    out.push({ rule: 'mcu', severity: 'fail', title: `${u.ref} (${u.value}): no capacitor on ${names.join(', ')}`, detail: `${names.join(' and ')} ${names.length === 1 ? 'belongs' : 'belong'} to ${own.why}, inside the chip, and the datasheet asks for a capacitor there: ${[...new Set(bare.map((x) => `${x.name} ${x.need}`))].join('; ')}. The board has none, so that supply is not stable: the chip may not start, or work only some of the time. Place it right at the pin.`, nets: [...new Set(bare.map((x) => x.q.net).filter(live))], at: bare[0].q.at });
  }
  return out;
}

/** I2C parts with one address and no pin to change it, and parts whose address pins pick it. */
const FIXED = /^(AS5600(?!L)|AHT[12]\d|VEML7700|VEML6075|MAX1704[3489]|DS3231|DS1307|PCF8563|QMC5883|HMC5883|HTU21|SI7021|TCS34725|APDS-?9960|MAX3010[125]|SGP[34]0|SCD4[01]|MLX90614|VL53L[0134][XC]|VL6180|TMF8801|LTR-?390)/i;
const STRAPPED: { chip: RegExp; pins: RegExp }[] = [
  { chip: /^(BME280|BMP280|BME680|BME688|BMP388|BMP390|BMI270|BMI160)/i, pins: /^SDO/ },
  { chip: /^(MPU-?60[05]0|MPU-?9250|MPU-?6500|ICM-?20948|ICM-?42688)/i, pins: /^(AD0|SDO|SA0|AP_AD0)/ },
  { chip: /^(LSM6DS|LIS3DH|LIS2D|LSM303|LPS2)/i, pins: /^(SA0|SDO)/ },
  { chip: /^(INA219|INA226|INA228|INA230|INA237|INA238|INA260)/i, pins: /^A[01]$/ },
  { chip: /^(ADS101[345]|ADS111[345]|TMP117|TMP102)/i, pins: /^(ADDR|ADD0|A0)$/ },
  { chip: /^(PCA9685|PCF8574|PCF8575|MCP230(08|17)|TCA9555|TCA9554|TCA9535|PCA9555|PCA9554|TCA9548|PCA9548|24(LC|AA|C|FC)|AT24C|LM75|TMP75|PCA9535)/i, pins: /^(A[0-5]|AD[0-2])$/ },
  { chip: /^(SHT3\d|SHT85)/i, pins: /^ADDR/ },
  { chip: /^BH1750/i, pins: /^ADDR/ },
  { chip: /^(MCP4725|MCP9808)/i, pins: /^A[0-2]$/ },
];

export function sameAddress(b: Board): Finding[] {
  const out: Finding[] = [];
  if (b.legacy) return out;
  const pin = (p: Part, re: RegExp) => p.pads.filter((q) => pinNames(q).some((n) => re.test(n)));
  const one = (qs: Pad[]) => { const n = [...new Set(qs.map((q) => q.net).filter(live))]; return n.length === 1 ? n[0] : ''; };
  const SDA = /^(I2C_?\d?_?)?SDA(_?\d)?$|^SDI$|^SDX$/, SCL = /^(I2C_?\d?_?)?SCL(_?\d)?$|^SCK$|^SCLK$|^SCX$/;
  // What an address pin reads: ground, or the net it sits on, through its resistor when it has one.
  const strap = (q: Pad): string => {
    if (!live(q.net)) return 'open';
    if (GND.test(base(q.net))) return 'low';
    const rs = b.parts.filter((p) => isR(p) && ends(p).length === 2 && p.pads.some((y) => y.net === q.net)), others = b.parts.some((p) => p !== undefined && !rs.includes(p) && p.ref !== q.ref && p.pads.some((y) => y.net === q.net));
    if (rs.length === 1 && !others) { const far = ends(rs[0]).find((y) => y.net !== q.net)?.net ?? ''; return GND.test(base(far)) ? 'low' : far; }
    return rs.length ? '?' : q.net;
  };
  const by = new Map<string, { p: Part; how: string }[]>();
  for (const p of b.parts.filter((x) => /^(U|IC)\d/i.test(x.ref))) {
    const s = STRAPPED.find((x) => x.chip.test(p.value)), fixed = !s && FIXED.test(p.value);
    if (!s && !fixed) continue;
    const sda = one(pin(p, SDA)), scl = one(pin(p, SCL));
    if (!sda || !scl || sda === scl) continue;
    // Held off the bus one at a time: a chip select, an enable or a shutdown pin that a controller drives.
    const held = pin(p, /^(XSHUT|SHDN|~?\{?SHDN\}?|EN|CE|GPIO0|CS|NCS|CSB|~?\{?CS\}?)$/).some((q) => { const n = q.net; return live(n) && !GND.test(base(n)) && b.parts.some((x) => x !== p && /^(U|IC|A|M|J)\d/i.test(x.ref) && x.pads.some((y) => y.net === n && y.type !== 'power_in' && y.type !== 'power_out')) && !/^\+|VCC|VDD|3V3|3\.3V/i.test(base(n)); });
    if (held) continue;
    let how = '';
    if (s) {
      const qs = p.pads.filter((q) => s.pins.test(pinNames(q)[0] ?? ''));
      const st = qs.map((q) => `${pinNames(q)[0]}=${strap(q)}`).sort();
      if (!st.length || st.some((x) => x.endsWith('=?'))) continue;
      how = st.join(', ');
    }
    const fam = p.value.toUpperCase().replace(/[-_ ]/g, '').match(/^[A-Z]*\d*[A-Z]*\d+/)?.[0] ?? p.value;
    const key = `${sda}|${scl}|${fam}|${how}`;
    (by.get(key) ?? by.set(key, []).get(key)!).push({ p, how });
  }
  for (const [key, us] of by) {
    if (us.length < 2) continue;
    const [sda] = key.split('|'), names = us.map((x) => x.p.ref), how = us[0].how;
    out.push({ rule: 'basics', severity: 'fail', title: `${list(names)} (${us[0].p.value}): same I2C address on one bus`, detail: `${us.length === 2 ? 'Both' : `All ${us.length}`} are on ${base(sda)}, and ${how ? `their address pins are set the same way (${how.split(', ').map((x) => x.replace(/=(.*)$/, (_, n) => (n === 'low' ? ' to ground' : n === 'open' ? ' open' : ` to ${base(n)}`))).join(', ')})` : `an ${us[0].p.value} has one fixed address, with no pin to change it`}. They answer together, so the controller cannot read either one on its own. ${how ? 'Set the address pins differently on each' : 'Put them on two buses, or behind an I2C multiplexer such as the TCA9548A'}.`, nets: [sda], at: us[0].p.at });
  }
  return out;
}

/** Pull-ups whose far ends meet on a net with nothing else on it: a rail's label spelled in one place only. */
export function deadPullups(b: Board): Finding[] {
  const out: Finding[] = [];
  if (b.legacy) return out;
  const on = new Map<string, Part[]>();
  for (const p of b.parts) for (const n of new Set(ends(p).map((q) => q.net))) (on.get(n) ?? on.set(n, []).get(n)!).push(p);
  for (const [net, ps] of on) {
    if (ps.length < 2 || GND.test(base(net)) || !ps.every((p) => isR(p) && p.pads.length === 2 && (ohms(p.value) ?? 0) >= 1000)) continue;
    // Named by a person: an unnamed junction of two resistors may be a divider with its middle left for later.
    if (/^Net-\(|^\/?N\$/i.test(net) || b.zones.some((z) => z.net === net)) continue;
    const far = ps.map((p) => ends(p).find((q) => q.net !== net)?.net ?? '');
    if (far.some((n) => !n) || new Set(far).size < 2 || far.some((n) => GND.test(base(n)))) continue;
    // Pull-ups, not the middle of two resistors in series: equal values, and I2C lines at the far ends or a supply's name on the net.
    if (new Set(ps.map((p) => ohms(p.value))).size > 1 || !(far.every((n) => /SDA|SCL/i.test(base(n))) || rail(net) || /^\+?(HV|LV|V?PU|VPULL(UP)?|VREF_?I2C)\d?$/i.test(base(net)))) continue;
    if (!far.every((n) => (on.get(n) ?? []).some((p) => /^(U|IC|J|Q|A|M)\d/i.test(p.ref)))) continue;
    if (far.some((n) => /^\+|^VCC|^VDD|^V(BUS|IN|SYS|BAT)|3V3|^5V/i.test(base(n)))) continue;
    out.push({ rule: 'basics', severity: 'fail', title: `${base(net)}: nothing feeds it (${list(ps.map((p) => p.ref), 4)})`, detail: `${list(ps.map((p) => p.ref))} pull ${list(far.map(base))} up to ${base(net)}, and those resistors are the only parts on that net: no regulator, connector or chip supplies it. The pull-ups do nothing, and they tie the lines to each other through ${ps[0].value} + ${ps[1].value}. Join ${base(net)} to the supply the chips on those lines run from; its label may be spelled differently there.`, nets: [net], at: ps[0].at });
  }
  return out;
}

/** Resistors, capacitors, inductors and diodes with one pad on a net and the other on none. */
export function openEnds(b: Board): Finding[] {
  if (b.legacy) return [];
  const open = b.parts.filter((p) => (isCap(p) || /^(R|L|FB|D|LED)\d/i.test(p.ref)) && p.pads.length === 2 && ends(p).length === 1 && !p.pads.some((q) => /^unconnected-/i.test(q.net)) && !/NC|DNP|DNF|DNI|TEST|MOUNT/i.test(p.value));
  // A copper pour or a track over the bare pad may join it on a board drawn without a schematic.
  const real = open.filter((p) => { const q = p.pads.find((x) => !x.net)!; return !b.tracks.some((t) => !t.net && Math.min(Math.hypot(t.a.x - q.at.x, t.a.y - q.at.y), Math.hypot(t.b.x - q.at.x, t.b.y - q.at.y)) < Math.max(q.w, q.h)); });
  if (!real.length) return [];
  const at = real[0].pads.find((x) => !x.net)!.at, caps = real.filter(isCap);
  return [{ rule: 'mcu', severity: 'warn', title: real.length === 1 ? `${real[0].ref} (${real[0].value}): one end is connected to nothing` : `${real.length} parts with one end connected to nothing (${list(real.map((p) => p.ref), 4)})`, detail: `${list(real.map((p) => `${p.ref} (${base(ends(p)[0].net)})`), 10)} ${real.length === 1 ? 'has' : 'have'} a net on one pad and none on the other, so ${real.length === 1 ? 'it does' : 'they do'} nothing.${caps.length && caps.every((p) => !GND.test(base(ends(p)[0].net))) ? ' For a capacitor the missing end is usually ground.' : ''} KiCad's DRC says nothing about a pad with no net: check the wire in the schematic, then update the board from it (F8).`, nets: [...new Set(real.map((p) => ends(p)[0].net))].slice(0, 8), at }];
}
