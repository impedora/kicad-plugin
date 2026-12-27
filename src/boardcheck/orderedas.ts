// A chip, regulator, diode or transistor whose part number is for another part than the one its value names: an
// AMS1117-3.3 ordered as an AMS1117-5.0. partname.ts does the same for resistors and capacitors.
import type { Board, Part } from './board';
import type { Finding } from './rules';
import { ORDERED } from './partname';
import { fixedVolts } from './values';
import { pinouts } from './pinouts';
import { libPinouts } from './libpins';

const plain = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The part number in a field: without the maker's name before it (TI TPS7A2033), a distributor's prefix (595-) or a note after it. */
export function orderNumber(field: string): string {
  const words = field.replace(/\(.*?\)/g, ' ').trim().split(/\s+/).filter((w) => w.length >= 4 && /\d/.test(w) && /[A-Z]/i.test(w));
  return (words[0] ?? '').replace(/^\d{2,4}-(?=[A-Z])/i, '');
}

/** The output voltage of a fixed regulator, from the ways fixedVolts reads and RT9193-28GB, MCP1703AT-3302E, 78L05 and LD1117V33. */
export function outputVolts(v: string): number | null {
  const known = fixedVolts(v);
  if (known !== null) return known;
  let m = v.match(/^(?:RT9\d{3}|SGM20\d\d|AP2\d{3}[A-Z]?)-(\d)(\d)(?=\D|$)/i) ?? v.match(/^MCP17\d\d[A-Z]{0,2}-(\d)(\d)\d{2}/i) ?? v.match(/^LD1117[A-Z]*?(\d)(\d)(?=\D|$)/i);
  if (m) return Number(`${m[1]}.${m[2]}`);
  m = v.match(/^(?:LM|L|MC|UA|NCV|KA|TS|CJ)?78[LM]?(05|06|08|09|12|15|18|24)(?=\D|$)/i);
  return m ? Number(m[1]) : null;
}

/** A TVS diode's standoff voltage: SMAJ24CA is 24 V. */
export const standoff = (v: string): number | null => { const m = v.match(/^(?:SM[ABCF]J?|SMAJ|SMBJ|SMCJ|SMDJ|P[46]SMA|P6KE|1\.5KE)J?(\d+(?:\.\d+)?)(?=C?A)/i); return m ? Number(m[1]) : null; };

const KINDS: [string, RegExp][] = [
  ['an N-channel MOSFET', /^(BSS1(38|23)|2N700[02]|2V700[02]|AO340[0246]|AO3416|SI230[02468]|IRLML(2502|6344|2060|0030|0040|6244)|DMG(2302|1012|3414|6968)|DMN\d|CJ230[02]|CJ2310|FDN33[57])/i],
  ['a P-channel MOSFET', /^(AO340[17]|AO3415|SI230[1357]|SI2333|SI7101|IRLML(6401|6402|2244|5203|9301)|DMG(2305|2301|1013|3415)|DMP\d|BSS84|FDN34[02]|NTR1P|CJ230[15])/i],
  ['an NPN transistor', /^(MMBT|PMBT|2N|PZT|CMPT)?(3904|2222A?)(?!\d)|^(S|SS)(8050|9013|9014)|^BC(8[14]7|337|54[678])(?!\d)/i],
  ['a PNP transistor', /^(MMBT|PMBT|2N|PZT|CMPT)?(3906|2907A?)(?!\d)|^(S|SS)(8550|9012|9015)|^BC(8[05]7|327|55[678])(?!\d)/i],
  ['a Schottky diode', /^(SS[1-5][2-6]|SS1\d0|B58[12]\d|1N58[12]\d|BAT54|PMEG|SK[1-5]\d|SSA?34|MBR)/i],
  ['a TVS diode', /^(SM[ABCF]J\d|SMF\d+(\.\d)?A|P6SMB|P4SMA|P6KE)/i],
  ['a switching diode', /^(1N4148|1N914|BAV(99|70|21)|BAW56|BAS(16|21)|MMSD4148|LL4148)/i],
  ['an ESD protection array', /^(USBLC6|SRV05|TPD\d|PRTR5|RCLAMP|IP4220|ESDA\d)/i],
  ['a load switch', /^(TPS22\d|AP22\d\d|SY628\d|MIC20\d\d|RT97\d\d|STMPS2)/i],
  ['a voltage regulator', /^(AMS1117|LM1117|LD1117|AZ1117|AP2112|AP7361|XC62\d\d|ME62\d\d|RT90\d\d|RT9193|TLV7\d|TPS7A?\d|MCP17\d\d|HT7[35]\d|MIC5\d{3}|LP5907|NCP1117|TLV1117)/i],
];
/** A Schottky in a switching diode's place, or the other way round, still clamps and steers: a choice. */
const DIODE = /Schottky|switching/;
const kindOf = (v: string) => KINDS.find(([, re]) => re.test(v))?.[0];

export function orderedAs(b: Board): Finding[] {
  const list: { p: Part; pn: string; drawn: string }[] = [];
  for (const p of b.parts) {
    if (!/^(U|IC|Q|D|VR|REG|T)\d/i.test(p.ref)) continue;
    const field = Object.entries(p.props ?? {}).find(([k, v]) => ORDERED.test(k) && /[A-Z]/i.test(v) && /\d/.test(v))?.[1];
    const pn = field ? orderNumber(field) : '', drawn = orderNumber(p.value) || p.value.trim();
    if (plain(pn).length < 4 || plain(drawn).length < 4 || plain(pn).startsWith(plain(drawn)) || plain(drawn).startsWith(plain(pn))) continue;
    list.push({ p, pn, drawn });
  }
  if (!list.length) return [];
  list.sort((a, z) => a.p.ref.localeCompare(z.p.ref, 'en', { numeric: true }));
  // The pin checks once more, with each part named by its part number: does the part that is ordered fit the wiring?
  const as = new Map(list.map((x) => [x.p, { ...x.p, value: x.pn }]));
  const wrongPins = (parts: Part[]) => { const x = { ...b, parts }; return [...pinouts(x), ...libPinouts(x)].filter((f) => f.severity === 'fail'); };
  const names = (f: Finding, ref: string) => new RegExp(`(^|[^\\w])${ref.replace(/[^\w]/g, '\\$&')}(?!\\w)`).test(f.title);
  const drawnBad = wrongPins(list.map((x) => x.p)), orderBad = wrongPins([...as.values()]);
  const found = new Map<string, { refs: string[]; p: Part; drawn: string; pn: string; what: string; why: string; severity: 'fail' | 'warn' }>();
  for (const { p, pn, drawn } of list) {
    const say = (what: string, why: string, severity: 'fail' | 'warn' = 'warn') => {
      const k = `${drawn}|${pn}|${what}|${severity}`;
      if (found.has(k)) found.get(k)!.refs.push(p.ref);
      else found.set(k, { refs: [p.ref], p, drawn, pn, what, why, severity });
    };
    const v = outputVolts(drawn), w = outputVolts(pn), a = standoff(drawn), z = standoff(pn), k = kindOf(drawn), l = kindOf(pn);
    const pins = drawnBad.some((f) => names(f, p.ref)) ? undefined : orderBad.find((f) => names(f, p.ref));
    if (v !== null && w !== null && Math.abs(v - w) > 0.04) say(`for ${w} V, not ${v} V`, `the ${w} V version, not ${v} V`);
    else if (a !== null && z !== null && a !== z) say(`for ${z} V, not ${a} V`, `a TVS diode for ${z} V, not ${a} V`);
    else if (k && l && k !== l && !(DIODE.test(k) && DIODE.test(l))) say(l, `${l}, not ${k}`);
    // A value that names no part (USB ESD, PMOS) leaves the part number as the only word on what gets fitted.
    else if (pins) say('a part whose pins do not fit the wiring', `a part whose pins do not fit the wiring here. ${pins.detail.split('. ')[0]}`, /\d/.test(p.value) ? 'warn' : 'fail');
  }
  return [...found.values()].map(({ refs, p, drawn, pn, what, why, severity }): Finding => {
    const n = refs.length, who = n > 1 ? `${n} × ${drawn} (${refs.length > 4 ? `${refs.slice(0, 3).join(', ')} and ${n - 3} more` : refs.join(', ')})` : `${p.ref} (${drawn})`;
    return {
      rule: 'partno', severity, nets: [], at: p.at,
      title: `${who}: part number ${pn} is ${what}`,
      detail: `${n > 1 ? `${refs.join(', ')} are` : `${p.ref} is`} ${drawn} on the board, but the part number an assembly house orders by, ${pn}, is ${why}. Correct the part number, or the ${/pins/.test(what) ? 'symbol and the wiring' : 'value'} if that is the wrong one.`,
    };
  });
}
