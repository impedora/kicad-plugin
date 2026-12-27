// A chip fed more than it can take: a 5.5 V converter straight on a two-cell battery, a 6 V regulator on a 9 V
// input. The part is destroyed at the first power-up, and often passes the input on to everything behind it.
//
// The voltage of a supply comes from its net's name, from the plug or battery that feeds it ("BATTERY 2S"), from a
// two-cell charger on it, or from a step-down regulator beside the chip, which needs more at its input than it
// gives. It is carried through fuses, beads, switches and the P-FETs of a reverse-polarity guard. A supply that none
// of these gives is not checked. The limits are the makers' recommended maximums, read from the datasheets.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { type Finding } from './rules';
import { ohms, pinNames } from './design';
import { gnd } from './pinouts';
import { PD_SINK, railVolts } from './ratings';

/** Families, the highest input the maker recommends (V) and the absolute maximum (V). */
const LIMITS: [RegExp, number, number][] = [
  [/^TLV6256[89]/, 5.5, 6], [/^LM3671/, 5.5, 6], [/^SY808[89]/, 5.5, 6], [/^TPS62A0[12]/, 5.5, 6.5],
  [/^TPS6208[2-8]/, 6, 7], [/^TPS62840/, 6.5, 7],
  [/^TPS630(0[0-2]|2[01]|3[01])/, 5.5, 7], [/^TPS63900/, 5.5, 5.9], [/^TPS61023/, 5.5, 7],
  [/^LP5907/, 5.5, 6], [/^LP5912/, 6.5, 7], [/^TLV70[02]/, 5.5, 6], [/^TLV733/, 5.5, 6], [/^TLV75[57]/, 5.5, 6],
  [/^TPS7A02/, 6, 6.5], [/^TPS7A05/, 5.5, 6], [/^TPS7A20/, 6, 6.5], [/^TPS746/, 6, 6.5], [/^TPS799/, 6.5, 7], [/^TPS7A7001/, 6.5, 7],
  [/^RT9080/, 5.5, 6.5], [/^RT9013/, 5.5, 6], [/^AP2112/, 6, 6.5], [/^AP7361C/, 6, 6.5], [/^ME6211/, 6, 6.5],
  [/^XC6206/, 6, 7], [/^XC6220/, 6, 6.5], [/^MCP1700/, 6, 6.5], [/^MCP182[4-7]/, 6, 6.5],
  [/^LM66100/, 5.5, 6], [/^TPS211[67]/, 5.5, 6], [/^TPS2291[789]/, 5.5, 6],
  [/^DRV8833/, 10.8, 11.8], [/^DRV8837/, 11, 12], [/^AMS1117/, 12, 15], [/^AP6320[0135]/, 32, 35],
  [/^TPS5433[01]/, 28, 30], [/^TPS54302/, 28, 30], [/^TPS62130/, 17, 20],
  [/^MAX31855[KJNSTER]ASA/, 3.6, 4],
];
/** Parts made for 3.3 V alone, and the names of their supply pins: a module with its own regulator calls its input VIN or VCC. */
const LOW: [RegExp, number, number][] = [
  [/^NRF24L01/, 3.6, 3.6], [/^(BME280|BMP280|BMP390|BMP388)/, 3.6, 4.25], [/^SX127[6-9]/, 3.7, 3.9],
  [/^ESP32-?(S[23]|C[356]|H2)?-?(WROOM|WROVER|MINI|PICO)|^ESP-?12|^ESP32-C3[-_ ]?SUPER/, 3.6, 3.6], [/^RP2040|^RP235\d/, 3.6, 3.63], [/^STM32/, 3.6, 4], [/^NRF52/, 3.6, 3.9],
];
const LOW_PIN = /^(VDD|VDDIO|VDD_IO|VDDA|IOVDD|AVDD|DVDD|3V3(_3\.3)?|3\.3V|VLOGIC|VBAT_ANA|VBAT_RF|VBAT_DIG)$/;
/** P-FETs whose gate takes less than the usual 20 V from its source (V). */
const GATE: [RegExp, number][] = [
  [/^(AO|HL|A|CJ)?3401A?(?![0-9])/, 12], [/^IRLML6402/, 12], [/^AO3415/, 8], [/^SI2301/, 8], [/^DMG(2301|2305|3415)/, 8], [/^DMP1045/, 8], [/^IRLML6401/, 8], [/^FDN340P/, 8],
];
/** The input pad of three-legged regulators, for a footprint that carries no pin names. */
const BARE: [RegExp, string][] = [[/^MCP182[4-7]S/, '1'], [/^AMS1117/, '3'], [/^(XC6206|MCP1700)/, '3']];
const INPUT = /^(V?IN\d?|V_IN|VI|VM|PVIN|AVIN|SVIN|VINA|VCC|VDD)$/;
/** Regulators that only step down, whose output their number gives. */
const STEP: [RegExp, (m: RegExpExecArray) => number][] = [
  [/^(?:L|LM|UA|KA|MC|TS|NJM)?78[LM]?(05|06|08|09|10|12|15|18|24)/, (m) => +m[1]!],
  [/^AP63205/, () => 5], [/^(?:LM259[56]|LM257[56]|XL1509)[A-Z]*-(5|12)(?:\.0)?(?![\d.])/, (m) => +m[1]!],
  [/1117[A-Z]*-?(5)[.V]?0/, (m) => +m[1]!],
];
/** Step-down converters set by a divider: their output is the rail behind the inductor. */
const BUCK = /^(LM259[56]|LM257[56]|LMR(14|16|33|36|51)\d+|TPS5[46]\d+|TPS6293\d|MP1584|MP2307|MP2315|AP6[2-4]\d{3}|XL1509|XL4015|MT2492)/;
/** Chargers for two cells in series: their battery pin reaches 8.4 V. */
const TWO_CELLS = /^(BQ2588[367]|MCP73213)/;
/** Chargers for one lithium cell. */
const ONE_CELL = /^(TP405[467]|TC4056|LTC4054|STC4054|MCP7383[12]|BQ2404\d|BQ21040)/;
const live = (n?: string | null): n is string => !!n && !/^unconnected-/i.test(n);
const chip = (p: Part) => /^(U|IC|VR|PS|REG)\d/i.test(p.ref);
const id = (p: Part) => p.value.toUpperCase().replace(/^\s+/, '');
const has = (q: Pad, re: RegExp) => pinNames(q).some((t) => re.test(t));

interface Source { v: number; why: string }

/** Every supply net whose voltage the board gives away, with what gives it. */
export function supplies(b: Board): Map<string, Source> {
  const at = new Map<string, Source>();
  const set = (net: string | undefined | null, v: number, why: string) => {
    if (!live(net) || gnd(net) || v <= 0) return;
    const r = railVolts(net);
    if (r !== null && why !== '') return;
    const o = at.get(net);
    if (!o || o.v < v) at.set(net, { v, why });
  };
  for (const net of b.nets) { const r = live(net) ? railVolts(net) : null; if (r) set(net, r, ''); }
  if (!b.parts.some((p) => PD_SINK.test(`${p.value} ${p.lib}`))) for (const net of b.nets) if (/^(VBUS|VUSB|USB_?VBUS|USB_?VCC)$/i.test(base(net))) set(net, 5, 'USB gives 5 V');
  for (const p of b.parts) {
    if (p.dnp) continue;
    const v = id(p);
    if (/^(J|P|CN|CON|BT|BAT|X)\d/i.test(p.ref)) {
      const cells = /(?:BATT?(?:ERY)?|LIPO|LI-?ION|PACK|AKKU)[\s_-]*([2-6])S(?![A-Z0-9])|(?:^|[\s_])([2-6])S[\s_-]*(?:BATT?(?:ERY)?|LIPO|LI-?ION|PACK|AKKU)/.exec(v);
      const n = cells ? +(cells[1] ?? cells[2])! : 0;
      const two = p.pads.filter((q) => live(q.net)), nets = new Set(two.map((q) => q.net));
      if (n && nets.size === 2 && two.some((q) => gnd(q.net))) for (const q of two) set(q.net, n * 4.2, `${p.ref} (${p.value}) is a ${n}-cell battery, ${+(n * 4.2).toFixed(1)} V when full`);
    }
    if (TWO_CELLS.test(v)) for (const q of p.pads) if (has(q, /^V?BAT$/)) set(q.net, 8.4, `${p.ref} (${p.value}) charges two cells in series, 8.4 V when full`);
    if (ONE_CELL.test(v)) for (const q of p.pads) if (has(q, /^V?BAT$/)) set(q.net, 4.2, `${p.ref} (${p.value}) charges a lithium cell, 4.2 V when full`);
    if (!chip(p)) continue;
    const fixed = STEP.map(([re, out]) => { const m = re.exec(v); return m ? out(m) : 0; }).find((o) => o > 0);
    const sw = BUCK.test(v) ? new Set(p.pads.filter((q) => has(q, /^(SW|PH|LX|OUT|OUTPUT)$/) && live(q.net)).map((q) => q.net)) : new Set<string>();
    const behind = b.parts.filter((l) => /^L\d/i.test(l.ref) && !l.dnp && l.pads.some((q) => sw.has(q.net))).flatMap((l) => l.pads.filter((q) => !sw.has(q.net)).map((q) => railVolts(q.net) ?? 0));
    const o = fixed ?? Math.max(0, ...behind);
    if (o >= 5) {
      for (const q of p.pads) if (has(q, /^(V?IN|VI|INPUT)$/)) { if (!/VBUS|USB/i.test(q.net)) set(q.net, o + 1, `${p.ref} (${p.value}) makes ${o} V from it, so it has to be above ${o} V`); }
    }
  }
  // Through what passes a supply on: a fuse, a bead, a switch, a guard's P-FET.
  for (let i = 0, grew = true; grew && i < 6; i++) {
    grew = false;
    for (const p of b.parts) {
      if (p.dnp) continue;
      let ends: string[] = [];
      if (/^(F|FB|FU|NT)\d/i.test(p.ref)) ends = p.pads.map((q) => q.net);
      else if (/^Q\d/i.test(p.ref) && /AO3401|AO3407|AO4407|SI2301|DMG[23]\d15|DMP\d|IRLML640|FDN34|P-?MOS|PFET/.test(id(p))) ends = p.pads.filter((q) => has(q, /^[DS]$/)).map((q) => q.net);
      ends = [...new Set(ends)].filter((n) => live(n) && !gnd(n));
      if (ends.length !== 2) continue;
      for (const [x, y] of [ends, [...ends].reverse()] as [string, string][]) {
        const s = at.get(x);
        if (!s || !s.why || at.has(y) || railVolts(y) !== null) continue;
        at.set(y, s); grew = true;
      }
    }
  }
  return at;
}

export function overLimit(b: Board): Finding[] {
  const out: Finding[] = [];
  const at = supplies(b);
  for (const u of b.parts) {
    if (!chip(u) || u.dnp || !u.pads.some((q) => gnd(q.net))) continue;
    const wide = LIMITS.find(([re]) => re.test(id(u))), row = wide ?? LOW.find(([re]) => re.test(id(u)));
    if (!row) continue;
    const bare = u.pads.every((q) => !pinNames(q).length) ? BARE.find(([re]) => re.test(id(u)))?.[1] : undefined;
    // io.ts reads a microcontroller on a 5 V rail; what is left for here is one on a lithium cell.
    const mcu = /^(ESP|RP2|STM32|NRF52)/.test(id(u));
    const [, max, abs] = row;
    for (const q of u.pads) {
      if (!live(q.net) || !(q.num === bare || has(q, wide ? INPUT : LOW_PIN))) continue;
      const s = at.get(q.net);
      if (!s || s.v <= max + 0.05 || (mcu && s.v >= 4.5)) continue;
      const v = +s.v.toFixed(1), over = s.v > abs, n = base(q.net), pin = pinNames(q)[0] ?? `pin ${q.num}`;
      const guess = /has to be above/.test(s.why);
      out.push({
        rule: 'power', severity: over || guess ? 'fail' : 'warn',
        title: guess ? `${u.ref} (${u.value}): takes ${max} V at most, on an input that has to be higher` : `${u.ref} (${u.value}): ${v} V on ${pin}, which takes ${max} V`,
        detail: `${u.ref}'s ${pin} is on ${n}. ${s.why ? `${s.why}.` : `The net's name gives ${v} V.`} Its datasheet recommends ${max} V at most, and ${abs} V is the absolute maximum${over || guess ? ': past that the chip is destroyed, and may pass its input on to the parts behind it' : ', which leaves no room for a spike when the supply is plugged in'}. Use a part made for this supply, or feed ${u.ref} from a lower rail.`,
        nets: [q.net], at: q.at,
      });
      break;
    }
  }
  return out;
}

/**
 * A P-FET between a supply and its load whose gate is pulled to ground: the whole supply stands between gate and
 * source. An AO3401A takes 12 V there and many 20 V parts only 8 V, so a 12 V input or a three-cell battery is past it,
 * unless a Zener holds the gate or a second resistor divides the voltage.
 */
export function gateLimit(b: Board): Finding[] {
  const hits: { f: Part; also: Part[]; v: number; max: number; s: string; g: string; src: Source; how: string }[] = [];
  const at = supplies(b);
  const on = (net: string, not: Part) => b.parts.filter((p) => p !== not && !p.dnp && p.pads.some((q) => q.net === net));
  const beyond = (p: Part, net: string) => [...new Set(p.pads.filter((q) => q.net !== net && live(q.net)).map((q) => q.net))];
  for (const f of b.parts) {
    if (!/^Q\d/i.test(f.ref) || f.dnp) continue;
    const max = GATE.find(([re]) => re.test(id(f)))?.[1];
    const net = (re: RegExp) => f.pads.find((q) => has(q, re))?.net;
    const g = net(/^G$/), s = net(/^S$/), d = net(/^D$/);
    if (!max || !live(g) || !live(s) || !live(d) || gnd(s) || g === s) continue;
    const src = at.get(s) ?? at.get(d);
    if (!src || src.v < 0.95 * max) continue;
    // A transistor that pulls a net to ground: its other current pin is there.
    const sinks = (n: string) => on(n, f).some((p) => /^Q\d/i.test(p.ref) && p.pads.some((q) => q.net === n && has(q, /^[DC]$/)) && p.pads.some((q) => gnd(q.net) && has(q, /^[SE]$/)));
    let share = 0, how = '';
    if (gnd(g)) { share = 1; how = 'is on ground'; } else {
      const near = on(g, f);
      if (near.some((p) => !/^(R|C|TP|Q)/i.test(p.ref))) continue; // a Zener, or a chip that drives it
      const rs = near.filter((p) => /^R/i.test(p.ref)).map((p) => ({ r: ohms(p.value), to: beyond(p, g)[0] ?? '' }));
      const down = rs.filter((x) => gnd(x.to) || sinks(x.to)), up = rs.filter((x) => x.to === s);
      if (rs.some((x) => x.r === null || (!down.includes(x) && !up.includes(x)))) continue;
      const par = (l: { r: number | null }[]) => 1 / l.reduce((a, x) => a + 1 / Math.max(x.r!, 0.001), 0);
      if (sinks(g)) { share = 1; how = 'is switched straight to ground'; }
      else if (down.length) { share = up.length ? par(up) / (par(up) + par(down)) : 1; how = 'is pulled to ground'; }
    }
    const v = +(src.v * share).toFixed(1);
    if (v < 0.95 * max) continue;
    const same = hits.find((h) => h.f.value === f.value && h.v === v && h.how === how);
    if (same) same.also.push(f); else hits.push({ f, also: [], v, max, s, g, src, how });
  }
  return hits.map(({ f, also, v, max, s, g, src, how }) => {
    const over = v > max + 0.05, refs = [f, ...also].map((p) => p.ref);
    return {
      rule: 'power', severity: over ? 'fail' : 'warn',
      title: `${refs.slice(0, 4).join(', ')}${refs.length > 4 ? ` and ${refs.length - 4} more` : ''} (${f.value}): ${v} V between gate and source, ${over ? `more than ${max} V` : 'right at the limit'}`,
      detail: `${f.ref}'s source is on ${base(s)}${src.why ? `: ${src.why}` : ` (${src.v} V)`}. Its gate ${how}, so ${v} V stands across the gate oxide, and the datasheet allows ${max} V. ${over ? 'That punctures the gate: the switch then stays on, or shorts.' : 'A supply a little high, or the spike when it is plugged in, punctures the gate.'} Put a Zener of about ${max >= 12 ? 10 : 5.6} V from gate to source with a resistor to ground, or use a P-FET whose gate takes 20 V, such as an AO3407A.`,
      nets: [s, g], at: f.at,
    };
  });
}
