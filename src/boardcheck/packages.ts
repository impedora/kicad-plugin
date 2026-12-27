// A part ordered in a package that does not fit its footprint: a 0603 resistor's part number on 0402 pads, a W25Q16JVSS
// (the 5.3 mm wide SOIC) on the 3.9 mm one. The package is read from the part number and the footprint from its pads,
// not from its name.
import type { Board, Part, Pad } from './board';
import type { Finding } from './rules';
import { ORDERED } from './partname';
import { orderNumber } from './orderedas';
import { farads, ohms } from './design';

const SAMSUNG: Record<string, string> = { '03': '0201', '05': '0402', '10': '0603', '21': '0805', '31': '1206', '32': '1210' };
const MURATA: Record<string, string> = { '03': '0201', '15': '0402', '18': '0603', '21': '0805', '31': '1206', '32': '1210' };

/** The case size (inches) in a resistor's or capacitor's part number, for the makers whose code is plain. */
export function codedCase(pn: string): string | undefined {
  let m = pn.match(/^(0201|0402|0603|0805|1206|1210|2512)W[A-Z\d][FJDB]\d{3}[\dJK]T/) // UNI-ROYAL
    ?? pn.match(/^(?:RC|AC|RT|CC)(0201|0402|0603|0805|1206|1210|2512)[A-Z]{2}/) // Yageo
    ?? pn.match(/^C(0402|0603|0805|1206|1210)[CXT]\d{3}[JKMFG]\d/); // Kemet
  if (m) return m[1];
  if ((m = pn.match(/^CL(\d\d)[A-Z]\d{3}[A-Z]/))) return SAMSUNG[m[1]!];
  if ((m = pn.match(/^G[RC]M(\d\d)[A-Z\d]{5}\d{3}[A-Z]/))) return MURATA[m[1]!];
  return undefined;
}
const drawnCase = (lib: string) => lib.split(':').pop()!.match(/(?:^|[^\d])(01005|0201|0402|0603|0805|1206|1210|2512)(?:[^\d]|$)/)?.[1];

/** A package by its pads: the usual distance between neighbouring pins, and how far apart the two rows' pad centres are (mm). */
interface Shape { name: string; pitch: number; rows: [number, number]; pins?: number[]; /** Where the feet of the leads stand, from the middle of the part: pads that cover them fit, whatever their centres. */ feet?: [number, number] }
const SHAPE = {
  soic: { name: 'SOIC, 3.9 mm wide', pitch: 1.27, rows: [4.4, 6.2] },
  soicMid: { name: 'SOIC, 5.3 mm wide', pitch: 1.27, rows: [6.6, 8.6], feet: [3.3, 3.95] },
  soicWide: { name: 'SOIC, 7.5 mm wide', pitch: 1.27, rows: [8.3, 10.6] },
  tssop: { name: 'TSSOP', pitch: 0.65, rows: [5, 6.8] },
  msop: { name: 'MSOP, 0.65 mm pitch', pitch: 0.65, rows: [3.7, 5.1] },
  vson8: { name: 'VSON-8, 3 × 3 mm', pitch: 0.65, rows: [2.4, 3.6] },
  msop10: { name: 'MSOP-10', pitch: 0.5, rows: [3.7, 5.1] },
  sot23: { name: 'SOT-23', pitch: 0.95, rows: [1.8, 3.5], pins: [5, 6] },
  sot23x3: { name: 'SOT-23-3', pitch: 1.9, rows: [1.6, 3.3], pins: [3] },
  sc70x3: { name: 'SC-70-3', pitch: 1.3, rows: [1.4, 2.6], pins: [3] },
  sc70: { name: 'SC-70', pitch: 0.65, rows: [1.4, 2.7], pins: [5, 6] },
  lqfp32: { name: 'LQFP-32', pitch: 0.8, rows: [7.8, 9.2] },
  qfn32: { name: 'QFN-32', pitch: 0.5, rows: [4.2, 5.4] },
  lqfp48: { name: 'LQFP-48', pitch: 0.5, rows: [7.8, 9.2] },
  qfn48: { name: 'QFN-48', pitch: 0.5, rows: [6.2, 7.5] },
  lqfp64: { name: 'LQFP-64', pitch: 0.5, rows: [10.6, 12.2] },
  lqfp100: { name: 'LQFP-100', pitch: 0.5, rows: [14.4, 16.4] },
} satisfies Record<string, Shape>;

const TI = /^(?:TPS|TLV|TXS|TXB|SN|LM|LP|OPA|INA|TCA|PCA|TMP|DRV|REF|THS|TPD|BQ|ADS|TCAN|THVD|TMUX|UCC|TLC)[A-Z]*\d[A-Z\d-]*?(DBV|DBZ|DDC|DCK|DGK|DGS|DRB|(?<![RD])PW|DW)[RT]?(?:G4|E4)?(?:Q1|-Q1)?$/i;
const TI_SHAPE: Record<string, Shape[]> = { DBV: [SHAPE.sot23], DDC: [SHAPE.sot23], DBZ: [SHAPE.sot23x3], DCK: [SHAPE.sc70, SHAPE.sc70x3], DGK: [SHAPE.msop], DGS: [SHAPE.msop10], DRB: [SHAPE.vson8], PW: [SHAPE.tssop], DW: [SHAPE.soicWide] };
const MICROCHIP: Record<string, Shape[]> = { SN: [SHAPE.soic], SL: [SHAPE.soic], SM: [SHAPE.soicMid], MS: [SHAPE.msop], ST: [SHAPE.tssop], OT: [SHAPE.sot23], TT: [SHAPE.sot23x3] };

/** The package a chip's part number asks for, and how many pins when the number says. */
export function codedPackage(pn: string): { shapes: Shape[]; pins?: number } | undefined {
  let m: RegExpMatchArray | null;
  if ((m = pn.match(TI))) return { shapes: TI_SHAPE[m[1]!.toUpperCase()]! };
  if ((m = pn.match(/^(?:MCP|24[AL]|25[AL]|93[AL]|PIC)[A-Z\d]*-[A-Z\d]*\/(SN|SL|SM|MS|ST|OT|TT)$/i))) return { shapes: MICROCHIP[m[1]!.toUpperCase()]! };
  if ((m = pn.match(/^W25Q\d+[A-Z]{2}(SN|SS)/i))) return { shapes: [m[1]!.toUpperCase() === 'SN' ? SHAPE.soic : SHAPE.soicMid] };
  if ((m = pn.match(/^STM32[A-Z]\d[A-Z\d]{2}([KCRV])[4-9A-I]([TU])\d/i))) {
    const n = { K: 32, C: 48, R: 64, V: 100 }[m[1]!.toUpperCase()]!, flat = m[2]!.toUpperCase() === 'U';
    const s = flat ? { 32: SHAPE.qfn32, 48: SHAPE.qfn48 }[n] : { 32: SHAPE.lqfp32, 48: SHAPE.lqfp48, 64: SHAPE.lqfp64, 100: SHAPE.lqfp100 }[n];
    return s && { shapes: [s], pins: n };
  }
  return undefined;
}

/** The pitch and row distance of a footprint's pads; null for a socket or a module, or when it carries two footprints in one. */
export function padShape(p: Part): { pitch: number; rows: number; pins: number; /** How long pin 1's pad is across the rows. */ long: number } | null {
  const by = new Map<string, Pad>();
  for (const q of p.pads) {
    if (!/^\d+$/.test(q.num) || !q.layers.some((l) => /Cu/.test(l))) continue;
    if (q.drill && Number(q.num) <= 2) return null; // a socket or a module
    // A pad drawn twice (a second footprint over the first, or an exposed pad in pieces) is no plain pin.
    const other = by.get(q.num);
    if (other && Math.hypot(other.at.x - q.at.x, other.at.y - q.at.y) > 0.3 && Number(q.num) <= 2) return null;
    if (!other) by.set(q.num, q);
  }
  const a = by.get('1'), z = by.get('2');
  if (!a || !z || by.size < 3) return null;
  const first = Math.hypot(z.at.x - a.at.x, z.at.y - a.at.y), pins = [...by.values()];
  if (!first) return null;
  // The usual distance to the nearest pin: pins 1 and 2 sit on two sides of some QFNs.
  const near = pins.map((q) => Math.min(...pins.filter((o) => o !== q).map((o) => Math.hypot(o.at.x - q.at.x, o.at.y - q.at.y)))).sort((x, y) => x - y);
  const pitch = by.size === 3 ? first : near[Math.floor(near.length / 2)]!;
  const ux = (z.at.x - a.at.x) / first, uy = (z.at.y - a.at.y) / first;
  const rows = Math.max(...pins.map((q) => Math.abs((q.at.x - a.at.x) * uy - (q.at.y - a.at.y) * ux)));
  const t = (-(a.rot ?? 0) * Math.PI) / 180, long = Math.abs((Math.cos(t) * uy - Math.sin(t) * ux) * a.w) + Math.abs((-Math.sin(t) * uy - Math.cos(t) * ux) * a.h);
  return { pitch, rows, pins: by.size, long };
}

/** The pitch a KiCad footprint name states (SOIC-8_3.9x4.9mm_P1.27mm), for the chip packages with even rows. */
const namedPitch = (lib: string) => Number(lib.split(':').pop()!.match(/^(?:H|T|HT|M|V|L|HTS|TS)?(?:SOIC|SOP|SSOP|QFP|QFN|DFN|WSON|VSON)-\d+(?:-1EP)?_[\d.]+x[\d.]+mm_P([\d.]+)mm/)?.[1] ?? NaN);

/** Two-lead diodes whose part number names one package: how far apart the two pads' centres are on it (mm). */
const DIODES: [RegExp, string, number, number][] = [
  [/^(1N4148W|B58(17|18|19)W|1N58(17|18|19)HW|MBR05[234]0)(?![A-RT-Z\d])(?!S)/i, 'SOD-123', 2.6, 4.4],
  [/^(1N4148WS|1N58(17|18|19)WS|B58(17|18|19)WS)/i, 'SOD-323', 1.6, 3],
  [/^SMBJ\d/i, 'SMB (DO-214AA)', 3.4, 7],
  [/^SMCJ\d/i, 'SMC (DO-214AB)', 5.4, 9],
  [/^(SS[1-5][2-6]|SS[1-5]10|SMAJ\d[\d.]*C?A)(?![\dA-Z])/i, 'SMA (DO-214AC) or larger', 3.4, 9],
];
/** An inductor's footprint by its size in millimetres (L_6.3x6.3_H3), not a chip size that any small part shares. Leaded parts share their holes too. */
const COIL = /^L_(?!\d{4}_)|^L_\d+(\.\d+)?x\d/;

const mm = (v: number) => `${+v.toFixed(2)} mm`;
const list = (refs: string[]) => (refs.length > 6 ? `${refs.slice(0, 5).join(', ')} and ${refs.length - 5} more` : refs.length > 1 ? `${refs.slice(0, -1).join(', ')} and ${refs.at(-1)}` : refs[0]!);

/** A regulator whose suffix names SOT-223, on a footprint of another package. */
const SOT223 = /^(AP7361C-\d\dE(?![A-Z\d])|AP7361C-\d\dER)/i;

const CHIP_PKG = /^(SOT-?(23|89|223|323)|TO-?(252|263)|SOIC-|TSSOP-)/i;

export function packages(b: Board): Finding[] {
  const small = new Map<string, { refs: string[]; p: Part; pn: string; is: string; on: string }>();
  const chips = new Map<string, { refs: string[]; p: Part; pn: string; is: string; on: string }>();
  const leads: typeof small = new Map();
  const coil: typeof small = new Map();
  const drawn: typeof small = new Map();
  const wrong: typeof small = new Map();
  const put = (to: typeof small, p: Part, pn: string, is: string, on: string) => {
    const k = `${pn}|${on}`;
    if (to.has(k)) to.get(k)!.refs.push(p.ref); else to.set(k, { refs: [p.ref], p, pn, is, on });
  };
  for (const p of [...b.parts].sort((a, z) => a.ref.localeCompare(z.ref, 'en', { numeric: true }))) {
    if (p.dnp) continue;
    const field = Object.entries(p.props ?? {}).find(([k, v]) => ORDERED.test(k) && /[A-Z]/i.test(v) && /\d/.test(v))?.[1];
    const name = p.lib.split(':').pop()!;
    if (/^(LED|D|R|C)\d/.test(p.ref) && COIL.test(name) && !p.pads.some((q) => q.drill)) put(coil, p, p.value, p.ref.startsWith('LED') ? 'LED' : { D: 'diode', R: 'resistor', C: 'capacitor' }[p.ref[0]!]!, name);
    if (/^(D|ZD|TVS|CR)\d/i.test(p.ref)) {
      const pn = (orderNumber(field ?? '') || p.value).trim(), want = DIODES.find(([re]) => re.test(pn)), at = p.pads.filter((q) => q.num && !q.drill && q.layers.some((l) => /Cu/.test(l)));
      if (want && p.pads.length === 2 && at.length === 2) {
        const d = Math.hypot(at[0]!.at.x - at[1]!.at.x, at[0]!.at.y - at[1]!.at.y);
        // Its own package's footprint, drawn a little differently, is the maker's choice.
        const own = new RegExp(`(^|[_-])${want[1].split(' ')[0]}($|[_-])`, 'i').test(name);
        if (!own && d > 0.3 && (d < want[2] || d > want[3])) { put(leads, p, pn, want[1], mm(d)); continue; }
      }
    }
    if (/^(U|IC|VR|PS)\d/i.test(p.ref)) {
      const pn = orderNumber(field ?? '') || p.value.trim();
      if (SOT223.test(pn) && /SOT-?(23|89)(?!\d)|SOIC|DFN|TO-?252/i.test(name)) { put(chips, p, pn, 'SOT-223', 'the pads of another package'); continue; }
    }
    if (/^[RC]\d/.test(p.ref)) {
      const pn = field?.trim() ?? '', is = codedCase(pn), on = drawnCase(p.lib);
      if (is && on && is !== on) put(small, p, pn, is, on);
      // A plain capacitor or resistor given a regulator's or a chip's footprint.
      const plain = p.ref[0] === 'C' ? farads(p.value) : /\d/.test(p.value) ? ohms(p.value) : null;
      if (plain && new Set(p.pads.map((q) => q.num).filter(Boolean)).size >= 3 && CHIP_PKG.test(p.lib.split(':').pop()!)) put(wrong, p, p.value, p.ref[0] === 'C' ? 'capacitor' : 'resistor', p.lib.split(':').pop()!);
    } else if (/^(U|IC|VR|Q|D)\d/i.test(p.ref)) {
      const pn = orderNumber(field ?? '') || orderNumber(p.value), want = codedPackage(pn), got = want && padShape(p);
      // A footprint with a package's name and other pads (drawn by a script) fits no part at all.
      const says = namedPitch(p.lib), pads = got ?? (says ? padShape(p) : null);
      if (says && pads && pads.pins > 3 && !(want && got && want.shapes.some((s) => Math.abs(got.pitch - s.pitch) <= 0.16 * s.pitch && got.rows >= s.rows[0] && got.rows <= s.rows[1])) && Math.abs(pads.pitch - says) > 0.16 * says) { put(drawn, p, p.lib.split(':').pop()!, mm(says), mm(pads.pitch)); continue; }
      if (!want || !got) continue;
      const fits = want.shapes.some((s) => Math.abs(got.pitch - s.pitch) <= 0.16 * s.pitch && ((got.rows >= s.rows[0] && got.rows <= s.rows[1]) || (!!s.feet && (got.rows - got.long) / 2 <= s.feet[0] && (got.rows + got.long) / 2 >= s.feet[1])) && (!s.pins || s.pins.includes(got.pins)))
        && (!want.pins || got.pins >= want.pins);
      if (!fits) put(chips, p, pn, want.shapes[0]!.name, `${got.pins} pads ${mm(got.pitch)} apart, in rows ${mm(got.rows)} apart`);
    }
  }
  const out: Finding[] = [];
  for (const { refs, p, pn, is, on } of chips.values()) out.push({
    rule: 'partno', severity: 'fail', nets: [], at: p.at,
    title: `${list(refs)}: ${pn} does not fit its footprint`,
    detail: `${pn} comes in ${is}, but the footprint (${p.lib.split(':').pop()}) has ${on}. Its pins do not land on the pads. Order the package the footprint is for, or change the footprint.`,
  });
  for (const { refs, p, pn, is, on } of drawn.values()) out.push({
    rule: 'partno', severity: 'fail', nets: [], at: p.at,
    title: `${list(refs)}: the footprint's pads are not those of the package it is named for`,
    detail: `${pn} says its pins are ${is} apart, but the pads on the board are ${on} apart, so the chip's pins do not land on them. Use the footprint from KiCad's library or the maker's.`,
  });
  for (const { refs, p, pn, is, on } of wrong.values()) out.push({
    rule: 'partno', severity: 'fail', nets: [], at: p.at,
    title: `${list(refs)}: a ${is} on a chip's footprint`,
    detail: `${list(refs)} (${pn}) ${refs.length > 1 ? 'are' : 'is'} drawn with ${on}, a footprint for a regulator or a transistor. A ${is} has two ends and does not fit it. Use a footprint such as ${is === 'capacitor' ? 'C' : 'R'}_0805_2012Metric.`,
  });
  for (const { refs, p, pn, is, on } of coil.values()) out.push({
    rule: 'partno', severity: 'fail', nets: [], at: p.at,
    title: `${list(refs)}: ${is === 'LED' ? 'an' : 'a'} ${is} on an inductor's footprint`,
    detail: `${list(refs)}${pn ? ` (${pn})` : ''} ${refs.length > 1 ? 'are' : 'is'} drawn with ${on}, the pads of a power inductor. ${is === 'LED' ? 'An LED' : `A ${is}`} does not reach them. Choose the footprint of the part you order.`,
  });
  for (const { refs, p, pn, is, on } of leads.values()) out.push({
    rule: 'partno', severity: 'warn', nets: [], at: p.at,
    title: `${list(refs)}: ${pn} is not made for its footprint`,
    detail: `${pn} comes in ${is}, but the footprint (${p.lib.split(':').pop()}) has its two pads ${on} apart, centre to centre, for a part of another size. Check the package of the part you order, or change the footprint.`,
  });
  if (small.size) {
    const all = [...small.values()].sort((a, z) => z.refs.length - a.refs.length), n = all.reduce((s, x) => s + x.refs.length, 0);
    const rest = all.slice(6).reduce((s, x) => s + x.refs.length, 0);
    out.push({
      rule: 'partno', severity: 'warn', nets: [], at: all[0]!.p.at,
      title: n === 1 ? `${all[0]!.refs[0]}: its part number is a ${all[0]!.is}, its footprint a ${all[0]!.on}` : `${n} parts have the part number of another size than their footprint`,
      detail: `${all.slice(0, 6).map((x) => `${list(x.refs)}: ${x.pn} is a ${x.is} on ${x.on} pads`).join('; ')}${rest ? `; and ${rest} more` : ''}. An assembly house orders by part number, and a part of another size solders badly or not at all. Correct the part number or the footprint.`,
    });
  }
  return out;
}
