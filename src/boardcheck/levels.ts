// A 5 V output wired straight into a 3.3 V pin: a USB-serial chip, a transceiver, a timer or a charger's status pin that
// runs from 5 V and drives a processor that takes 3.6 V, and a 5 V microcontroller on a 3.3 V flash or memory card.
// Only outputs that drive high themselves count: an open-drain one takes its high level from the pull-up (io.ts).
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { type Finding } from './rules';
import { ident, ohms, pinNames } from './design';
import { gnd } from './pinouts';
import { LOW_VOLT, volts } from './io';

const live = (n?: string | null): n is string => !!n && !/^unconnected-/i.test(n);
const who = (p: Part) => `${p.ref}${p.value ? ` (${p.value})` : ''}`;
const nameOf = (q: Pad) => pinNames(q)[0] ?? `pin ${q.num}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

interface Driver {
  part: RegExp;
  not?: RegExp;
  /** Its output: by name, and by pad number for a symbol without names, with the pad count that numbering is for. */
  out: RegExp;
  num?: [pads: number, out: string, supply: string];
  /** The supply its output swings to. */
  supply: RegExp;
  severity: 'fail' | 'warn';
  why: string;
  fix: string;
}
const DRIVERS: Driver[] = [
  { part: /\bCH34[01][A-Z]?\b/i, not: /CH340K/i, out: /^(TXD?|DTR#?|RTS#?)$/, num: [16, '2', '16'], supply: /^V(CC|DD)$/, severity: 'fail',
    why: 'Its outputs swing to its own VCC (at least VCC - 0.6 V)', fix: 'Run it from 3.3 V (VCC and V3 both on 3.3 V)' },
  { part: /MAX(48[1357]|1487)(?!\d)|SN75(176|LBC184)|SP485|ADM485|ST485|LTC?485|SN65HVD(05|06|07|08)\b/i, out: /^(RO|R|RXD?)$/, num: [8, '1', '8'], supply: /^V(CC|DD)$/, severity: 'fail',
    why: "Its receiver output swings to its own supply", fix: 'Use a 3.3 V transceiver (MAX3485, SP3485, THVD1410)' },
  { part: /TJA1050|TJA105[015]T?(?![\d/])|MCP2551|MCP2561(?!FD)|SN65HVD25[01]|PCA82C25[01]|TCAN105[01](?!\w*V)|TJA1055T?(?!\/3)/i, not: /\/3|TJA10\d\dT?K?\/?3|MCP256\d-?[EH]?\/?FD/i, out: /^(RXD?|R)$/, num: [8, '4', '3'], supply: /^V(CC|DD)$/, severity: 'fail',
    why: 'Its RXD output swings to its own supply', fix: 'Use the version with a VIO pin on 3.3 V, or a 3.3 V transceiver (SN65HVD230, TCAN330)' },
  { part: /\bMCP738(31|11)/i, out: /^STAT\d?$/, num: [5, '1', '4'], supply: /^V(DD|CC)$/, severity: 'fail',
    why: 'Its STAT pin is a tri-state output that drives high, to VDD, when the battery is full', fix: 'Use the MCP73832, whose STAT is open drain, with a pull-up to 3.3 V' },
  { part: /\bHX711/i, out: /^D?OUT$/, num: [16, '12', '16'], supply: /^DVDD$/, severity: 'fail',
    why: 'Its DOUT swings to DVDD', fix: 'Put DVDD on 3.3 V (it takes 2.6 to 5.5 V, apart from the analog supply)' },
  { part: /MCP3[02]0[1248]\b/i, out: /^(D?OUT|SDO)$/, supply: /^V(DD|CC)$/, severity: 'fail',
    why: 'Its data output swings to VDD', fix: 'Run its VDD from 3.3 V and keep only VREF or the input divider at the higher voltage' },
  { part: /(TLC|LMC|ICM7|TS|TLV)555/i, out: /^(OUT|OUTPUT|Q)$/, num: [8, '3', '8'], supply: /^V(CC|DD)\+?$/, severity: 'fail',
    why: 'This CMOS timer drives its output all the way to its supply', fix: 'Run it from 3.3 V' },
  { part: /\b(NE|SE|SA|NA|LM)555/i, out: /^(OUT|OUTPUT|Q)$/, num: [8, '3', '8'], supply: /^V(CC|DD)\+?$/, severity: 'warn',
    why: 'Its output goes to about 1.5 V below its supply when high', fix: 'Use a CMOS timer (TLC555) on 3.3 V' },
  { part: /74HCT?\d+|74AHCT?\d*(G\d+)?|74ACT?\d+|CD4\d\d\d/i, not: /LVC|74LV/i, out: /^(\d?Y\d?|Q\d?|Q[A-H]'?|O\d)$/, supply: /^V(CC|DD)$/, severity: 'fail',
    why: 'Its outputs swing to its own supply', fix: 'Run it from 3.3 V, or use a 74LVC part on 3.3 V, whose inputs take 5 V' },
];
/** Boards and modules with a 3.3 V-only processor that their name does not say. The RP2350's pins take 5 V while it is powered. */
const LOW_BOARD = /RASPBERRY.?PI|\bPICO\b|XIAO|TEENSY.?[34]|NICE.?NANO|SUPERMINI/i;
const TAKES_5V = /RP235\d|PICO.?2|RASPBERRY PI PICO 2|LEVEL|SHIFT|HEADER|CONN/i;
const isLow = (p: Part) => p.pads.length >= 8 && (LOW_VOLT.test(ident(p)) || LOW_BOARD.test(ident(p))) && !TAKES_5V.test(ident(p));
/** The voltage of a part's supply pin, when every pin of that name is on a rail whose voltage is known. */
function supplyOf(p: Part, pick: (q: Pad) => boolean): { v: number; net: string } | null {
  const qs = p.pads.filter((q) => live(q.net) && pick(q)), vs = qs.map((q) => volts(q.net));
  if (!qs.length || vs.some((v) => v === null) || new Set(vs).size > 1) return null;
  return { v: vs[0]!, net: qs[0]!.net };
}
/** The nets a signal reaches straight, or through a resistor too small to limit the current. */
function reach(b: Board, net: string): string[] {
  const through = b.parts.filter((r) => /^R\d/i.test(r.ref) && r.pads.length === 2 && r.pads.some((q) => q.net === net) && (ohms(r.value) ?? 1e9) <= 100)
    .map((r) => r.pads.find((q) => q.net !== net)?.net).filter(live);
  return [net, ...through.filter((n) => !gnd(n) && volts(n) === null)];
}

function fiveVoltOutputs(b: Board): Finding[] {
  const out: Finding[] = [];
  const lows = b.parts.filter(isLow);
  if (!lows.length) return out;
  for (const p of b.parts) {
    const id = ident(p), d = DRIVERS.find((x) => x.part.test(id) && !x.not?.test(id));
    if (!d || lows.includes(p)) continue;
    const named = p.pads.some((q) => pinNames(q).some((t) => d.out.test(t)));
    const isOut = (q: Pad) => named ? pinNames(q).some((t) => d.out.test(t.replace(/^~/, ''))) : !!d.num && p.pads.length === d.num[0] && q.num === d.num[1];
    const s = supplyOf(p, (q) => pinNames(q).some((t) => d.supply.test(t)) || (!named && !!d.num && p.pads.length === d.num[0] && q.num === d.num[2]));
    if (!s || s.v < 4.5) continue;
    const hits = p.pads.filter((q) => isOut(q) && live(q.net) && volts(q.net) === null && !gnd(q.net)).flatMap((q) => reach(b, q.net).flatMap((n) => lows.flatMap((u) => {
      const x = u.pads.find((y) => y.net === n);
      return x ? [{ q, u, x }] : [];
    })));
    if (!hits.length) continue;
    const { q, u, x } = hits[0]!, pins = [...new Set(hits.map((h) => nameOf(h.q)))];
    out.push({ rule: 'mcu', severity: d.severity, title: `${who(p)}: ${s.v} V ${d.severity === 'warn' ? 'timer' : 'output'} into ${u.ref}'s 3.3 V pin`,
      detail: `${p.ref}'s ${list(pins)} ${pins.length > 1 ? 'go' : 'goes'} straight to ${who(u)}, ${nameOf(x)} on ${base(q.net)}, and ${p.ref} runs from ${base(s.net)}, ${s.v} V. ${d.why}, and ${u.ref}'s pins take about 3.6 V at most: ${d.severity === 'fail' ? 'the extra voltage is forced through the pin\'s protection diode into the 3.3 V supply, which can damage the chip at once or over time.' : 'that is right at the limit, and over it when 5 V runs high.'} ${d.fix}, or put a divider or level shifter in the line.`, nets: [q.net], at: q.at });
  }
  return out;
}

/** 3.3 V parts whose inputs may not go above their own supply, and the names of those inputs. */
const SLAVES: { part: RegExp; what: string }[] = [
  { part: /AT25(SF|DF|SL)\d|W25Q\d|GD25Q|MX25[LV]|IS25LP|SST2[56]V/i, what: 'flash chip' },
  { part: /MICRO.?SD|SD.?CARD|DM3(AT|BT|CS|D)|SDCARD|TF.?CARD/i, what: 'memory card' },
  { part: /RFM(9[5-8]|69|12)|SX12[67]\d|LLCC68|CC1101/i, what: 'radio' },
];
const SLAVE_IN = /^(SCK|SCLK|CLK|MOSI|SI|SDI|DI|CMD|CS|~CS|NSS|CSN|~\{CS\})$/;
const FIVE_V_MCU = /ATMEGA\d|ATTINY\d|AT90|\bPIC1[68]F|74HC\d+|74HCT\d+|74AHCT\d+/i;
function fiveVoltMaster(b: Board): Finding[] {
  const out: Finding[] = [];
  const masters = b.parts.filter((p) => FIVE_V_MCU.test(ident(p)) && p.pads.length >= 8 && (supplyOf(p, (q) => pinNames(q).some((t) => /^A?V(CC|DD)$/.test(t)))?.v ?? 0) >= 4.5);
  if (!masters.length) return out;
  const nets = (p: Part) => new Set(p.pads.map((q) => q.net));
  for (const s of b.parts) {
    const kind = SLAVES.find((k) => k.part.test(ident(s)));
    if (!kind || /MODULE|BREAKOUT|ADAPTER/i.test(ident(s))) continue;
    const rails = s.pads.filter((q) => live(q.net) && !gnd(q.net)).map((q) => volts(q.net)).filter((v): v is number => v !== null && v > 0);
    if (!rails.length || Math.max(...rails) > 3.7) continue;
    const ins = s.pads.filter((q) => live(q.net) && (pinNames(q).some((t) => SLAVE_IN.test(t)) || /(SCK|SCLK|CLK|MOSI)/i.test(base(q.net))) && volts(q.net) === null);
    for (const m of masters) {
      const bad = ins.filter((q) => nets(m).has(q.net));
      // Another processor on the same line may be the one that drives it.
      if (bad.length < 2 || b.parts.some((p) => p !== m && p !== s && p.pads.length >= 20 && !masters.includes(p) && LOW_VOLT.test(ident(p)) && bad.some((q) => nets(p).has(q.net)))) continue;
      out.push({ rule: 'mcu', severity: 'fail', title: `${who(s)}: driven at 5 V by ${m.ref}`,
        detail: `${who(m)} runs from 5 V and its outputs go straight to ${s.ref}'s inputs (${list([...new Set(bad.map((q) => base(q.net)))])}). ${s.ref} is a 3.3 V ${kind.what}: its inputs take about 3.6 to 4 V at most, so each high level overdrives them and can damage it. Run ${m.ref} from 3.3 V, or put a level shifter (74LVC125 on 3.3 V) or dividers in these lines. Its data output back to ${m.ref} can stay as it is.`, nets: [...new Set(bad.map((q) => q.net))], at: bad[0]!.at });
      break;
    }
  }
  return out;
}

export function levels(b: Board): Finding[] {
  return [...fiveVoltOutputs(b), ...fiveVoltMaster(b)];
}
