// Capacitor voltage ratings: a capacitor rated below the voltage across it (a 6.3 V part on a 12 V rail)
// fails short or bulges; a ceramic near its rating keeps a fraction of its capacitance (DC bias); a
// tantalum above half its rating can fail short; USB VBUS rings above 5 V on hot plug, and with a USB PD
// sink it can be negotiated to 20 V.
//
// A USB PD VBUS is 5 V until the controller asks for more, so a part there is checked against what PD can
// ask for, as a check: the board file does not say which voltage the controller is set to.
//
// The rating comes from what the part says: its value ("100nF/16V"), a Voltage or Rating field, its
// description, or its part number for the makers whose numbers spell it (Murata, Samsung, Yageo, TDK,
// KEMET). The voltage across it comes from its nets' names (+12V, 3V3, VBUS, GND). A part that says
// nothing, or a net with no voltage in its name, is not checked: nothing is guessed.
import type { Board, Part } from './board';
import { base } from './intent';
import { GND, isPower, type Finding } from './rules';

/** The voltage a net's name gives: +12V, 3V3, 1V8, 5V0, +3.3V, VCC_5V, 24V_IN → volts, -5V and VCC_-12V below zero; anything else null. */
export function railVolts(net: string): number | null {
  const n = base(net).toUpperCase();
  if (!n || GND.test(n)) return GND.test(n) ? 0 : null;
  // A ground named for its section (GND_B_300V, GND_ISO_48V, 300V_GND, ISO_GND_48V): the voltage in its name is its offset from earth, and
  // the parts on it see only their own supply above it. It is a ground.
  if (/^(A|D|P|S|C|I)?GND([_-]|$)|^VSS[_-]|(^|_)(ISO_?|SEC_?|HV_?|PRI_?)?GND(\d*)(_|$)/.test(n)) return 0;
  // Enables, power-good lines and LED lines named for a rail are signals (3V3_EN, LED_5V, 5V_OK).
  if (/(^|_|\d)(EN|ENA|ENABLE|PG|PGOOD|POK|GOOD|OK|FAULT|SENSE|SNS|FB|MON|DET|CTRL|SW|DIV|MEAS|ADC)\d?$|^(LED|IND|SIG|EN|PG[PN]?|SENSE|ADC|MEAS|RGB|PIX|NEO)_|_EN_\d+V/.test(n)) return null;
  // A negative rail written without a minus: AVSS_N2V5 and N12V beside AVDD_P2V5, V5N0 beside V5P0.
  let m = /(?:^|_)N(\d{1,2})V(\d{0,2})(?:_|$)/.exec(n) ?? /(?:^|_)V(\d{1,2})N(\d{1,2})(?:_|$)/.exec(n);
  if (m) return -Number(`${m[1]}.${m[2] || 0}`);
  // A minus that opens the name or a part of it (-5V, ISO_-5V, VCC_-12V) is a sign. One between two words is a
  // hyphen: CH2-5V and USB-5V are 5 V.
  const sign = /(?:^|[_\s/])[-\u2212]\d/.test(n) ? -1 : 1;
  m = /(?:^|[^0-9.])\+?(\d{1,2})V(\d{1,2})(?![0-9])/.exec(n);
  if (m) return sign * Number(`${m[1]}.${m[2]}`);
  m = /(?:^|[^A-Z0-9.])\+?(\d{1,3}(?:\.\d{1,2})?)V(?![A-Z0-9])/.exec(n);
  if (m) return sign * Number(m[1]);
  m = /^\+?(\d{1,3}(?:\.\d{1,2})?)V(?:_|$)/.exec(n);
  return m ? Number(m[1]) : null;
}

/** A regulator's output beyond its input: a higher supply, or a lower one between two negative rails (-12 V from -15 V is right). */
export const beyond = (out: number, vin: number) => (out < 0 && vin < 0 ? out < vin - 0.3 : out > vin + 0.3);

/** USB-C sinks that ask the source for more than 5 V (USB PD and its fast-charge cousins). */
export const PD_SINK = /STUSB4500|FUSB302|CYPD31|CYPD3177|HUSB238|IP2721|CH224|AP33772|TPS2588|TPS6598|ZM?PD|PD.?SINK|PD.?TRIGGER|RT1715|SW3516|IP6520/i;

// Part-number voltage codes: Murata and TDK (0J = 6.3 V, 1A = 10 V, 1C = 16 V, 1E = 25 V, 1V = 35 V,
// 1H = 50 V), Samsung's one letter, Yageo's one digit, KEMET's one digit.
const EIA: Record<string, number> = { '0E': 2.5, '0G': 4, '0J': 6.3, '1A': 10, '1C': 16, '1E': 25, '1V': 35, '1H': 50, '1J': 63, '2A': 100, '2D': 200, '2E': 250, '2W': 450, '2J': 630 };
const SAMSUNG: Record<string, number> = { R: 4, Q: 6.3, P: 10, O: 16, A: 25, L: 35, B: 50, C: 100, D: 200, E: 250 };
const YAGEO: Record<string, number> = { '5': 6.3, '6': 10, '7': 16, '8': 25, '9': 50, '0': 100 };
const KEMET: Record<string, number> = { '9': 6.3, '8': 10, '4': 16, '3': 25, '6': 35, '5': 50, '1': 100, '2': 200 };
function fromPartNumber(pn: string): number | null {
  const s = pn.toUpperCase().replace(/[\s-]/g, '');
  let m = /^GR[MJT]\d{3}[A-Z0-9]{2}([0-2][A-Z])\d{3}/.exec(s) ?? /^C\d{4}(?:X5R|X7R|X7S|X6S|X5S|X7T|C0G|NP0|JB|CH)([0-2][A-Z])\d{3}/.exec(s);
  if (m && EIA[m[1]]) return EIA[m[1]];
  if ((m = /^CL\d{2}[A-Z]\d{3}[A-Z]([A-Z])/.exec(s)) && SAMSUNG[m[1]]) return SAMSUNG[m[1]];
  if ((m = /^CC\d{4}[A-Z]{2}(?:X5R|X7R|NPO|X7S|X6S|Y5V)(\d)BB\d{3}/.exec(s)) && YAGEO[m[1]]) return YAGEO[m[1]];
  if ((m = /^C\d{4}C\d{3}[A-Z](\d)[A-Z]/.exec(s)) && KEMET[m[1]]) return KEMET[m[1]];
  return null;
}

/**
 * A capacitor's voltage rating, and where it was read; null when the part does not say. Where its fields
 * disagree (a value saying 4V, a Voltage field 16V), the lowest is taken, as either may be what is
 * bought, and `also` says what the others said.
 */
export function capRating(p: Part): { v: number; from: string; also?: string } | null {
  const props = p.props ?? {};
  const found: { v: number; from: string }[] = [];
  for (const k of Object.keys(props)) {
    if (!/^(voltage|rating|rated.?voltage|voltage.?rating|v|vrated|max.?voltage)$/i.test(k)) continue;
    const m = /^\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*V?(?:DC)?\s*$/i.exec(props[k]);
    if (m) found.push({ v: Number(m[1].replace(',', '.')), from: `its ${k} field` });
  }
  // A voltage written in the value or the description: "100nF/16V", "C_4u7_25V_0402", "CAP CER 0.1UF 16V X7R".
  for (const [text, from] of [[p.value, 'its value'], [props.Description ?? props.Desc ?? '', 'its description']] as const) {
    // "effective 0.5uF at 5V", "@ 3.3V" is an operating point, not a rating.
    for (const m of text.matchAll(/(?:^|[\s/_,(|])(\d{1,4}(?:[.,]\d{1,2})?)\s?V(?:DC)?(?=$|[\s/_,)|])/gi)) if (!/(\bat|@)\s*$/i.test(text.slice(0, m.index! + 1))) found.push({ v: Number(m[1].replace(',', '.')), from });
  }
  for (const k of ['MPN', 'MFR_PN', 'Manufacturer_Part_Number', 'PN', 'Part Number', 'MPN1', 'Mfr. #']) {
    const v = props[k] && fromPartNumber(props[k]);
    if (v) found.push({ v, from: `its part number, ${props[k]}` });
  }
  // A part number inside the value: "10u_0603_CL10A106KP8NNNC".
  for (const t of p.value.split(/[\s_/|,]+/)) { const v = fromPartNumber(t); if (v) found.push({ v, from: `its part number, ${t}` }); }
  const ok = found.filter((f) => f.v > 0);
  if (!ok.length) return null;
  const low = ok.reduce((m, f) => (f.v < m.v ? f : m));
  const others = [...new Set(ok.filter((f) => f.v !== low.v).map((f) => `${f.from.replace(/^its /, '')} says ${f.v} V`))];
  return others.length ? { ...low, also: others.join(', ') } : low;
}

const ceramic = (p: Part) => /X5R|X7R|X6S|X7S|X5S|X7T|Y5V|Z5U|\bMLCC\b|CER(AMIC)?\b|^GR[MJ]|^CL\d|^CC\d{4}|^C\d{4}(X|C)/i.test([p.value, ...Object.values(p.props ?? {})].join(' ')) || /C_\d{4}_\d{4}Metric/.test(p.lib) && !/Tantalum|Elec|CP_/i.test(p.lib);
const classII = (p: Part) => /X5R|X7R|X6S|X7S|X5S|X7T|Y5V|Z5U/i.test([p.value, ...Object.values(p.props ?? {})].join(' '));
const tantalum = (p: Part) => /tantal|CP_Tantalum|^T(AJ|PS|AC|PSE)|^T49\d|^293D|^TR3/i.test([p.lib, p.value, ...Object.values(p.props ?? {})].join(' '));

export function capRatings(b: Board): Finding[] {
  const out: Finding[] = [];
  // KiCad names an unlabelled net after a pin on it: Net-(U1-VBUS) is a VBUS too.
  const isVbus = (net: string) => /^(VBUS|USB_VBUS|VBUS_\w+|\w+_VBUS)$/i.test(base(net)) || /^Net-\([^)]*-VBUS\)$/i.test(base(net));
  const sinks = b.parts.filter((p) => PD_SINK.test(`${p.value} ${p.lib}`));
  const netsOf = (p: Part) => new Set(p.pads.map((q) => q.net).filter(Boolean));
  // A VBUS a USB PD sink can raise to 20 V: the sink is on it, or on its connector's CC lines.
  const pdVbus = new Set<string>();
  for (const s of sinks) {
    const sn = netsOf(s);
    for (const n of sn) if (isVbus(n)) pdVbus.add(n);
    // Linked through a CC line, not through ground or a supply every part shares.
    const cc = new Set([...sn].filter((n) => /(^|_)CC\d?$/i.test(base(n))));
    for (const j of b.parts.filter((p) => /^(J|USB|P|CN)\d/i.test(p.ref) && [...netsOf(p)].some((n) => cc.has(n)))) for (const n of netsOf(j)) if (isVbus(n)) pdVbus.add(n);
  }
  // A host port: the board feeds VBUS out through a power switch, so a cable plugged in does not ring it up.
  const SWITCH = /TPS20\d\d|TPS25\d\d|AP2\d{3}|MIC20\d\d|SY6280|SY628\d|RT97\d\d|STMPS2|NCP380|FPF\d|TPS22\d|SLG59|USB.?POWER.?SWITCH|LOAD.?SWITCH/i;
  const hostVbus = (net: string) => b.parts.some((p) => SWITCH.test(`${p.value} ${p.lib}`) && p.pads.some((q) => q.net === net));
  // What a net carries: its name's voltage; VBUS 5 V, or up to 20 V behind a USB PD sink.
  const volts = (net: string) => (isVbus(net) ? 5 : railVolts(net));
  for (const c of b.parts.filter((p) => /^C\d/.test(p.ref) && p.pads.filter((q) => q.net).length === 2)) {
    const [a, z] = [...new Set(c.pads.map((q) => q.net).filter(Boolean))];
    if (!a || !z) continue;
    const va = volts(a), vz = volts(z);
    // A rail by its name's voltage (USB_+5V) counts as much as one isPower knows.
    if (va === null || vz === null || !(isPower(base(a)) || isPower(base(z)) || /VBUS/i.test(a + z) || /\+\d/.test(base(a) + base(z)))) continue;
    const across = Math.abs(va - vz);
    if (!across) continue;
    const r = capRating(c);
    if (!r) continue;
    const vnet = isVbus(a) ? a : isVbus(z) ? z : '';
    const vbus = !!vnet, pd = pdVbus.has(vnet);
    // Its value and its footprint were chosen for a higher voltage, and only another field says less: which one gets bought is open.
    const says = /value says (\d+(?:\.\d+)?) V/.exec(r.also ?? ''), unsure = !!says && Number(says[1]) >= across;
    const where = `${c.ref} (${c.value}) is rated ${r.v} V, from ${r.from}${r.also ? ` (its ${r.also}: the lowest is taken, as either may be bought)` : ''}, and sits across ${across} V (${base(GND.test(base(a)) ? z : a)}${volts(GND.test(base(a)) ? a : z) ? ` to ${base(GND.test(base(a)) ? a : z)}` : ''})`;
    const nets = [a, z];
    const at = c.at;
    if (pd && r.v < 25) {
      out.push({ rule: 'ratings', severity: r.v < 9 ? 'fail' : 'warn', title: `${c.ref}: rated ${r.v} V on a USB PD VBUS`, detail: `${c.ref} (${c.value}) is rated ${r.v} V, from ${r.from}, on ${base(vnet)}, where a USB PD controller can have the charger raise VBUS to 9, 12, 15 or 20 V. Check what it asks for: this part takes up to ${r.v} V${r.v < 9 ? ', below even the lowest PD voltage' : ''}. 25 V parts cover any fixed PD voltage.`, nets, at });
    } else if (r.v < across) {
      out.push({ rule: 'ratings', severity: unsure ? 'warn' : 'fail', title: `${c.ref}: rated ${r.v} V on a ${across} V rail`, detail: `${where}. Above its rating a capacitor can short or, if electrolytic, vent. Use one rated at least ${across <= 5 ? 10 : Math.ceil((across * 1.5) / 5) * 5} V.`, nets, at });
    } else if (vbus && !pd && r.v < 10 && !hostVbus(vnet)) {
      out.push({ rule: 'ratings', severity: 'info', title: `${c.ref}: rated ${r.v} V on the USB VBUS it is powered from`, detail: `${where}. Plugging a cable in can ring VBUS above 5 V (towards twice it, with a long cable and only ceramic capacitors at the input), so many designs rate the input parts 10 V or more, or add a TVS. Works on most cables as it is.`, nets, at });
    } else if (tantalum(c) && across > 0.6 * r.v) {
      out.push({ rule: 'ratings', severity: 'warn', title: `${c.ref}: tantalum at ${Math.round((100 * across) / r.v)}% of its rating`, detail: `${where}. Tantalum capacitors fail short (and burn) under surge: the makers ask for about 50% derating, more on a low-impedance rail. Use a ${Math.ceil((across * 2) / 5) * 5} V part or a ceramic.`, nets, at });
    } else if (ceramic(c) && classII(c) && across > 0.8 * r.v) {
      out.push({ rule: 'ratings', severity: 'info', title: `${c.ref}: ceramic at ${Math.round((100 * across) / r.v)}% of its rating`, detail: `${where}. A class II ceramic (X5R, X7R) loses much of its capacitance under DC bias: near its rating, a small one keeps a quarter to a half of its marked value. Check the maker's DC-bias curve, or use a higher-rated or larger part.`, nets, at });
    }
  }
  return out;
}
