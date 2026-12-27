// Standard connectors checked against their published pinouts. A debug, Qwiic or Pi header drawn with its pins in
// another order is routed exactly as drawn, so nothing on the board looks wrong, but the cable or board that plugs
// into it expects the standard order: the debug probe cannot connect, a Qwiic sensor gets ground on its supply, a
// Pi gets 5 V on a 3.3 V pin. Each connector is matched to a standard by its pitch, pad count and the jobs of the
// nets on it, so that a header with its own (custom) order is not mistaken for one.
import type { Board, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { rail } from './design';
import { railVolts } from './ratings';

type Pad = Part['pads'][number];
const live = (n?: string) => !!n && !/^unconnected-/i.test(n);
const gnd = (n: string) => GND.test(base(n)) || /(^|[-_ ])(GND|VSS)$/i.test(base(n)) || /^(P|A|D|S|C)?(GND|VSS)\d*(_?[A-Z0-9]+)?$/i.test(base(n)) && !/SENSE|EN$|DET|SW$/i.test(base(n));
// A signal named for the level it runs at (I2C_SDA_3V3, TX_5V) carries a voltage in its name but is not a supply.
const signalNamed = (n: string) => /(^|[_ ])(I2C\d*|SDA|SCL|SCK|SCLK|TXD?|RXD?|N?CS|CLK|MOSI|MISO|DATA?|INT|IRQ|N?RST|RESET|GPIO\d*|IO\d+|PWM|ADC|UART\d*|SPI\d*|SWDIO|SWCLK|TMS|TCK|TDO|TDI)\d*([_ ]|$)/i.test(base(n))
  || (/(^|[_ ])USB\d*[_ ]/i.test(base(n)) && /(^|[_ ])(P|N|M|DP|DM|DN|D[+-])([_ ]|$)/i.test(base(n)) && !/VBUS|VCC|VDD|VIN|\d+V\d*/i.test(base(n)));
const supply = (n: string) => !gnd(n) && !signalNamed(n) && ((railVolts(n) ?? 0) > 0 || rail(n) || /VBUS|VBAT|V_?IN|VSYS|VCC|VDD|VREF|VTREF|PWR|POWER|^\+|^RAW$|^USB$|BATT?(_?P(OS)?)?$|\d+V\d*|V\d+/i.test(base(n)));

// A net's job, from its name. The debug names are folded into one per pin: SWDIO and TMS share a pin, as do SWCLK
// and TCK, and SWO and TDO.
const TOK: [string, RegExp][] = [
  ['SDA', /^(I2C\d?)?SDA\d?$/], ['SCL', /^(I2C\d?)?SCL\d?$/],
  ['TMS', /^(SWDIO|SWDAT|SWD|SWIO|TMS)$/], ['TCK', /^(SWCLK|SWDCLK|SWCK|SWDCK|TCK)$/], ['TDO', /^(SWO|TRACESWO|TDO)$/],
  ['TDI', /^TDI$/], ['TRST', /^N?TRST$/], ['RTCK', /^RTCK$/], ['RST', /^(N?RST|N?RESET|NRST|N?SRST|RSTN|RESETN|XRES)$/],
  ['MOSI', /^(MOSI|COPI)\d?$/], ['MISO', /^(MISO|CIPO)\d?$/], ['SDO', /^SDO\d?$/], ['SDI', /^SDI\d?$/], ['SCK', /^(SCK|SCLK)\d?$/], ['CS', /^(N?CS|CSN|N?SS)\d?$/],
  ['CTS', /^N?CTS$/], ['DTR', /^N?DTR$/], ['RTS', /^N?RTS$/], ['AN', /^AN\d?$/],
];
const DP = /(^|_)(D\+|DP|D_P|USB_?D?P)$/i, DM = /(^|_)(D-|DM|DN|D_N|D_M|USB_?D?[MN])$/i;
function job(b: Board, net: string): string {
  if (!live(net)) return '';
  const nm = base(net).toUpperCase();
  if (gnd(net)) return 'G';
  if (DP.test(nm)) return 'DP';
  if (DM.test(nm)) return 'DM';
  const toks = nm.split(/[_\-/.~ ]+/).filter(Boolean);
  // SWD_NRST is the reset line of the SWD port, not its data line: the port's name is read last.
  const own = toks.length > 1 ? toks.filter((t) => t !== 'SWD' && t !== 'JTAG') : toks;
  // SWD_CLK, SWD_DIO, SWD_O: the port's name first, then the line's.
  const of = toks[toks.indexOf('SWD') + 1];
  if (toks.includes('SWD') && of) { const j = /^(CLK|CK|C)$/.test(of) ? 'TCK' : /^(DIO|IO|DATA?|D)$/.test(of) ? 'TMS' : /^(O|TRC|TRACE)$/.test(of) ? 'TDO' : ''; if (j) return j; }
  for (const ts of [own, toks]) for (const [j, re] of TOK) if (ts.some((t) => re.test(t))) return j;
  if (supply(net)) return 'P';
  // An unnamed line pulled up by a resistor to a supply: an I2C line (which of the two is unknown).
  const pulled = b.parts.filter((r) => /^R\d/.test(r.ref) && r.pads.length === 2 && r.pads.some((q) => q.net === net) && r.pads.some((q) => q.net !== net && live(q.net) && supply(q.net!)));
  return pulled.length ? 'I2C' : '?';
}

interface Conn { p: Part; n: number; pitch: number; rows: number; at: (k: number) => Pad | undefined; jobs: Map<number, string> }
function conn(b: Board, p: Part): Conn | null {
  const num = p.pads.filter((q) => /^\d+$/.test(q.num));
  const ns = [...new Set(num.map((q) => +q.num))].sort((x, y) => x - y);
  if (ns.length < 3 || ns[0] !== 1) return null;
  // The signal pads run 1..n without a gap; pads past them (mounting tabs) may only be open or on ground.
  let n = 0;
  while (ns[n] === n + 1) n++;
  const at = (k: number) => num.find((q) => +q.num === k);
  // Mounting tabs numbered after the contacts (5 and 6 on some 4-pin parts): bigger pads, open or on ground.
  const area = (q?: Pad) => (q ? (q.w || 0) * (q.h || 0) : 0), a1 = area(at(1));
  while (n > 3 && a1 > 0 && area(at(n)) > 1.8 * a1 && (!live(at(n)!.net) || gnd(at(n)!.net!))) n--;
  if (num.some((q) => +q.num > n && live(q.net) && !gnd(q.net!))) return null;
  // Numbers alone can still leave a gap here (the tabs came off the count above).
  const a = at(1), c = at(2), d = at(3);
  if (!a || !c || !d) return null;
  const pitch = Math.hypot(a.at.x - c.at.x, a.at.y - c.at.y);
  const u = [c.at.x - a.at.x, c.at.y - a.at.y], v = [d.at.x - a.at.x, d.at.y - a.at.y];
  const cos = Math.abs(u[0] * v[0] + u[1] * v[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]) || 1);
  const jobs = new Map<number, string>();
  for (let k = 1; k <= n; k++) jobs.set(k, job(b, at(k)?.net ?? ''));
  return { p, n, pitch, rows: cos < 0.3 ? 2 : 1, at, jobs };
}
const near = (x: number, y: number) => Math.abs(x - y) < 0.06;

type Std = { name: string; order: string; pins: Record<string, number[]> };
/** The pads whose job is not where the standard puts it. Ground or a supply on a pin the standard leaves free is fine. */
function misplaced(c: Conn, s: Std): string[] {
  const taken = new Set(Object.values(s.pins).flat());
  const bad: string[] = [];
  for (const [k, j] of c.jobs) {
    if (!j || j === '?' || !s.pins[j]) continue;
    if (s.pins[j].includes(k)) continue;
    if ((j === 'G' || j === 'P') && !taken.has(k)) continue;
    bad.push(`${base(c.at(k)!.net!)} on pin ${k}${s.pins[j].length === 1 ? ` (pin ${s.pins[j][0]} in the standard)` : ''}`);
  }
  return bad;
}

/** The same connector numbered from its other end. */
const flipped = (c: Conn): Conn => ({ ...c, at: (k) => c.at(c.n + 1 - k), jobs: new Map([...c.jobs].map(([k, j]) => [c.n + 1 - k, j])) });
/** A programming header in a layout of its own, not a Cortex one drawn wrong: JTAG data in on pin 1 and no supply or signal in a Cortex place. */
const foreign = (c: Conn) => c.jobs.get(1) === 'TDI' && ![...c.jobs].some(([k, j]) => (j !== 'G' && CORTEX10.pins[j]?.includes(k)) || (j === 'P' && k === 1));
/** Misplaced pads, said as one line when the whole order is simply reversed. */
function wrong(c: Conn, s: Std): string[] {
  const bad = misplaced(c, s);
  if (bad.length > 1 && !misplaced(flipped(c), s).length) return [`the order is reversed (pin 1 carries ${base(c.at(1)?.net ?? '')}, pin ${c.n} ${base(c.at(c.n)?.net ?? '')})`];
  return bad;
}
const count = (c: Conn, j: string) => [...c.jobs.values()].filter((x) => x === j).length;
const has = (c: Conn, ...js: string[]) => js.every((j) => count(c, j) > 0);

const QWIIC: Std = { name: 'Qwiic / STEMMA QT', order: '1 GND, 2 3.3 V, 3 SDA, 4 SCL', pins: { G: [1], P: [2], SDA: [3], SCL: [4], I2C: [3, 4] } };
const GROVE: Std = { name: 'Grove', order: '1 SCL, 2 SDA, 3 VCC, 4 GND', pins: { SCL: [1], SDA: [2], P: [3], G: [4], I2C: [1, 2] } };
const PIDEBUG: Std = { name: 'Raspberry Pi debug (3-pin JST-SH)', order: '1 SWCLK, 2 GND, 3 SWDIO', pins: { TCK: [1], G: [2], TMS: [3] } };
const CORTEX10: Std = { name: 'Arm Cortex 10-pin debug', order: '1 VTref, 2 SWDIO/TMS, 3 GND, 4 SWCLK/TCK, 5 GND, 6 SWO/TDO, 7 key, 8 TDI, 9 GND, 10 nRESET', pins: { P: [1], TMS: [2], G: [3, 5, 9], TCK: [4], TDO: [6], TDI: [8], RST: [10] } };
const ARM20: Std = { name: 'Arm 20-pin JTAG', order: '1 VTref, 3 nTRST, 5 TDI, 7 TMS/SWDIO, 9 TCK/SWCLK, 11 RTCK, 13 TDO/SWO, 15 nRESET, even pins 4 to 20 GND', pins: { P: [1, 2], TRST: [3], TDI: [5], TMS: [7], TCK: [9], RTCK: [11], TDO: [13], RST: [15], G: [4, 6, 8, 10, 12, 14, 16, 18, 20] } };
const CORTEX20: Std = { name: 'Arm Cortex 20-pin debug', order: '1 VTref, 2 SWDIO/TMS, 4 SWCLK/TCK, 6 SWO/TDO, 8 TDI, 10 nRESET', pins: { TMS: [2], TCK: [4], TDO: [6], TDI: [8], RST: [10] } };
const TC2030SWD: Std = { name: 'Tag-Connect TC2030 SWD', order: '1 VCC, 2 SWDIO, 3 nRESET, 4 SWCLK, 5 GND, 6 SWO', pins: { P: [1], TMS: [2], RST: [3], TCK: [4], G: [5], TDO: [6] } };
/** ST's own SWD order, the first six pins of its boards' debug connector: some makers wire their Tag-Connect lead to it. */
const TC2030ST: Std = { name: "ST's SWD", order: '1 VDD, 2 SWCLK, 3 GND, 4 SWDIO, 5 NRST, 6 SWO', pins: { P: [1], TCK: [2], G: [3], TMS: [4], RST: [5], TDO: [6] } };
const ISP6: Std = { name: 'AVR 6-pin ISP', order: '1 MISO, 2 VCC, 3 SCK, 4 MOSI, 5 RESET, 6 GND', pins: { MISO: [1], P: [2], SCK: [3], MOSI: [4], RST: [5], G: [6] } };
const ISP10: Std = { name: 'AVR 10-pin ISP', order: '1 MOSI, 2 VCC, 5 RESET, 7 SCK, 9 MISO, 4/6/8/10 GND', pins: { MOSI: [1], P: [2], G: [3, 4, 6, 8, 10], RST: [5], SCK: [7], MISO: [9] } };
// CTS tied to ground (always clear to send) is common.
const FTDI: Std = { name: 'FTDI 6-pin serial', order: '1 GND, 2 CTS, 3 VCC, 4 TXD, 5 RXD, 6 DTR/RTS', pins: { G: [1, 2], CTS: [2], P: [3], DTR: [6], RTS: [6] } };

function fail(c: Conn, s: Std, bad: string[], severity: 'fail' | 'warn' = 'fail', why = ''): Finding {
  const { p } = c;
  return {
    rule: 'wiring', severity, nets: [...new Set([...c.jobs.keys()].map((k) => c.at(k)?.net ?? '').filter(live))], at: p.at,
    title: `${p.ref} (${p.value}): ${s.name} pin order: ${bad[0]}`,
    detail: `${p.ref} ${why || `is a ${s.name} connector`}, whose pins are ${s.order}. Here ${bad.slice(0, 4).join(', ')}${bad.length > 4 ? ` and ${bad.length - 4} more` : ''}. The cable or board that plugs in follows the standard, so these lines meet the wrong pins. Renumber the symbol's pins (or the footprint's pads) to the standard order.`,
  };
}

/** Raspberry Pi 40-pin header: 3.3 V on 1 and 17, 5 V on 2 and 4, ground on 6, 9, 14, 20, 25, 30, 34 and 39. */
const PI3 = [1, 17], PI5 = [2, 4], PIG = [6, 9, 14, 20, 25, 30, 34, 39];
function piHeader(c: Conn): Finding | null {
  if (c.n !== 40 || c.rows !== 2 || !near(c.pitch, 2.54)) return null;
  const score = (f: (k: number) => number) => [...PI3, ...PI5].filter((k) => c.jobs.get(f(k)) === 'P').length + PIG.filter((k) => c.jobs.get(f(k)) === 'G').length;
  const direct = score((k) => k);
  const v = (k: number) => railVolts(c.at(k)?.net ?? '') ?? 0;
  if (direct >= 8) {
    const bad: string[] = [];
    for (const k of PIG) if (c.jobs.get(k) === 'P') bad.push(`${base(c.at(k)!.net!)} on pin ${k} (ground)`);
    for (const k of [...PI3, ...PI5]) if (c.jobs.get(k) === 'G') bad.push(`${base(c.at(k)!.net!)} on pin ${k} (${PI3.includes(k) ? '3.3 V' : '5 V'})`);
    for (const k of PI3) if (v(k) > 4) bad.push(`${base(c.at(k)!.net!)} on pin ${k} (3.3 V)`);
    for (const k of PI5) if (v(k) > 0 && v(k) < 4) bad.push(`${base(c.at(k)!.net!)} on pin ${k} (5 V)`);
    return bad.length ? fail(c, { name: 'Raspberry Pi 40-pin', order: '3.3 V on 1 and 17, 5 V on 2 and 4, ground on 6, 9, 14, 20, 25, 30, 34 and 39', pins: {} }, bad, 'fail', 'is a Raspberry Pi 40-pin header') : null;
  }
  // Mirrored: the rows swapped (the header placed for the other side of the board) or the header turned end to end.
  for (const [how, f] of [['its two rows swapped', (k: number) => (k % 2 ? k + 1 : k - 1)], ['turned end to end', (k: number) => 41 - k]] as const) {
    if (direct <= 3 && score(f) >= 10) {
      return {
        rule: 'wiring', severity: 'fail', nets: [], at: c.p.at, title: `${c.p.ref} (${c.p.value}): Raspberry Pi 40-pin header pin order is mirrored`,
        detail: `${c.p.ref}'s supply and ground nets sit where a Raspberry Pi 40-pin header has them with ${how}: pin 1 carries ${base(c.at(1)?.net ?? '') || 'nothing'}, which the Pi has on pin ${f(1)}. On a real Pi, 3.3 V is pin 1 and 17, 5 V pins 2 and 4, ground pins 6, 9, 14, 20, 25, 30, 34 and 39, so as drawn its 5 V and ground land on GPIO pins. Renumber the connector to the Pi's order, or place it for the side it mounts on.`,
      };
    }
  }
  return null;
}

/** mikroBUS (left row): 1 AN, 2 RST, 3 CS, 4 SCK, 5 MISO, 6 MOSI, 7 3.3 V, 8 GND, read from the host. */
function mikroBus(c: Conn, id: string): Finding | null {
  if (c.n !== 8 && c.n !== 16) return null;
  const named = /mikro|click/i.test(id);
  if (!named && !(c.n === 8 && c.jobs.get(3) === 'CS' && c.jobs.get(4) === 'SCK' && c.jobs.get(7) === 'P' && c.jobs.get(8) === 'G')) return null;
  if (c.n === 8 && /right/i.test(id)) return null;
  const j5 = c.jobs.get(5), j6 = c.jobs.get(6);
  const s: Std = { name: 'mikroBUS', order: '1 AN, 2 RST, 3 CS, 4 SCK, 5 MISO, 6 MOSI, 7 3.3 V, 8 GND', pins: {} };
  const bad: string[] = [];
  if (j5 === 'MOSI' || j6 === 'MISO') bad.push(`${base(c.at(5)!.net!)} on pin 5 and ${base(c.at(6)!.net!)} on pin 6`);
  if (c.jobs.get(7) === 'G') bad.push(`${base(c.at(7)!.net!)} on pin 7 (3.3 V)`);
  if (c.jobs.get(8) === 'P') bad.push(`${base(c.at(8)!.net!)} on pin 8 (GND)`);
  if (bad.length) return fail(c, s, bad, 'fail', 'is a mikroBUS socket');
  // SDO and SDI are named from the host: its SDO is the click's MOSI (pin 6), its SDI the click's MISO (pin 5).
  if (j5 === 'SDO' && j6 === 'SDI') return fail(c, s, [`${base(c.at(5)!.net!)} on pin 5 and ${base(c.at(6)!.net!)} on pin 6`], 'warn', 'is a mikroBUS socket (if SDO and SDI are named from the host, its data out belongs on MOSI, pin 6)');
  return null;
}

export function headers(b: Board): Finding[] {
  const out: Finding[] = [];
  const avr = b.parts.some((p) => /ATMEGA|ATTINY|AT90|ATXMEGA|AT89S|(^|[^A-Z])AVR/i.test(`${p.value} ${p.lib ?? ''}`));
  for (const p of b.parts) {
    if (!/^(J|P|CN|X|CON|H|JP)\d|^J_/i.test(p.ref)) continue;
    const c = conn(b, p);
    if (!c) continue;
    const id = `${p.value} ${p.lib ?? ''}`;
    const jobs = [...c.jobs.values()];
    const one = (s: Std, ok = true, sev: 'fail' | 'warn' = 'fail') => { if (!ok) return; const bad = wrong(c, s); if (bad.length) out.push(fail(c, s, bad, sev)); };
    const sh = near(c.pitch, 1.0) || /JST.?SH|SM0\dB-SRSS|BM0\dB-SRSS|P1\.00mm|AFC10/i.test(id);
    if (c.n === 4 && c.rows === 1) {
      const i2c = count(c, 'SDA') + count(c, 'SCL') + count(c, 'I2C');
      // Qwiic and STEMMA QT: 4-pin JST-SH carrying ground, one supply and the two I2C lines.
      if ((sh || /qwiic|stemma.?qt/i.test(id)) && !/grove/i.test(id) && count(c, 'G') === 1 && count(c, 'P') === 1 && i2c === 2 && count(c, 'SDA') < 2 && count(c, 'SCL') < 2) {
        // The Pixhawk order (VCC, SCL, SDA, GND) is a standard of its own.
        // Named as Qwiic or STEMMA QT, it is one; otherwise it is a JST-SH I2C plug that Qwiic cables fit.
        if (!(c.jobs.get(1) === 'P' && c.jobs.get(4) === 'G')) {
          const bad = wrong(c, QWIIC);
          if (bad.length) out.push(/qwiic|stemma/i.test(id) ? fail(c, QWIIC, bad) : fail(c, QWIIC, bad, 'warn', 'is a 4-pin JST-SH connector carrying I2C, which Qwiic and STEMMA QT cables and boards fit'));
        }
      } else if (/grove|stemma(?!.?qt)/i.test(id) && count(c, 'G') === 1 && count(c, 'P') === 1) one(GROVE);
      // A 4-pin USB lead: the cable order is VBUS, D−, D+, GND.
      // (USB sockets themselves are numbered by their own drawings and checked by the USB rules.)
      if (has(c, 'P', 'G', 'DP', 'DM') && count(c, 'P') === 1 && count(c, 'G') === 1 && !/USB|receptacle|type.?[ac]\b/i.test(id)) {
        const ends = [c.jobs.get(1), c.jobs.get(4)];
        if (ends.includes('P') && ends.includes('G')) {
          const nextToP = c.jobs.get(1) === 'P' ? c.jobs.get(2) : c.jobs.get(3);
          if (nextToP === 'DP') out.push(fail(c, { name: 'USB 4-pin', order: 'VBUS, D−, D+, GND', pins: {} }, [`${base(c.at(2)!.net!)} on pin 2 and ${base(c.at(3)!.net!)} on pin 3`], 'warn', 'carries USB (VBUS, D+, D−, GND) on a 4-pin connector; the usual USB lead'));
        }
      }
    }
    // The Raspberry Pi debug probe's lead is a keyed JST-SH plug; on a bare 1 mm pin strip the order is only a likely intent.
    if (c.n === 3 && c.rows === 1 && sh && count(c, 'G') === 1 && count(c, 'TMS') === 1 && count(c, 'TCK') === 1) one(PIDEBUG, true, /JST|SM03B|BM03B|SRSS/i.test(id) ? 'fail' : 'warn');
    const dbg = ['TMS', 'TCK', 'TDO', 'TDI', 'RST', 'TRST'].filter((j) => jobs.includes(j)).length;
    // An AVR ISP header programs an AVR: on a board with none (an ADAU1452 DSP's SPI and I2C header) the lines are SPI.
    const isp = has(c, 'MOSI', 'MISO', 'SCK', 'RST') && (avr || /ISP|AVR/i.test(id));
    const vendor = /flash.?pro|microsemi|altera|blaster|lattice|xilinx|avr|pic(kit)?\b|msp430|spy.?bi|esp.?prog|tc2050|tag.?connect/i.test(id);
    if (/TC2030/i.test(id) && c.n === 6) {
      // With TDI on it, the six pins carry JTAG in an order of the maker's own.
      if (has(c, 'TDI')) continue;
      if (has(c, 'TMS', 'TCK')) one(TC2030SWD, misplaced(c, TC2030ST).length > 0);
      else if (isp) one(ISP6);
    } else if (c.n === 6 && c.rows === 2 && isp) {
      // Numbered from the other end: the plug has no key on a bare 2 × 3 header, and fits turned round.
      if (misplaced(c, ISP6).length > 1 && !misplaced(flipped(c), ISP6).length) out.push({ ...fail(c, ISP6, [`turned round (pin 1 carries ${base(c.at(1)?.net ?? '')}, pin 6 ${base(c.at(6)?.net ?? '')})`], 'warn'), detail: `${c.p.ref} carries an AVR 6-pin ISP in its usual order (${ISP6.order}), but numbered from the other end: its pin 1 is where the plug's pin 6 goes. A programmer's lead plugged in by the pin 1 mark puts its supply on RESET and its ground on MISO. Turned round it works: move the pin 1 mark to pin 6, or turn the footprint by 180°.` });
      else one(ISP6);
    }
    else if (c.n === 10 && c.rows === 2 && isp) one(ISP10);
    // 10-pin debug headers at 2.54 mm come in many layouts (Arm/ESP-Prog, AVR, Altera, Lattice...); at 1.27 mm the Arm Cortex one is the standard, unless the part names another vendor's.
    else if (c.n === 10 && c.rows === 2 && dbg >= 2 && (jobs.includes('TMS') || jobs.includes('TCK')) && (near(c.pitch, 1.27) || /cortex/i.test(id)) && !vendor && !foreign(c)) one(CORTEX10);
    // A 2 × 10 board-to-board header that also carries a few JTAG lines (beside encoders, LEDs, MIDI) is no debug connector.
    else if (c.n === 20 && c.rows === 2 && dbg >= 3 && !vendor && !/CTI/i.test(c.p.value) && Array.from({ length: c.n }, (_, i) => c.at(i + 1)).filter((q, i) => q && live(q.net) && !gnd(q.net!) && !/^(P|TMS|TCK|TDO|TDI|TRST|RTCK|RST)$/.test(c.jobs.get(i + 1) ?? '')).length <= 3) one(near(c.pitch, 1.27) ? CORTEX20 : ARM20);
    // The FTDI header is an unkeyed pin strip: the cable fits either way round, so a header numbered from the other end is fine.
    if (c.n === 6 && c.rows === 1 && near(c.pitch, 2.54) && (has(c, 'CTS', 'DTR') || has(c, 'CTS', 'RTS') || /FTDI/i.test(id) && has(c, 'G', 'P'))
      // The FTDI cable has its ground at one end. A serial header with it inside follows another adapter's order.
      && (/FTDI/i.test(id) || c.jobs.get(1) === 'G' || c.jobs.get(6) === 'G' || !has(c, 'G'))) {
      if (misplaced(flipped(c), FTDI).length) one(FTDI);
    }
    const pi = piHeader(c);
    if (pi) out.push(pi);
    const mb = mikroBus(c, id);
    if (mb) out.push(mb);
  }
  return out;
}
