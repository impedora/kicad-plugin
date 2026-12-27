// A plug-in module whose two rows of pins are swapped, left for right: drawn from the module's underside, say. Every
// pin then meets another one's pad. The module is known by its name, and its pins by their own names or their nets,
// so it does not matter how the footprint numbers them.
import type { Board, Part, Pt } from './board';
import { base } from './intent';
import type { Finding } from './rules';

interface Module { name: string; id: RegExp; /** The two rows from one end to the other, seen from above. */ left: string[]; right: string[] }
const io = (...n: number[]) => n.map((k) => `IO${k}`);
const MODULES: Module[] = [
  { name: 'ESP32-C3 SuperMini', id: /C3.{0,6}super.?mini|super.?mini.{0,6}C3/i, left: io(5, 6, 7, 8, 9, 10, 20, 21), right: ['5V', 'GND', '3V3', ...io(4, 3, 2, 1, 0)] },
  { name: 'XIAO', id: /XIAO/i, left: ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'], right: ['5V', 'GND', '3V3', 'D10', 'D9', 'D8', 'D7'] },
  { name: 'stepper driver module', id: /\b(TMC22(08|09|25|26)|TMC2130|A4988|DRV8825)\b(?!-)|stepstick|Pololu_Breakout-16/i, left: ['GND', 'VIO', 'M1B', 'M1A', 'M2A', 'M2B', 'GND', 'VM'], right: ['DIR', 'STEP', 'SLP', 'RST', 'MS3', 'MS2', 'MS1', 'EN'] },
  { name: '30-pin ESP32 DevKit', id: /DevKit.?V1|DOIT/i, left: ['EN', 'IO36', 'IO39', ...io(34, 35, 32, 33, 25, 26, 27, 14, 12, 13)], right: io(23, 22, 1, 3, 21, 19, 18, 5, 17, 16, 4, 2, 15) },
  { name: 'ESP32-S3-DevKitC', id: /S3.{0,3}DevKitC/i, left: io(4, 5, 6, 7, 15, 16, 17, 18, 8, 3, 46, 9, 10, 11, 12, 13, 14), right: io(43, 44, 1, 2, 42, 41, 40, 39, 38, 37, 36, 35, 0, 45, 48, 47, 21, 20, 19) },
  { name: 'Arduino Nano', id: /Arduino.?Nano(?!.?(ESP|33|RP))/i, left: ['D1', 'D0', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12'], right: ['VIN', 'A7', 'A6', 'A5', 'A4', 'A3', 'A2', 'A1', 'A0', 'AREF', '3V3', 'D13'] },
  { name: 'nRF24L01 module', id: /nRF24/i, left: ['GND', 'CE', 'SCK', 'MISO'], right: ['VCC', 'CSN', 'MOSI', 'IRQ'] },
];
/** Made for both sides, or for the module lying on its face. */
const EITHER = /reversible|face.?down|flip|_DS\b|_REV\b|upside/i;

const SAME: Record<string, string> = { '3.3V': '3V3', '+3V3': '3V3', '+3.3V': '3V3', '+5V': '5V', VUSB: '5V', VBUS: '5V', ENABLE: 'EN', DIRECTION: 'DIR', VMOT: 'VM', VDD: 'VIO', '1A': 'M1A', '1B': 'M1B', '2A': 'M2A', '2B': 'M2B', SLEEP: 'SLP', RESET: 'RST', VP: 'IO36', VN: 'IO39', TXD0: 'IO1', RXD0: 'IO3', TX0: 'IO1', RX0: 'IO3', TX2: 'IO17', RX2: 'IO16' };

/** What a pin is called on the module, from its own name ("GPIO4_12", "~{EN}") or its net ("/TMC_STEP"). */
function called(s: string, m: Module, own: boolean): string | null {
  const all = new Set([...m.left, ...m.right]), found = new Set<string>();
  for (const w of s.toUpperCase().replace(/[~{}]/g, '').split(own ? /[/ (),]+/ : /[/ _\-(),]+/)) {
    const bare = own ? w.replace(/_[A-Z]*\d+(_\d+)?$/, '') : w, n = bare.match(/^(?:GPIO|IO|G|GP)?0*(\d+)$/)?.[1], d = bare.match(/^D0*(\d+)$/)?.[1];
    // A driver's two supplies, by their voltage: logic at 3.3 or 5 V, the motor above.
    if (!own && m.left.includes('VIO')) { if (/^\+?(3V3|3\.3V|5V)$/.test(w)) found.add('VIO'); else if (/^\+?(12|24)V$/.test(w)) found.add('VM'); }
    // A bare number is a pin's own name on these boards, and nothing on a net.
    for (const c of [SAME[bare] ?? bare, n !== undefined && (own || /^G|^I/.test(bare)) ? `IO${Number(n)}` : '', d !== undefined ? (all.has('D2') ? `D${Number(d)}` : `IO${Number(d)}`) : '']) if (c && all.has(c)) found.add(c);
  }
  return found.size === 1 ? [...found][0]! : null;
}

/** +1 as the module is from above, -1 mirrored, 0 when its pins do not say. */
export function handed(m: Module, pins: { name: string; at: Pt }[]): number {
  const rows = [m.left, m.right].map((r) => pins.flatMap((q) => (r.filter((n) => n === q.name).length === 1 && !(m.left.includes(q.name) && m.right.includes(q.name)) ? [{ i: r.indexOf(q.name), at: q.at }] : [])));
  if (rows.some((r) => r.length < 2) || rows[0]!.length + rows[1]!.length < 5) return 0;
  const fit = rows.map((r) => {
    const n = r.length, i = r.reduce((s, q) => s + q.i, 0) / n, x = r.reduce((s, q) => s + q.at.x, 0) / n, y = r.reduce((s, q) => s + q.at.y, 0) / n;
    const d = r.reduce((s, q) => s + (q.i - i) ** 2, 0) || 1;
    const dx = r.reduce((s, q) => s + (q.i - i) * (q.at.x - x), 0) / d, dy = r.reduce((s, q) => s + (q.i - i) * (q.at.y - y), 0) / d;
    // Every pin must stand about where the row puts it (a pin more or less at one end is no matter), or the names were read wrong.
    const off = Math.max(...r.map((q) => Math.hypot(x + (q.i - i) * dx - q.at.x, y + (q.i - i) * dy - q.at.y)));
    return { i, x, y, dx, dy, off };
  }) as [Fit, Fit];
  const [a, z] = fit, step = Math.hypot(a.dx, a.dy);
  if (a.off > 3 || z.off > 3 || step < 1.8 || step > 3.2 || Math.hypot(a.dx - z.dx, a.dy - z.dy) > 0.6) return 0;
  // From the left row to the right one, at the same height.
  const ax = z.x - z.i * z.dx - (a.x - a.i * a.dx), ay = z.y - z.i * z.dy - (a.y - a.i * a.dy);
  return ax * a.dy - ay * a.dx > 0 ? 1 : -1;
}
interface Fit { i: number; x: number; y: number; dx: number; dy: number; off: number }

/** An unnamed SuperMini is told by its supply pins alone: 5V then GND at the USB end of the right-hand row. */
function superMini(p: Part): number {
  if (p.pads.length !== 16) return 0;
  const five = p.pads.filter((q) => /^\+?(5V|VBUS|VUSB)/i.test(base(q.net ?? ''))), gnd = p.pads.filter((q) => /^GND/i.test(base(q.net ?? '')));
  if (five.length !== 1 || gnd.length !== 1) return 0;
  const v = five[0]!.at, g = gnd[0]!.at, fx = v.x - g.x, fy = v.y - g.y, far = p.pads.filter((q) => Math.abs((q.at.x - v.x) * fy - (q.at.y - v.y) * fx) / Math.hypot(fx, fy) > 5);
  if (Math.abs(Math.hypot(fx, fy) - 2.54) > 0.1 || far.length !== 8) return 0;
  // Nothing in the row beyond the 5V pin, or it is another board.
  if (p.pads.some((q) => (q.at.x - v.x) * fx + (q.at.y - v.y) * fy > 1)) return 0;
  const o = far[0]!.at;
  return (o.x - v.x) * -fy + (o.y - v.y) * fx < 0 ? 1 : -1;
}

export function modules(b: Board): Finding[] {
  const out: Finding[] = [];
  const say = (parts: Part[], m: Module) => {
    const refs = parts.map((p) => p.ref).join(' and ');
    out.push({
      rule: 'wiring', severity: 'warn', nets: [], at: parts[0]!.at,
      title: `${refs}: the ${m.name}'s two rows of pins are swapped`,
      detail: `Seen from above, the row with ${m.left.filter((n) => n !== 'GND').slice(0, 3).join(', ')} is on the left of the ${m.name} when the row with ${m.right.filter((n) => n !== 'GND').slice(0, 3).join(', ')} is on the right, both running down the page. On this board they are the other way round, as if drawn from below, so a module put in from this side meets the wrong pins. Mirror the footprint, or check that the module goes on the other side, face down.`,
    });
  };
  const halves = new Map<Module, Part[]>();
  for (const p of b.parts) {
    const id = `${p.value} ${p.lib}`, m = MODULES.find((x) => x.id.test(id));
    if (!m || p.dnp || p.side !== 'F' || EITHER.test(id) || !p.pads.some((q) => q.drill) || p.pads.length < 8) continue;
    const pins = (own: boolean) => p.pads.flatMap((q) => { const n = called((own ? q.fn : base(q.net ?? '')) ?? '', m, own); return n ? [{ name: n, at: q.at }] : []; });
    let h = handed(m, pins(true)) || handed(m, pins(false));
    if (!h && m === MODULES[0]) h = superMini(p);
    if (h < 0) say([p], m);
    if (!h && p.pads.length === m.left.length) halves.set(m, [...(halves.get(m) ?? []), p]);
  }
  // Two single-row sockets that hold one module between them.
  for (const [m, ps] of halves) if (ps.length === 2) {
    const pins = ps.flatMap((p) => p.pads.flatMap((q) => { const n = called(base(q.net ?? ''), m, false); return n ? [{ name: n, at: q.at }] : []; }));
    if (handed(m, pins) < 0) say(ps, m);
  }
  return out;
}
