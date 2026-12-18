/**
 * Pin names and electrical types read from the schematic, for boards that do not carry them.
 *
 * KiCad 6 and later copy each symbol pin's name and type onto the board's pads (pinfunction,
 * pintype); KiCad 5 boards have neither, so most part checks (swapped buses, LDO capacitors,
 * crystal load, flyback diodes...) had nothing to go on. When the schematic sits next to the board
 * (legacy .sch with its -cache.lib, or .kicad_sch), this reads it and fills the pads by reference
 * and pin number, the same mapping KiCad itself uses when it writes pinfunction.
 */
import { parseSExp, type SExp } from '../import/kicad';
import type { Board } from './board';

export interface SchFile { name: string; text: string }
interface Pin { fn: string; type: string }
/** Reference → the symbols placed under it (with their value) → pin number → name and type. Copied sheets keep
 * stale instance references from other projects, so one reference can name more than one symbol. */
export type PinMap = Map<string, { value: string; pins: Map<string, Pin> }[]>;
const put = (out: PinMap, ref: string, value: string, pins: Map<string, Pin>) => {
  if (!ref || ref.endsWith('?') || ref.startsWith('#') || !pins.size) return;
  const list = out.get(ref) ?? [];
  if (!list.some((c) => c.pins === pins && c.value === value)) list.push({ value, pins });
  out.set(ref, list);
};

const LEGACY_TYPE: Record<string, string> = {
  I: 'input', O: 'output', B: 'bidirectional', T: 'tri_state', P: 'passive', U: 'unspecified',
  W: 'power_in', w: 'power_out', C: 'open_collector', E: 'open_emitter', N: 'no_connect',
};

/** KiCad 5 overbars toggle with "~" ("~RESET", "~CS~/DATA"); KiCad 6 writes "~{RESET}". A lone "~" is no name. */
export function legacyName(n: string): string {
  if (n === '~' || n === '') return '';
  if (!n.includes('~')) return n;
  let out = '', on = false;
  for (const ch of n) {
    if (ch === '~') { out += on ? '}' : '~{'; on = !on; } else out += ch;
  }
  return on ? out + '}' : out;
}

const unquote = (s: string) => s.replace(/^"(.*)"$/, '$1');

/** Symbols in legacy .lib files (the project's -cache.lib, or its own library): name → pins. */
function legacyLibs(files: SchFile[]): Map<string, Map<string, Pin>> {
  const defs = new Map<string, Map<string, Pin>>();
  // The cache wins over a project library of the same name: it is what the schematic was drawn with.
  const libs = files.filter((f) => /\.lib$/i.test(f.name)).sort((a, b) => Number(/-cache\.lib$/i.test(b.name)) - Number(/-cache\.lib$/i.test(a.name)));
  for (const f of libs) {
    let cur: Map<string, Pin> | undefined, names: string[] = [];
    for (const raw of f.text.split('\n')) {
      const line = raw.trim();
      if (line.startsWith('DEF ')) { cur = new Map(); names = [line.split(/\s+/)[1].replace(/^~/, '')]; continue; }
      if (!cur) continue;
      if (line.startsWith('ALIAS ')) { names.push(...line.split(/\s+/).slice(1)); continue; }
      if (line.startsWith('X ')) {
        const t = line.split(/\s+/);
        // X name number x y length orientation sizenum sizename unit convert etype [shape]
        if (t.length >= 12 && !cur.has(t[2])) cur.set(t[2], { fn: legacyName(t[1]), type: LEGACY_TYPE[t[11]] ?? 'unspecified' });
        continue;
      }
      if (line.startsWith('ENDDEF')) {
        // A project library ("board.lib") is named by its file: the schematic says "board:Part".
        const stem = /-cache\.lib$/i.test(f.name) ? '' : f.name.replace(/\.lib$/i, '') + '_';
        for (const n of names) for (const k of stem ? [stem + n, n] : [n]) if (!defs.has(k)) defs.set(k, cur);
        cur = undefined;
      }
    }
  }
  return defs;
}

function legacy(files: SchFile[], out: PinMap): void {
  const defs = legacyLibs(files);
  if (!defs.size) return;
  const find = (id: string) => defs.get(id.replace(':', '_')) ?? defs.get(id) ?? defs.get(id.split(':').pop()!);
  for (const f of files) {
    if (!/\.sch$/i.test(f.name)) continue;
    const blocks = f.text.split('$Comp');
    for (const b of blocks.slice(1)) {
      const body = b.split('$EndComp')[0];
      const l = /^\s*L\s+(\S+)\s+(\S+)/m.exec(body);
      if (!l) continue;
      const pins = find(l[1]);
      if (!pins) continue;
      const refs = new Set<string>([l[2]]);
      const f0 = /^\s*F\s+0\s+"([^"]*)"/m.exec(body);
      if (f0) refs.add(f0[1]);
      for (const m of body.matchAll(/AR\s+Path="[^"]*"\s+Ref="([^"]*)"/g)) refs.add(m[1]);
      const value = /^\s*F\s+1\s+"([^"]*)"/m.exec(body)?.[1] ?? '';
      for (const r of refs) put(out, r, value, pins);
    }
  }
}

type L = SExp[];
const isL = (x: SExp): x is L => Array.isArray(x);
const kids = (x: L, name: string) => x.filter((c): c is L => isL(c) && c[0] === name);
const kid = (x: L, name: string) => x.find((c): c is L => isL(c) && c[0] === name);
const str = (x: SExp | undefined) => (typeof x === 'string' ? unquote(x) : '');

function symbolPins(sym: L, all: Map<string, L>, depth = 0): Map<string, Pin> {
  const pins = new Map<string, Pin>();
  const walk = (s: L) => {
    for (const p of kids(s, 'pin')) {
      const num = str(kid(p, 'number')?.[1]);
      const name = str(kid(p, 'name')?.[1]);
      if (num && !pins.has(num)) pins.set(num, { fn: name === '~' ? '' : name, type: str(p[1]) || 'unspecified' });
    }
    for (const u of kids(s, 'symbol')) walk(u);
  };
  walk(sym);
  const ext = kid(sym, 'extends');
  if (!pins.size && ext && depth < 4) {
    const parent = [...all.entries()].find(([k]) => k === str(ext[1]) || k.endsWith(':' + str(ext[1])))?.[1];
    if (parent) return symbolPins(parent, all, depth + 1);
  }
  return pins;
}

function modern(files: SchFile[], out: PinMap): void {
  const libs = new Map<string, L>();
  const placed: { key: string; uuid: string; refs: string[]; value: string }[] = [];
  const byPath: { uuid: string; ref: string }[] = [];
  for (const f of files) {
    if (!/\.kicad_sch$/i.test(f.name)) continue;
    let root: SExp;
    try { root = parseSExp(f.text); } catch { continue; }
    if (!isL(root)) continue;
    const ls = kid(root, 'lib_symbols');
    if (ls) for (const s of kids(ls, 'symbol')) { const n = str(s[1]); if (n && !libs.has(n)) libs.set(n, s); }
    for (const s of kids(root, 'symbol')) {
      const key = str(kid(s, 'lib_name')?.[1]) || str(kid(s, 'lib_id')?.[1]);
      if (!key) continue;
      const refs: string[] = [];
      let value = '';
      for (const p of kids(s, 'property')) { if (str(p[1]) === 'Reference') refs.push(str(p[2])); if (str(p[1]) === 'Value') value = str(p[2]); }
      const inst = kid(s, 'instances');
      if (inst) for (const proj of kids(inst, 'project')) for (const path of kids(proj, 'path')) { const r = str(kid(path, 'reference')?.[1]); if (r) refs.push(r); }
      placed.push({ key, uuid: str(kid(s, 'uuid')?.[1]), refs, value });
    }
    // KiCad 6 keeps every sheet's references in the root sheet, by path; the last step is the symbol's uuid.
    const si = kid(root, 'symbol_instances');
    if (si) for (const path of kids(si, 'path')) { const r = str(kid(path, 'reference')?.[1]); const u = str(path[1]).split('/').pop() ?? ''; if (r && u) byPath.push({ uuid: u, ref: r }); }
  }
  if (!libs.size) return;
  const cache = new Map<string, Map<string, Pin>>();
  const pinsOf = (key: string) => {
    if (!cache.has(key)) { const s = libs.get(key); cache.set(key, s ? symbolPins(s, libs) : new Map()); }
    return cache.get(key)!;
  };
  const byUuid = new Map(placed.map((p) => [p.uuid, p]));
  for (const p of placed) for (const r of p.refs) put(out, r, p.value, pinsOf(p.key));
  for (const { uuid, ref } of byPath) { const p = byUuid.get(uuid); if (p) put(out, ref, p.value, pinsOf(p.key)); }
}

const NET_TYPE: Record<string, string> = { BiDi: 'bidirectional', '3state': 'tri_state', openCol: 'open_collector', openEm: 'open_emitter', NotConnected: 'no_connect', unspc: 'unspecified' };

/**
 * The netlist KiCad exported for the board (.net): every library part's pins, and which part each
 * reference is. KiCad 5 boards were made from it, so it covers projects whose symbols live in
 * KiCad's own libraries and have no cache next to the board.
 */
function netlist(files: SchFile[], out: PinMap): void {
  for (const f of files) {
    if (!/\.net$/i.test(f.name) || !/^\s*\(\s*export\b/.test(f.text)) continue;
    let root: SExp;
    try { root = parseSExp(f.text); } catch { continue; }
    if (!isL(root)) continue;
    const parts = new Map<string, Map<string, Pin>>();
    const lp = kid(root, 'libparts');
    if (lp) for (const p of kids(lp, 'libpart')) {
      const lib = str(kid(p, 'lib')?.[1]), part = str(kid(p, 'part')?.[1]);
      const pins = new Map<string, Pin>();
      const ps = kid(p, 'pins');
      if (ps) for (const q of kids(ps, 'pin')) {
        const num = str(kid(q, 'num')?.[1]), name = str(kid(q, 'name')?.[1]), type = str(kid(q, 'type')?.[1]);
        if (num && !pins.has(num)) pins.set(num, { fn: name.includes('~{') ? name : legacyName(name), type: NET_TYPE[type] ?? (type || 'unspecified') });
      }
      if (!pins.size) continue;
      const names = [part];
      const al = kid(p, 'aliases');
      if (al) for (const a of kids(al, 'alias')) names.push(str(a[1]));
      for (const n of names) { parts.set(`${lib}:${n}`, pins); if (!parts.has(n)) parts.set(n, pins); }
    }
    const cs = kid(root, 'components');
    if (cs) for (const c of kids(cs, 'comp')) {
      const ref = str(kid(c, 'ref')?.[1]), src = kid(c, 'libsource');
      if (!ref || !src || out.has(ref)) continue;
      const lib = str(kid(src, 'lib')?.[1]), part = str(kid(src, 'part')?.[1]);
      const pins = parts.get(`${lib}:${part}`) ?? parts.get(part);
      if (pins) put(out, ref, str(kid(c, 'value')?.[1]), pins);
    }
  }
}

/** Every symbol's pins in the schematic files given (and the exported netlist), by reference. */
export function schematicPins(files: SchFile[]): PinMap {
  const out: PinMap = new Map();
  legacy(files, out);
  modern(files, out);
  netlist(files, out);
  return out;
}

/**
 * Fills pad names and types from the schematic on parts whose pads carry none. Parts that already
 * have them (a KiCad 6+ board) are left alone. Returns how many parts were filled.
 */
export function applyPins(board: Board, files: SchFile[]): number {
  if (!files.length) return 0;
  const bare = board.parts.filter((p) => p.pads.length && !p.pads.some((q) => q.fn !== undefined || q.type !== undefined));
  if (!bare.length) return 0;
  const map = schematicPins(files);
  let n = 0;
  const norm = (v: string) => v.trim().toUpperCase();
  for (const part of bare) {
    const list = map.get(part.ref);
    if (!list) continue;
    // More than one symbol under this reference (stale references in a copied sheet): the one whose value is the part's.
    const same = list.filter((c) => norm(c.value) === norm(part.value));
    const pick = same.length ? same : list;
    if (pick.some((c) => c.pins !== pick[0].pins)) continue;
    const pins = pick[0].pins;
    let hit = false;
    for (const pad of part.pads) {
      const pin = pins.get(pad.num);
      if (!pin) continue;
      if (pin.fn) pad.fn = pin.fn;
      pad.type = pin.type;
      hit = true;
    }
    if (hit) n++;
  }
  return n;
}
