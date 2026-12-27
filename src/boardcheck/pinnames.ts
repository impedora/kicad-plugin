// Pin names for a part that carries none. KiCad writes each pad's pin name when a board is updated from its
// schematic, but a board made by a script or an importer often has only pad numbers and nets: about
// one open-source board in three. Every check that asks which pin a net is on (enables, resets, a regulator's
// input and output, a diode's anode) then has nothing to go by. Two places still say it:
//  - KiCad names a net without a label after one of its pins: Net-(U7-~{SD_MODE}), unconnected-(U2-GAIN_SLOT-Pad2);
//  - a part whose value and footprint match a symbol in KiCad's library has that symbol's pins.
// A part keeps the names it has. The library's are used only where they agree with the names the nets give and
// with the nets themselves: a chip wired in another order is for the pin order checks (libpins.ts) to report.
import type { Board, Pad, Part } from './board';
import { GND, isPower } from './rules';
import { base } from './intent';
import { breakout, pick, samePin, libCandidates, symbol, type LibPin } from './libpins';
import { PINOUTS, jedec3, relead, strip } from './pinouts';
import { ident } from './design';
import mcu from './mcupins.json';
import maker from './makerpins.json';
import { railVolts } from './ratings';

/** A name that says something: not empty, "~", or the pad's own number (KiCad 10 writes that one as "7_7"). */
const said = (q: Pad) => { const f = (q.fn ?? '').trim(); return !!f && f !== '~' && f !== q.num && f !== `${q.num}_${q.num}` && !/^Pin_\d+(_\d+)?$/i.test(f); };

/** The pin names a part's nets give: pad number → name. */
export function namesFromNets(p: Part, refs: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  const nums = new Map<string, Set<string>>();
  for (const q of p.pads) if (q.net && q.num) nums.set(q.net, (nums.get(q.net) ?? new Set()).add(q.num));
  for (const [net, on] of nums) {
    const m = net.match(/(?:^|\/)(?:unconnected|net|noconn)-\((.*)\)$/i);
    if (!m || !m[1].toUpperCase().startsWith(p.ref.toUpperCase())) continue;
    // A part of several units is named by unit: Net-(K2B-NO1), unless K2B is a part itself.
    let rest = m[1].slice(p.ref.length);
    if (/^[A-Z]-/.test(rest) && !refs.has(p.ref + rest[0])) rest = rest.slice(1);
    if (!rest.startsWith('-')) continue;
    const [, name, pad] = rest.slice(1).match(/^(.*?)(?:-?Pad([A-Z0-9_$.]+))?$/i)!;
    if (!name || name === '~' || name === pad || /^Pin_\d+$/i.test(name)) continue;
    // Without a pad number the name fits only when a single pin is on the net.
    if (pad ? on.has(pad) : on.size === 1) out.set(pad ?? [...on][0], name);
  }
  return out;
}

/** KiCad's electrical type for each role in the library table; for a signal pin, one that is no supply. */
const TYPE: Record<string, string> = { G: 'power_in', M: 'power_in', P: 'power_in', O: 'power_out', N: 'no_connect', D: 'bidirectional', '-': 'passive' };

type Names = { t: string[]; n: Record<string, number> };
/** Microcontrollers, FPGAs and memories from KiCad's library, then parts that at least two makers named alike on their boards. */
const TABLES = [mcu, maker] as unknown as Names[];
const read = (t: string): LibPin[] => t.split(';').map((x) => { const [num, role, name] = x.split(':'); return { num, role: role as LibPin['role'], name: name ?? '' }; });
/** The package of a footprint, for parts of up to six pins, whose pin order depends on it. */
const pack = (fp: string) => (fp.toUpperCase().match(/SOT-?23(-\d)?|SOT-?223|SOT-?89|SC-?70|SOT-?363|TO-?92|TO-?220|TO-?252|TO-?263|SOIC|SOP|TSSOP|MSOP|VSSOP|QFN|DFN|SON|LGA|BGA|QFP|DIP/)?.[0] ?? '').replace(/-/g, '');

/** Whether a small part's pads are numbered as KiCad's own footprint numbers them: a project library may do it otherwise. */
const standard = (p: Part) => {
  const n = new Set(p.pads.map((q) => q.num).filter(Boolean)).size;
  if (n > 4 || /^Package_/i.test(p.lib)) return true;
  return /SOT-?23(?!-?\d)|SC-?59/i.test(p.lib) ? jedec3(p) : relead(p) === p && /TO-?2\d\d|SOT-?223|SOT-?89|DPAK/i.test(p.lib);
};

/** A part's pins from the table of microcontrollers and of parts that several makers drew alike. */
export function known(p: Part): { name: string; pins: LibPin[] } | null {
  const nums = new Set(p.pads.map((q) => q.num).filter((n) => n && n !== '~')), n = nums.size;
  const v = (p.value.toUpperCase().split(/[\s,(]/)[0] ?? '').replace(/^SN(?=74|65|75)/, ''), fp = p.lib.split(':').pop() ?? '';
  if (v.length < 5 || !/\d/.test(v) || (n <= 6 && !pack(fp)) || !standard(p)) return null;
  for (let k = v.length; k >= Math.max(5, v.length - 9); k--) {
    const s = v.slice(0, k), rest = v.slice(k);
    if (rest && (/\d$/.test(s) && /^\d/.test(rest))) continue;
    if (rest && !/^[-_/#.]?[A-Z0-9]{0,8}([-_/#.][A-Z0-9]{1,6}){0,2}\+?$/.test(rest)) continue;
    for (const c of n <= 6 ? [`${s}@${pack(fp)}|${n}`] : [`${s}|${n}`, `${s}|${n - 1}`, `${s}|${n + 1}`]) for (const X of TABLES) if (c in X.n) return { name: s, pins: read(X.t[X.n[c]]) };
  }
  return null;
}
/** A transistor or regulator of three or four pins on the footprint KiCad's symbol names (SOT-23, SOT-223-3_TabPin2). */
function small(p: Part): { name: string; pins: LibPin[] } | null {
  const plain = (f: string) => f.replace(/_(Vertical|Horizontal\w*|HandSolder\w*|Inline_Wide|Handsoldering|Wide)$/i, (m) => (/Inline/i.test(m) ? '_Inline' : ''));
  const fp = plain(p.lib.split(':').pop() ?? ''), nums = new Set(p.pads.map((q) => q.num).filter(Boolean));
  if (nums.size < 3 || nums.size > 4 || !standard(p)) return null;
  const fits = libCandidates(p.value).map((n) => ({ name: n, ...symbol(n) })).filter((x) => x.pins.length === nums.size && x.pins.every((q) => nums.has(q.num)) && plain(x.fp) === fp);
  return fits.length && new Set(fits.map((x) => JSON.stringify(x.pins))).size === 1 ? fits[0] : null;
}
/** The hand-checked table (pinouts.ts), which knows some of a part's pins. */
function hand(p: Part): { name: string; pins: LibPin[] } | null {
  const n = new Set(p.pads.map((q) => q.num).filter(Boolean)).size, id = ident(p);
  if (!standard(p)) return null;
  const o = PINOUTS.find((x) => (x.n === n || x.n === n - 1) && !x.only && x.match.test(id) && !x.not?.test(id));
  return o ? { name: o.name, pins: Object.entries(o.pads).map(([num, [r, name]]) => ({ num, role: (r === 'N' ? 'M' : 'GPO'.includes(r) ? r : 'D') as LibPin['role'], name: name === 'coil' ? '' : name.split('/')[0] })) } : null;
}
/** Some symbols call a ground pin a supply: V_SS, CPGND. */
export const roleOf = (x: LibPin, of: string) => (x.role === 'P' && /GND|^V_?SS/.test(x.name) && !/^L29\d/i.test(of) ? 'G' : x.role);

/** The library symbol for a part, when nothing on the board speaks against it. */
function library(p: Part, names: Map<string, string>) {
  // One row of holes is a breakout board's header, not the chip it is named for.
  const own = pick(p), lib = strip(p) ? (own && !breakout(p, own.name) ? own : null) : own ?? small(p) ?? known(p) ?? hand(p);
  if (!lib) return null;
  const pins = lib.pins.map((x) => ({ ...x, role: roleOf(x, lib.name) }));
  const net = (num: string) => p.pads.find((q) => q.num === num && q.net)?.net ?? '';
  const up = (n: string) => (railVolts(n) ?? 0) > 0, gnd = (n: string) => GND.test(base(n));
  // Ground on another pin than the symbol's, while the ground pin carries a net the board has a name for.
  if (pins.some((x) => x.role === 'G' && net(x.num) && !gnd(net(x.num)) && !/^(unconnected|net)-\(/i.test(base(net(x.num)))) && pins.some((x) => x.role === 'D' && gnd(net(x.num)))) return null;
  // A name of several (PA13/SWDIO) or with a unit's number before it (1Q of a 74HC74) is the same pin.
  const agree = (a: string, b: string) => { const w = (t: string) => t.toUpperCase().split(/[/_,(){}~ ]+/).map((x) => x.replace(/^\d(?=[A-Z])/, '')).filter(Boolean); return samePin(a, b) || w(a).some((x) => w(b).includes(x)); };
  let against = 0, by = 0;
  for (const x of pins) {
    const n = net(x.num), told = names.get(x.num);
    if (told && x.name) agree(told, x.name) ? by++ : against++;
    if (!n) continue;
    if (x.role === 'G') { if (gnd(n)) by++; else if (up(n)) against += 2; }
    // A big chip may have a supply it does not use on ground (an STUSB4500's VSYS).
    if ((x.role === 'P' || x.role === 'O') && x.name) { if (up(n)) by++; else if (gnd(n)) against += pins.length > 14 ? 1 : 2; }
  }
  return against > 1 || (against && (pins.length <= 14 || by < 4 * against)) ? null : { ...lib, pins };
}

/** Name the pins of every part that has no names, from its nets and from KiCad's library. The count of parts named. */
export function namePins(b: Board): number {
  const refs = new Set(b.parts.map((p) => p.ref));
  let named = 0;
  for (const p of b.parts) {
    if (p.pads.length < 2 || p.pads.some(said)) continue;
    const names = namesFromNets(p, refs), types = new Map<string, string>();
    const lib = library(p, names);
    for (const x of lib?.pins ?? []) {
      // Not connected in the symbol but on a rail here: another variant, whose pin does something (a TJA1051T/3's VIO).
      if (x.role === 'N' && p.pads.some((q) => q.num === x.num && isPower(base(q.net)))) continue;
      if (x.name && !names.has(x.num)) names.set(x.num, x.name);
      types.set(x.num, TYPE[x.role]);
    }
    // A diode or an LED with one end named: the other end is the other one.
    const wired = [...new Set(p.pads.filter((q) => q.net).map((q) => q.num))];
    if (wired.length === 2 && names.size === 1) {
      const [num, name] = [...names][0], other = wired.find((n) => n !== num);
      if (other && /^[AK]$/i.test(name)) names.set(other, /^A$/i.test(name) ? 'K' : 'A');
    }
    if (!names.size) continue;
    named++;
    // Some of the pins still without a name: a check that reports a missing pin has to leave the part alone.
    p.named = lib && wired.every((n) => lib.pins.some((x) => x.num === n)) ? 'library' : 'nets';
    for (const q of p.pads) if (names.has(q.num)) { q.fn = names.get(q.num); if (!q.type && types.has(q.num)) q.type = types.get(q.num); }
  }
  return named;
}
