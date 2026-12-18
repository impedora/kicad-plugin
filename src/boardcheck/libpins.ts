// Pinouts from KiCad's own symbol library. A part drawn with a symbol of its own (or one copied from a vendor's
// site) can number its pins differently from the real chip; the board then routes each net to the pad the symbol
// says, and nothing on the board looks wrong. KiCad's library symbols are checked against the datasheets by its
// librarians, so for a part whose value names a library symbol and whose footprint has that symbol's pads, the two
// are compared: pin names moved to other numbers, a ground pin on a supply, a supply or output pin on ground.
// The table (kicadpins.json) is built from the KiCad symbol library (CC-BY-SA 4.0, see kicadpins.LICENSE.md).
import type { Board, Part } from './board';
import { base } from './intent';
import type { Finding } from './rules';
import { gnd, supply, handPinout } from './pinouts';
import { railVolts } from './ratings';
import data from './kicadpins.json';

/** G ground, M the negative supply (an op-amp's V−: ground or a negative rail), P supply in, O supply out, D any other pin, N not connected inside, - an exposed pad. */
type Role = 'G' | 'M' | 'P' | 'O' | 'D' | 'N' | '-';
type LibPin = { num: string; role: Role; name: string };
/** t: the pin tables ("num:role:name;..."); n: each symbol's table, and its footprint in f when it names one. */
const T = data as unknown as { t: string[]; n: Record<string, number | [number, number]>; f: string[] };
const tableOf = (name: string) => { const x = T.n[name]; return typeof x === 'number' ? x : x[0]; };
const footprintOf = (name: string) => { const x = T.n[name]; return typeof x === 'number' ? '' : T.f[x[1]]; };

const norm = (s: string) => s.toUpperCase().replace(/\s+/g, '');
let idx: { exact: Map<string, string>; wild: { re: RegExp; len: number; name: string }[]; names: string[] } | null = null;
function index() {
  if (idx) return idx;
  const exact = new Map<string, string>(), wild: { re: RegExp; len: number; name: string }[] = [];
  for (const name of Object.keys(T.n)) {
    // A lower-case x in a library name stands for any one character of the ordering code (INA199xxDCK).
    if (/x/.test(name)) wild.push({ re: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/x/g, '[A-Z0-9]').toUpperCase().replace(/\[A-Z0-9\]/g, '[A-Z0-9]')), len: name.length, name });
    else exact.set(norm(name), name);
  }
  wild.sort((a, b) => b.len - a.len);
  return (idx = { exact, wild, names: [...exact.keys()].sort() });
}
const table = (name: string): LibPin[] => T.t[tableOf(name)].split(';').map((x) => { const [num, role, n] = x.split(':'); return { num, role: role as Role, name: n ?? '' }; });

/** What is left after a library name: an ordering suffix (package, temperature range, reel), not more of the part number. */
const suffix = (s: string, rest: string) => rest === '' || (!(/\d$/.test(s) && /^\d/.test(rest)) && /^[-_/#.]?[A-Z0-9]{0,8}([-_/#.][A-Z0-9]{1,6}){0,2}\+?$/.test(rest));

/** The library symbols a value can name, longest name first. */
export function libCandidates(value: string): string[] {
  const first = libNames(norm(value.split(/[\s,(]/)[0] ?? ''));
  // A value with a description after an underscore (LM66100_Ideal_Diode).
  if (first.length) return first;
  // A value with a description after an underscore (LM66100_Ideal_Diode), or a grade after a dash (LM5164-Q1): the part number before it.
  const v = norm(value.split(/[\s,(]/)[0] ?? ''), cut = v.split(/[-_/#.]/)[0];
  const rest = v.slice(cut.length);
  return cut !== v && cut.length >= 5 && /\d/.test(cut) && /^([-_](Q1|EP|TR|T|R|PBF|NOPB|E3|G4))$|^_[A-Z_]{4,}$/.test(rest) ? libNames(cut, true) : [];
}
function libNames(v: string, prefixOnly = false): string[] {
  if (v.length < 4 || /^(R|C|L|D|LED|Q|U|IC|DNP|NC|NF|N\/A|TP|J|P|CONN)\d*$/.test(v)) return [];
  const { exact, wild, names } = index();
  if (exact.has(v)) return [exact.get(v)!];
  const out: string[] = [];
  if (prefixOnly) return starting(v, names, exact);
  for (let n = v.length - 1; n >= 4; n--) {
    const s = v.slice(0, n);
    if (exact.has(s) && suffix(s, v.slice(n))) { out.push(exact.get(s)!); break; }
  }
  for (const w of wild) {
    const m = v.match(w.re);
    if (m && suffix(m[0], v.slice(m[0].length))) { out.push(w.name); break; }
  }
  if (out.length) return out;
  return v.length >= 5 ? starting(v, names, exact) : [];
}
/** A value without its ordering code (LM66100): every library symbol it starts (the caller keeps them only when they agree). */
function starting(v: string, names: string[], exact: Map<string, string>): string[] {
  const out: string[] = [];
  let lo = 0, hi = names.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (names[m] < v) lo = m + 1; else hi = m; }
  for (let i = lo; i < names.length && names[i].startsWith(v); i++) {
    const next = names[i][v.length];
    if (!(/\d/.test(next) && /\d$/.test(v))) out.push(exact.get(names[i])!);
  }
  return out;
}

/** The package family a footprint name gives (SOT-23, SOT-23-5, SOT-223, SOIC, TO-92...), when it gives one. */
const family = (fp: string) => {
  const m = fp.toUpperCase().match(/SOT-?23-?\d|SOT-?223|SOT-?89|SOT-?363|SC-?70-?\d|SC-?70|SOT-?323|SOT-?23|TO-?92|TO-?220|TO-?263|TO-?252|TO-?247|DPAK|D2PAK|SOD-?\d+|SMA|SMB|SMC|DO-?\d+|MELF|SOIC|SO-?\d|SSOP|TSSOP|MSOP|VSSOP|DIP|QFN|DFN|WSON|SON|LGA|BGA|QFP|LQFP|TQFP|PLCC|WLCSP|CSP|LFCSP|SIP|TSOT/);
  if (!m) return '';
  const f = m[0].replace(/-/g, '');
  if (/^(SOT23\d|SC70\d|SOT363|SOT353|TSOT)$/.test(f)) return 'SOT23-' + (f === 'SOT363' ? '6' : f === 'SOT353' ? '5' : f === 'TSOT' ? '5' : f.slice(-1));
  return f === 'DPAK' ? 'TO252' : f === 'D2PAK' ? 'TO263' : /^(SO\d|SOIC)$/.test(f) ? 'SOIC' : f;
};

/** A footprint's body size from its name (5.0x5.0mm), sorted. */
const size = (fp: string): [number, number] | null => { const m = fp.match(/(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)(?:x[\d.]+)?mm/i); return m ? [Math.max(+m[1], +m[2]), Math.min(+m[1], +m[2])] : null; };

/** The symbol whose pads the footprint has: the same pad numbers (one more or one fewer for an exposed pad). */
export function pick(p: Part): { name: string; pins: LibPin[] } | null {
  const nums = new Set(p.pads.map((q) => q.num).filter((n) => n && n !== '~'));
  if (nums.size < 3) return null;
  const fp = (p.lib ?? '').split(':').pop() ?? '', fam = family(fp);
  const fits: { name: string; pins: LibPin[]; key: string }[] = [];
  for (const name of libCandidates(p.value)) {
    const pins = table(name);
    const L = new Set(pins.map((x) => x.num));
    const extraB = [...nums].filter((n) => !L.has(n)), extraL = pins.filter((x) => !nums.has(x.num));
    if (extraB.length > 1 || extraL.length > 1 || (extraB.length && extraL.length)) continue;
    if (extraL.length && !(extraL[0].role === '-' || extraL[0].role === 'G' || extraL[0].role === 'N')) continue;
    // Three-pin parts change their pin order from one package to another (SOT-23 and SOT-89): the package must agree.
    const lf = family(footprintOf(name));
    if (lf && fam && lf !== fam && (pins.length <= 4 || !(/^(SOIC|SSOP|TSSOP|MSOP|VSSOP)$/.test(lf) && /^(SOIC|SSOP|TSSOP|MSOP|VSSOP|DIP)$/.test(fam)))) continue;
    // Small parts (LEDs, transistors) come in packages of one name and several sizes, each numbered its own way.
    if (pins.length <= 4 && (!lf || !fam || lf !== fam)) continue;
    const ls = size(footprintOf(name)), bs = size(fp);
    if (ls && bs ? Math.abs(ls[0] - bs[0]) > 0.15 || Math.abs(ls[1] - bs[1]) > 0.15 : pins.length <= 4) continue;
    fits.push({ name, pins, key: T.t[tableOf(name)] });
  }
  if (!fits.length || new Set(fits.map((f) => f.key)).size > 1) return null;
  return fits[0];
}

const nm = (s?: string) => (s ?? '').toUpperCase().replace(/[~{}\s]/g, '').replace(/^\/|#$|\*$/g, '');
/** A pad's pin name without the pad number some imported symbols add (VIN1_1, GND_2). */
const padName = (q: { fn?: string; num: string }) => nm(q.fn).replace(new RegExp(`_${q.num.replace(/[^A-Z0-9]/gi, '')}$`, 'i'), '');
/** A name without a trailing index (VIN1, VOUT2): the same pin repeated. */
const stem = (s: string) => s.replace(/(?<=[A-Z])\d$/, '');
const G_NAME = /^((A|D|P|S|C|R|SIG|PWR)?(GND|VSS)\d*(_?[A-Z0-9]+)?|0V)$/;
const NC_NAME = /^(N\.?C\.?\d*|DNC|NC_?\d+|-)$/;
const same = (a: string, b: string) => a === b || stem(a) === stem(b) || (G_NAME.test(a) && G_NAME.test(b)) || (NC_NAME.test(a) && NC_NAME.test(b)) || a.replace(/^V/, '') === b.replace(/^V/, '');
const live = (n?: string) => !!n && !/^unconnected-/i.test(n);
/** A rail's voltage from its name, with USB's VBUS at 5 V. */
const volts = (n: string) => railVolts(n) ?? (/VBUS|VUSB/i.test(base(n)) ? 5 : 0);

export function libPinouts(b: Board): Finding[] {
  const out: Finding[] = [];
  const groups = new Map<string, { refs: string[]; p: Part; sym: string; bad: string[]; how: 'names' | 'nets' }>();
  for (const p of b.parts) {
    if (handPinout(p) || /^(J|P|CN|CON|X|SW|S|K|F|FB|TP|H|MH|R|C|L|BT|JP|SJ)\d/i.test(p.ref)) continue;
    const s = pick(p);
    if (!s) continue;
    const lib = new Map(s.pins.map((x) => [x.num, x]));
    const bad: string[] = [];
    let how: 'names' | 'nets' = 'nets';
    // Pin names on the pads (KiCad 6 and later): the same names on other numbers is a symbol numbered otherwise.
    const named = p.pads.filter((q) => lib.has(q.num) && padName(q) && !/^\d+$/.test(padName(q)));
    const uniq = new Map<string, string[]>();
    for (const x of s.pins) { const k = stem(nm(x.name)); uniq.set(k, [...(uniq.get(k) ?? []), x.num]); }
    if (named.length >= 3) {
      const known = named.filter((q) => s.pins.some((x) => same(padName(q), nm(x.name))));
      if (known.length >= Math.max(3, 0.6 * named.length)) {
        const seen = new Set<string>();
        for (const q of named) {
          const bn = padName(q), at = lib.get(q.num)!;
          if (seen.has(q.num) || same(bn, nm(at.name))) continue;
          const there = uniq.get(stem(bn));
          if (there && there.length === 1 && there[0] !== q.num && !G_NAME.test(bn) && !NC_NAME.test(bn) && bn.length >= 2) {
            bad.push(`${stem(bn)} is pin ${there[0]}, not ${q.num}`); seen.add(q.num);
          } else if (G_NAME.test(bn) && (at.role === 'P' || at.role === 'O')) bad.push(`pin ${q.num} is ${at.name}, not ${bn}`);
          else if (at.role === 'G' && /^(V(CC|DD|IN|BAT|BUS|S)\w*|IN|AVDD|DVDD)$/.test(bn)) bad.push(`pin ${q.num} is ${at.name}, not ${bn}`);
        }
        // One name moved is a pin renamed; two or more moved, or a ground or supply moved, is the order.
        const moves = bad.filter((x) => / is pin /.test(x)).length;
        if (moves === 1 && bad.length === 1) bad.length = 0;
        if (bad.length) how = 'names';
      }
    }
    // The nets: a ground pin on a supply, an output on ground, a supply on ground while a ground pin carries a
    // signal, ground on a pin the library gives another job while the ground pin carries something else.
    if (!bad.length) {
      const net = (x: LibPin) => p.pads.find((q) => q.num === x.num)?.net;
      const neg = (n: string) => (railVolts(n) ?? 0) < 0 || /^-|NEG|V-|VEE/i.test(base(n));
      const on = (x: LibPin, f: (n: string) => boolean) => live(net(x)) && f(net(x)!);
      // Not a ground pin lifted on purpose (through a resistor or ferrite: Net-(U1-GND)).
      const off = (x: LibPin) => on(x, (n) => !gnd(n) && !neg(n) && !supply(n) && !/GND|VSS/i.test(base(n)));
      const pOff = s.pins.filter((x) => x.role === 'P' && on(x, (n) => !supply(n) && !gnd(n)));
      const gOff = s.pins.filter((x) => (x.role === 'G' || (x.role === 'M' && pOff.length)) && off(x));
      const gOnD = s.pins.find((y) => (y.role === 'D' || y.role === 'P' || y.role === 'O') && on(y, gnd));
      for (const x of s.pins) {
        const n = net(x);
        if (!live(n)) continue;
        if ((x.role === 'G' || x.role === 'M') && supply(n!) && !neg(n!)) bad.push(`pin ${x.num} (${x.name}) on ${base(n!)}`);
        else if (x.role === 'O' && gnd(n!)) bad.push(`pin ${x.num} (${x.name}) on ${base(n!)}`);
        else if (x.role === 'P' && gnd(n!) && gOff.length) bad.push(`pin ${x.num} (${x.name}) on ${base(n!)}, and ground pin ${gOff[0].num} (${gOff[0].name}) on ${base(net(gOff[0])!)}`);
        else if (gOff.includes(x) && gOnD) bad.push(`pin ${x.num} (${x.name}) on ${base(n!)}, and ground on pin ${gOnD.num}${gOnD.name ? ` (${gOnD.name})` : ''}`);
      }
      // A regulator's output on a higher supply than its input: in and out swapped.
      const vi = s.pins.find((x) => x.role === 'P' && on(x, supply)), vo = s.pins.find((x) => x.role === 'O' && on(x, supply));
      if (vi && vo && /^V?IN$/.test(nm(vi.name)) && /^V?OUT$/.test(nm(vo.name)) && volts(net(vo)!) > (railVolts(net(vi)!) ?? 99) + 0.3) bad.push(`the output pin ${vo.num} on ${base(net(vo)!)} and the input pin ${vi.num} on ${base(net(vi)!)}`);
    }
    if (!bad.length) continue;
    const key = `${s.name}|${p.value}|${p.lib}|${how}`;
    const g = groups.get(key);
    if (g) g.refs.push(p.ref); else groups.set(key, { refs: [p.ref], p, sym: s.name, bad, how });
  }
  for (const { refs, p, sym, bad, how } of groups.values()) {
    const who = refs.length === 1 ? `${p.ref} (${p.value})` : `${refs.length} × ${p.value} (${refs.slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''})`;
    const list = `${bad.slice(0, 4).join('; ')}${bad.length > 4 ? `; and ${bad.length - 4} more` : ''}`;
    out.push({
      rule: 'wiring', severity: 'fail',
      title: `${who}: pins do not match KiCad's ${sym} symbol`,
      detail: how === 'names'
        ? `KiCad's library symbol for ${sym} (checked against the datasheet by its librarians) numbers these pins otherwise: ${list}. The symbol used here moves them, so each net lands on the pad of another pin. Check the pinout in ${p.value}'s datasheet, fix the symbol's pin numbers (or use KiCad's), and re-route.`
        : `By KiCad's library symbol for ${sym}, ${list}. The symbol or footprint used here numbers the pins otherwise, so the real chip gets ground or a supply on the wrong pin. Check the pinout in ${p.value}'s datasheet against the symbol and footprint.`,
      nets: [], at: p.at,
    });
  }
  return out;
}
