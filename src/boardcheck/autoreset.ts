// The ESP32's automatic reset: a USB-serial chip's DTR and RTS, through two NPN transistors, pull EN and IO0 low so that
// the flashing tool can restart the chip into its bootloader. DTR and RTS idle high. In Espressif's circuit each
// transistor has its base on one line and its emitter on the other, so two lines at the same level (both high with no
// port open, both low with one open) turn neither on. Drawn any other way the board may never start, or never reset.
import type { Board, Part } from './board';
import { base } from './intent';
import { type Finding } from './rules';
import { gnd } from './pinouts';
import { ohms, pinNames } from './design';

type Line = 'DTR' | 'RTS';
const live = (n?: string): n is string => !!n && !/^unconnected-/i.test(n);
const names = (q: { fn?: string }) => pinNames(q).map((t) => t.replace(/[~{}#*]/g, '').replace(/_N$/, ''));
const BRIDGE = /CH340|CH341|CH343|CH910[24]|CP210|FT23[0-4]|PL2303/i;
const NPN = /NPN|3904|2222|BC8[14][6-9]|BC5[45][6-9]|S?S8050|BC337|4401|BCW6[56]|UMH3|2SC\d/i;
const NFET = /NMOS|AO3400|2N7002|2N27002|BSS138|SI2302|DMG2302/i;
const DUAL = /UMH3|3904DW|MMDT3904|7002D|27002DW/i;

/** The nets of a USB-serial chip's DTR and RTS pins: by pin name, by number on the CH340C and G (SO-16), or by net name. */
function lines(b: Board): Map<string, Line> {
  const out = new Map<string, Line>();
  for (const u of b.parts.filter((p) => /^(U|IC)\d/i.test(p.ref) && BRIDGE.test(p.value))) {
    const so16 = /^CH340[CGB]/i.test(u.value) && new Set(u.pads.map((q) => q.num)).size === 16;
    for (const q of u.pads) {
      if (!live(q.net)) continue;
      const n = names(q).find((t) => t === 'DTR' || t === 'RTS') ?? (q.fn ? undefined : so16 && q.num === '13' ? 'DTR' : so16 && q.num === '14' ? 'RTS' : /(?:^|_)(DTR|RTS)(?:_?N|#)?$/.exec(base(q.net))?.[1]);
      if (n) out.set(q.net, n as Line);
    }
  }
  return out;
}

/** Nets named DTR or RTS that reach the USB-serial chip only at one of its inputs (CTS, DSR): nothing ever drives them. */
function inputs(b: Board, line: Map<string, Line>): Map<string, { line: Line; pin: string; u: Part }> {
  const out = new Map<string, { line: Line; pin: string; u: Part }>();
  for (const u of b.parts.filter((p) => /^(U|IC)\d/i.test(p.ref) && BRIDGE.test(p.value))) for (const q of u.pads) {
    const pin = names(q).find((t) => /^(CTS|DSR|DCD|RI)$/.test(t)), want = /(?:^|_)(DTR|RTS)(?:_?N|#)?$/.exec(base(q.net))?.[1];
    if (pin && want && !line.has(q.net)) out.set(q.net, { line: want as Line, pin, u });
  }
  return out;
}

/** The nets of an ESP's EN pin and of the pin that picks the bootloader (IO0, or IO9 on the C2, C3, C6 and H2). */
function targets(b: Board): Map<string, 'EN' | 'BOOT'> {
  const out = new Map<string, 'EN' | 'BOOT'>();
  for (const u of b.parts.filter((p) => /ESP(32|8266|-?12)|WROOM|WROVER/i.test(`${p.value} ${p.lib}`) && p.pads.length >= 14)) {
    const id = `${u.value} ${u.lib}`, boot = /-(C[236]|H2)/i.test(id) ? /^(IO|GPIO)9$/ : /-P4/i.test(id) ? /^(IO|GPIO)35$/ : /^(IO|GPIO)0$/;
    const num = /WROOM-32|WROVER/i.test(id) ? { EN: '3', BOOT: '25' } : /S3-WROOM/i.test(id) ? { EN: '3', BOOT: '27' } : null;
    for (const q of u.pads) {
      if (!live(q.net)) continue;
      const t = names(q);
      if (t.some((x) => /^(EN|CHIP_?PU|CHIP_?EN)$/.test(x)) || (!q.fn && num?.EN === q.num)) out.set(q.net, 'EN');
      else if (t.some((x) => boot.test(x)) || (!q.fn && num?.BOOT === q.num)) out.set(q.net, 'BOOT');
    }
  }
  return out;
}

type Switch = { p: Part; b: string; e: string; c: string };
/** NPN transistors and N-channel MOSFETs, each half of a dual on its own: by pin name, else by the package's pads. */
function switches(b: Board): Switch[] {
  const out: Switch[] = [];
  for (const p of b.parts) {
    if (!/^(Q|T|U|IC)\d/i.test(p.ref) || !(NPN.test(p.value) || NFET.test(p.value)) || p.pads.length > 8) continue;
    const at = (re: RegExp, num: string) => (p.pads.some((q) => /^[BCEGDS]\d?(_\d+)?$/i.test(q.fn ?? '')) ? p.pads.find((q) => pinNames(q).some((t) => re.test(t))) : p.pads.find((q) => q.num === num))?.net;
    const halves = DUAL.test(p.value) ? [['1', '2', '1', '6'], ['2', '5', '4', '3']] : new Set(p.pads.map((q) => q.num)).size === 3 ? [['', '1', '2', '3']] : [];
    for (const [i, bn, en, cn] of halves) {
      const s = { p, b: at(new RegExp(`^[BG]${i}$`), bn), e: at(new RegExp(`^[ES]${i}$`), en), c: at(new RegExp(`^[CD]${i}$`), cn) };
      if (live(s.b) && live(s.e) && live(s.c)) out.push(s as Switch);
    }
  }
  return out;
}

export function autoReset(b: Board): Finding[] {
  const line = lines(b), to = targets(b);
  if (!line.size || !to.size) return [];
  const dead = inputs(b, line);
  for (const [n, d] of dead) line.set(n, d.line);
  const rs = b.parts.filter((p) => /^R[A-Z_]*\d/i.test(p.ref) && p.pads.filter((q) => live(q.net)).length === 2);
  /** The line a net carries, and the resistance to it: none when it is the line itself. */
  const from = (n: string): { line: Line; r: number } | null => {
    if (line.has(n)) return { line: line.get(n)!, r: 0 };
    for (const r of rs) {
      const [x, y] = r.pads.filter((q) => live(q.net)).map((q) => q.net), far = x === n ? y : y === n ? x : '';
      if (line.has(far)) return { line: line.get(far)!, r: ohms(r.value) ?? 10_000 };
    }
    return null;
  };
  const pinOf = (t: 'EN' | 'BOOT') => (t === 'EN' ? 'EN' : 'the boot pin');
  const held: { s: Switch; t: 'EN' | 'BOOT'; l: Line }[] = [], swapped: Switch[] = [], weak: Switch[] = [], turned: Switch[] = [];
  const used = new Set<string>();
  for (const s of switches(b)) {
    const d = from(s.b);
    if (!d) continue;
    // A transistor conducts the wrong way round as well, only weakly: emitter on the pin, collector on ground.
    const t = to.get(s.c) ?? (gnd(s.c) ? to.get(s.e) : undefined);
    if (t && (gnd(s.e) || gnd(s.c))) { held.push({ s, t, l: d.line }); continue; }
    if (to.has(s.e) && line.has(s.c) && line.get(s.c) !== d.line) { turned.push(s); continue; }
    const e = from(s.e);
    if (!t || !e || e.line === d.line) continue;
    for (const n of dead.keys()) if (n === s.b || n === s.e || dead.get(n)!.line === d.line || dead.get(n)!.line === e.line) used.add(n);
    if (e.r >= 4000) weak.push(s);
    else if ((t === 'EN') !== (e.line === 'RTS')) swapped.push(s);
  }
  const refs = (xs: Switch[]) => [...new Set(xs.map((s) => s.p.ref))].sort().join(' and ');
  const out: Finding[] = [];
  const right = 'In the circuit Espressif uses, the EN transistor has its base on DTR (through 10 kΩ) and its emitter on RTS, and the boot transistor has its base on RTS (through 10 kΩ) and its emitter on DTR.';
  const add = (severity: 'fail' | 'warn', xs: Switch[], title: string, detail: string) => out.push({ rule: 'mcu', severity, title, detail, nets: [...new Set(xs.map((s) => (to.has(s.c) ? s.c : s.e)))], at: xs[0].p.at });
  if (held.length) {
    const en = held.some((h) => h.t === 'EN'), all = held.map((h) => h.s);
    add('fail', all, `${refs(all)}: ${en ? 'holds the ESP in reset' : 'holds the ESP in its bootloader'} when no program has the port open`,
      `${held.map((h) => `${h.s.p.ref} joins ${pinOf(h.t)}${h.t === 'EN' ? '' : ` (${base(to.has(h.s.c) ? h.s.c : h.s.e)})`} to ground when ${h.l} is high`).join(', and ')}. A USB-serial chip's DTR and RTS sit high until a program opens the port, so on a charger, or with no serial monitor running, ${en ? 'EN stays low and the board never starts' : 'the chip starts in its bootloader instead of your program'}. Connect the emitters to the other line, not to ground. ${right}`);
  }
  for (const n of used) {
    const { line: l, pin, u } = dead.get(n)!;
    out.push({ rule: 'mcu', severity: 'warn', title: `${u.ref} (${u.value}): ${base(n)} is on its ${pin} pin, an input`, detail: `The ESP's automatic reset takes ${l} from ${u.ref}'s ${pin} pin, but ${pin} is an input, so nothing drives the line and automatic flashing fails; the buttons have to be used. Use the chip's ${l} output.${l === 'DTR' && /^CP2102N/i.test(u.value) && new Set(u.pads.map((q) => q.num)).size <= 21 ? ' The 20-pin CP2102N has no DTR pin: use the 24 or 28-pin one.' : ''}`, nets: [n], at: u.at });
  }
  if (swapped.length) add('warn', swapped, `${refs(swapped)}: DTR and RTS are swapped in the ESP's automatic reset`, `The flashing tool asserts RTS to reset the chip and DTR to pick the bootloader, and here each does the other's job, so automatic flashing fails and the buttons have to be used. ${right}`);
  if (weak.length) add('warn', weak, `${refs(weak)}: the ESP's automatic reset cannot pull EN or the boot pin low`, `The emitters of ${refs(weak)} reach DTR and RTS only through the base resistors. Against a pull-up of about the same value the pin stops near half the supply, which the ESP does not read as low, so automatic flashing fails and the buttons have to be used. Connect each emitter straight to its line, before the resistor. ${right}`);
  if (turned.length) add('warn', turned, `${refs(turned)}: collector and emitter are swapped in the ESP's automatic reset`, `${refs(turned)} has its emitter on ${turned.map((s) => base(s.e)).join(' and ')} and its collector on the serial chip's line. A transistor used backwards has very little gain, so it may not pull the pin low and automatic flashing becomes unreliable. ${right}`);
  return out;
}
