// MOSFET switches that DRC and the pin-by-pin checks pass: a standard-level FET that a logic pin cannot open, a
// P-channel FET used to switch ground, and a USB-or-battery switch the wrong way round.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { ident, logicPin, pinNames, viaSeries } from './design';
import { railVolts } from './ratings';
import { sot23Fet } from './pinouts';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
export const PMOS = /Q_PMOS|PMOS|P-?CH|PMV\d+(XP|UP|EP|XPE|UPE)|AO340[17]|SI230[15]|DMG2305|DMP\d|IRLML6401|IRLML2244|NTR1P|FDN340|BSS84|SI2343|AO4407|WPM\d/i;
// More P-channel parts than the wiring checks list, by number.
const P_MORE = /IRF9\d{3}|IRF4905|IRF5305|IRLML(6402|5203|9301)|SI2333|DMG(2301|3415)|AO3415|NDP6020P|FDN342P/i;

// By its value alone: a footprint library's PMOS folder holds N-channel parts too.
const pChannel = (p: Part) => /^(Q|T|M|VT)\d/i.test(p.ref) && !p.dnp && (PMOS.test(p.value) || P_MORE.test(p.value));

/** A MOSFET's three nets, by its pin names, or by JEDEC's pad numbers for a known SOT-23 part. */
function pins(p: Part): { g: Pad; d: Pad; s: Pad } | null {
  const by = (n: string) => p.pads.find((q) => live(q.net) && pinNames(q)[0] === n);
  const g = by('G'), d = by('D'), s = by('S');
  return g && d && s ? { g, d, s } : sot23Fet(p);
}

// Their datasheets give an on-resistance at a 10 V gate only, and a threshold of 2 to 4 V. The IRL parts are the logic-level ones.
const STANDARD = /(^|[^A-Z0-9])IRF(Z[2-4]\d|[5-8][1-4]0|3205|1404|1405|1010|3710|P\d{3})(?!\d)/i;
const LOGIC_3V3 = /ESP32|ESP8266|ESP-?12|STM32|RP2040|RP2350|PICO|NRF5\d|SAMD|XIAO|TEENSY|GD32|CH32V/i;

function standardLevel(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const q of b.parts.filter((p) => !p.dnp && STANDARD.test(p.value))) {
    const f = pins(q);
    if (!f || !GND.test(base(f.s.net))) continue;
    const named = logicPin(b, f.g.net);
    // Or a 3.3 V board whose symbol does not name its pins (an ESP32 DevKitC).
    const nets = viaSeries(b, f.g.net, 1000);
    const u = b.parts.find((p) => (named ? p.ref === named.split("'")[0] : /^(U|IC|M|MOD|A)\d/i.test(p.ref) && LOGIC_3V3.test(ident(p)) && p.pads.some((x) => !x.fn && nets.has(x.net))));
    if (!u) continue;
    const who = named ?? `${u.ref}'s pin ${u.pads.find((x) => nets.has(x.net))!.num}`;
    const low = LOGIC_3V3.test(ident(u));
    out.push({
      rule: 'wiring', severity: low ? 'fail' : 'warn', title: `${q.ref} (${q.value}): ${low ? "3.3 V on its gate does not turn it on" : 'a logic pin barely turns it on'}`,
      detail: `${who} drives ${q.ref}'s gate directly, with ${low ? '3.3 V' : '5 V at most'}. The ${q.value} is a standard-level MOSFET: it starts to conduct somewhere between 2 and 4 V on its gate, and its on-resistance is only promised at 10 V. ${low ? 'At 3.3 V one part passes a little current and the next one none.' : 'At 5 V it passes a few amps at best and runs hot.'} Use a logic-level part in the same package (IRLZ44N, IRLB8721), or drive the gate from a higher supply through a transistor or a gate driver.`,
      nets: [f.g.net], at: f.g.at,
    });
  }
  return out;
}

/** A P-channel FET between a load and ground: its body diode points from drain to source, so the load is always on. */
function pChannelLow(b: Board): Finding[] {
  const bad = b.parts.flatMap((q) => {
    const f = pChannel(q) ? pins(q) : null;
    // A switch in a negative supply has its source on ground, and is right.
    return f && GND.test(base(f.s.net)) && !GND.test(base(f.d.net)) && !/NEG|VEE|VSS|MINUS|-/i.test(base(f.d.net).replace(/^NET-\(.*\)$/i, '')) && (railVolts(f.d.net) ?? 0) >= 0 ? [{ q, f }] : [];
  });
  if (!bad.length) return [];
  bad.sort((x, y) => x.q.ref.localeCompare(y.q.ref, 'en', { numeric: true }));
  const { q, f } = bad[0], refs = bad.map((x) => x.q.ref), many = refs.length > 1;
  return [{
    rule: 'wiring', severity: 'fail', title: `${refs.length > 3 ? `${refs[0]} to ${refs[refs.length - 1]}` : refs.join(', ')} (${q.value}): P-channel MOSFET${many ? 's' : ''} switching ground`,
    detail: `${refs.join(', ')} ${many ? 'are P-channel MOSFETs with their sources' : 'is a P-channel MOSFET with its source'} on ${base(f.s.net)} and ${many ? 'their drains on the loads' : `its drain on ${base(f.d.net)}`}. The diode inside a P-channel MOSFET points from drain to source, so the load's current runs through it to ground whatever the gate does: the load is always on. It also needs a gate below ground to turn on. For a switch between a load and ground use an N-channel MOSFET (source on ground), or move the P-channel one to the supply side.`,
    nets: bad.map((x) => x.f.d.net), at: f.d.at,
  }];
}

const CHARGER = /TP40(54|56|57)|TC4056|MCP7383\d|MCP73\d{3}|LTC4054|BQ2409\d|CN3791/i;

/**
 * The usual way to run from USB when it is there and from the battery when it is not: a diode from USB to the load,
 * and a P-FET from the battery to the load with USB on its gate. Its drain goes to the battery. Turned round, its
 * body diode passes USB's voltage into the battery, past the charger.
 */
function loadShare(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const q of b.parts.filter(pChannel)) {
    const f = pins(q);
    if (!f || !b.parts.some((p) => CHARGER.test(p.value) && p.pads.some((x) => x.net === f.s.net && pinNames(x).some((t) => /^V?_?BAT\d?$/i.test(t))))) continue;
    const d = b.parts.find((p) => /^D\d/i.test(p.ref) && p.pads.some((x) => x.net === f.g.net && /^A/.test(pinNames(x)[0] ?? '')) && p.pads.some((x) => x.net === f.d.net && /^[KC]/.test(pinNames(x)[0] ?? '')));
    if (!d) continue;
    out.push({
      rule: 'power', severity: 'fail', title: `${q.ref} (${q.value}): source and drain swapped between the battery and the load`,
      detail: `${d.ref} feeds ${base(f.d.net)} from ${base(f.g.net)}, and ${q.ref} takes over from the battery when ${base(f.g.net)} is gone. ${q.ref} has its source on the battery (${base(f.s.net)}) and its drain on the load. The diode inside a P-channel MOSFET points from drain to source, so with USB plugged in the load's voltage charges the battery through ${q.ref}, past the charger and its 4.2 V limit. Swap the two: drain to the battery, source to the load.`,
      nets: [f.s.net, f.d.net], at: f.s.at,
    });
  }
  return out;
}

export const switches = (b: Board): Finding[] => [...standardLevel(b), ...pChannelLow(b), ...loadShare(b)];
