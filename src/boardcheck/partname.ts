// What a part is when its Value field is empty. Boards made with atopile leave the Value of every chip empty
// (and of every part, on some) and keep the part number in a field of its own.

import type { Board, Part } from './board';
import { farads, ohms } from './design';
import type { Finding } from './rules';

const blank = (s: string | undefined) => !s || !/[A-Za-z0-9]/.test(s) || /^(DNP|DNF|DNI|N\/?A|TBD|NONE)$/i.test(s.trim());

// 1002 is 100 × 10² ohms; J and K as the last character are × 0.1 and × 0.01.
const codeOhms = (code: string) => Number(code.slice(0, -1)) * ({ J: 0.1, K: 0.01 }[code.slice(-1)] ?? 10 ** Number(code.slice(-1)));
const picofarads = (code: string) => Number(code.slice(0, 2)) * 10 ** Number(code[2]);

const short = (v: number, units: [number, string][]) => {
  const [k, u] = units.find(([k]) => v >= k * 0.9999) ?? units[units.length - 1]!;
  return `${Number((v / k).toPrecision(4))}${u}`;
};
const R = (v: number) => (v === 0 ? '0Ω' : short(v, [[1e6, 'MΩ'], [1e3, 'kΩ'], [1, 'Ω'], [1e-3, 'mΩ']]));
const C = (v: number) => short(v, [[1e-6, 'µF'], [1e-9, 'nF'], [1e-12, 'pF']]);
const L = (v: number) => short(v, [[1e-3, 'mH'], [1e-6, 'µH'], [1e-9, 'nH']]);

/** The value written into a resistor's or capacitor's part number, for the makers whose code is plain. */
export function codedValue(pn: string): string | undefined {
  let m: RegExpMatchArray | null;
  if ((m = pn.match(/^\d{4}W[A-Z\d][FJDB](\d{3}[\dJK])T/))) return R(codeOhms(m[1]!)); // UNI-ROYAL 0603WAF1002T5E
  if ((m = pn.match(/^(?:RC|AC|RT)\d{4}[A-Z]{2}[A-Z]?-?(?:[01]7|7[DWNT]|1[03](?!0))(\d+)([RKM])(\d*)L$/))) return R(Number(`${m[1]}.${m[3] || 0}`) * { R: 1, K: 1e3, M: 1e6 }[m[2]!]!); // Yageo RC0603FR-0710KL
  if ((m = pn.match(/^CL\d\d[A-Z](\d{3})[A-Z]/))) return C(picofarads(m[1]!) * 1e-12); // Samsung CL05B104KO5NNNC
  if ((m = pn.match(/^CC\d{4}[A-Z]{2}(?:X[57]R|NPO|Y5V)[A-Z\d][A-Z]{2}(\d{3})$/))) return C(picofarads(m[1]!) * 1e-12); // Yageo CC0603KRX7R9BB104
  if ((m = pn.match(/^GRM\d{2}[A-Z\d]{5}(\d{3})[A-Z]/))) return C(picofarads(m[1]!) * 1e-12); // Murata GRM155R60J106ME44D
  if ((m = pn.match(/^C\d{4}[CXT](\d{3})[JKMFG]\d[A-Z]{3}/))) return C(picofarads(m[1]!) * 1e-12); // Kemet C0402C104K4RACTU
  return undefined;
}

/** The middle of the range atopile stores as {"min": …, "max": …}. */
function middle(json: string): number | undefined {
  const lo = json.match(/"min"\s*:\s*([\d.e+-]+)/), hi = json.match(/"max"\s*:\s*([\d.e+-]+)/);
  const v = lo && hi ? (Number(lo[1]) + Number(hi[1])) / 2 : NaN;
  return isFinite(v) ? v : undefined;
}

/** Fields that hold the number a part is ordered by, as KiCad users and design tools name them. */
export const ORDERED = /^(MPN|MFN|(BOM[- _]?)?(M(anu)?f(actu)?(actur)?(e?r)?|Mfg)?[. _-]*(Part[. _-]*(No\.?|Num(ber)?|#)?|PN|P\/N|No\.?|R?NO))$/i;
const NUMBER = ['Partnumber', 'MPN', 'Manufacturer Part', 'Manufacturer_Part_Number', 'Manufacturer Part Number', 'Mfr. Part #', 'Part Number', 'PartNumber', 'Part#'];

/** A part's value: its Value field, or what its other fields say when that one is empty. */
export function valueOf(ref: string, field: (name: string) => string): string {
  const value = field('Value');
  // atopile writes 0F for a capacitor it has picked a part for but not a value.
  if (value.trim() && value.trim() !== '~' && value.trim() !== '0F') return codedValue(value.trim()) ?? value;
  for (const [name, say] of [['resistance', R], ['capacitance', C], ['inductance', L]] as const) {
    const plain = field(name);
    if (!blank(plain)) return plain;
    const v = middle(field(`PARAM_${name}`));
    if (v !== undefined) return say(v);
  }
  const pn = NUMBER.map(field).find((s) => !blank(s))?.trim();
  if (!pn) return value;
  // A resistor's part number read as a value would be a wrong one: 0603WAF1002T5E is not 603 ohms.
  return codedValue(pn) ?? (/^(R|C|L|FB)\d/i.test(ref) ? value : pn);
}

/**
 * A resistor or capacitor whose part number is for another value than the one on the board. The factory buys and
 * fits by the part number, so the board gets the wrong part although the schematic is right.
 */
export function partNumbers(b: Board): Finding[] {
  const bad: { p: Part; pn: string; is: string }[] = [];
  for (const p of b.parts) {
    const r = /^R\d/.test(p.ref), c = /^C\d/.test(p.ref);
    const drawn = r ? ohms(p.value) : c ? farads(p.value) : null;
    if (drawn == null) continue;
    for (const [name, text] of Object.entries(p.props ?? {})) {
      const pn = text.trim(), is = ORDERED.test(name) ? codedValue(pn) : undefined;
      if (!is) continue;
      const other = is.endsWith('Ω') !== r, coded = is.endsWith('Ω') ? ohms(is) : farads(is);
      if (coded == null) continue;
      // The nearest stocked value in its place (4.99k for 5.1k, 4.7 µF for 5 µF) is a choice.
      if (!other && Math.abs(coded - drawn) <= (r ? 0.05 : 0.15) * drawn) continue;
      bad.push({ p, pn, is });
      break;
    }
  }
  if (!bad.length) return [];
  // One line for each part number and value, the parts listed together.
  const groups = new Map<string, typeof bad>();
  for (const x of bad.sort((a, z) => a.p.ref.localeCompare(z.p.ref, 'en', { numeric: true }))) {
    const k = `${x.pn}|${x.p.value.trim()}`;
    groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  const say = ([x, ...more]: typeof bad) => {
    const refs = [x!, ...more].map((y) => y.p.ref);
    const who = refs.length > 6 ? `${refs.slice(0, 5).join(', ')} and ${refs.length - 5} more` : refs.length > 1 ? `${refs.slice(0, -1).join(', ')} and ${refs.at(-1)}` : refs[0];
    return `${who} ${refs.length > 1 ? 'are' : 'is'} ${x!.p.value.trim()} on the board, but ${x!.pn} is ${x!.is}`;
  };
  const lines = [...groups.values()].sort((a, z) => z.length - a.length), rest = lines.slice(6).flat().length;
  const [one] = bad;
  return [{
    rule: 'partno', severity: 'warn', nets: [], at: one!.p.at,
    title: bad.length === 1 ? `${one!.p.ref}: its part number is for ${one!.is}, not ${one!.p.value.trim()}` : `${bad.length} parts have the part number of a different value`,
    detail: `${lines.slice(0, 6).map(say).join('; ')}${rest ? `; and ${rest} more` : ''}. An assembly house that orders by part number fits the wrong part. Correct the part number, or the value if that is the wrong one.`,
  }];
}
