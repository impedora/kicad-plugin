// Mistakes that kill parts at power-up or the first time a load switches: a relay coil with no flyback
// diode (the transistor driving it dies at turn-off), a buck converter's bootstrap capacitor missing or
// going to ground instead of the switch node, an ESP32 module's flash pins wired to something else, an
// ESP32-S3 module's octal-PSRAM pins used as GPIO, an input-only ESP32 pin driving a load, and an LDO
// dropping so many volts it can only pass a trickle before it overheats.
import type { Board, Part, Pad } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { pinNames, ident, ohms } from './design';
import { railVolts } from './ratings';

const live = (n: string) => !!n && !/^unconnected-/i.test(n);
const nets = (p: Part) => [...new Set(p.pads.map((q) => q.net).filter(live))];
const on = (p: Part, n: string) => p.pads.some((q) => q.net === n);
const rail = (n: string) => (railVolts(n) ?? 0) > 0 || /^\+?(VCC|VDD|VBUS|VIN|VBAT|VSYS|PWR|V\+|VS)\d*(_|$)/i.test(base(n));

/** A transistor's drain or collector, by its pin name. */
const drainOf = (q: Part): Pad | undefined => q.pads.find((p) => live(p.net) && pinNames(p).some((t) => /^(D|C|DRAIN|COLLECTOR|DRAIN\d|C\d)$/.test(t)))
  // No pin names (KiCad 5, or a symbol without them): a SOT-23 or TO-92 small transistor's pin 3 is its drain or collector.
  ?? (q.pads.some((p) => p.fn) || q.pads.length !== 3 || !/SOT-?23|TO-?92|SOT-?323|SC-?70/i.test(q.lib) ? undefined : q.pads.find((p) => p.num === '3' && live(p.net)));

/**
 * An inductive load (relay coil, solenoid, motor, valve) between a rail and a transistor: switched off,
 * its current has nowhere to go but through the transistor, as a spike of tens to hundreds of volts.
 * A diode (or a TVS) across the coil takes it. Relay driver arrays (ULN2003) carry their own.
 */
function flyback(b: Board): Finding[] {
  const out: Finding[] = [];
  const LOAD = /RELAY|SRD-|G5LE|JQC|HF3FF|HK4100|G6K|G5V|G2R|TQ2|SOLENOID|VALVE|MOTOR|\bFAN\b/i;
  const seen = new Set<string>();
  for (const q of b.parts.filter((p) => /^Q\d/.test(p.ref))) {
    const d = drainOf(q);
    if (!d) continue;
    // Solid-state relays (an LED inside, not a coil) need no diode.
    const SSR = /G3MB|G3NA|AQ[HGWYZ]\d|SSR|CPC1\d|ASSR|TLP\d|PVT\d|PVG\d|LH1\d|MOC|OMRON_G3/i;
    for (const k of b.parts.filter((p) => p !== q && (/^(K|M|SOL)\d/.test(p.ref) || LOAD.test(ident(p))) && !SSR.test(ident(p)) && on(p, d.net) && !/^J\d/.test(p.ref))) {
      // The coil: this part's pad on the drain, and its pad on a rail.
      // The coil's other end: a pin named for the coil (A1, A2, COIL, +), else the lowest rail on the part
      // (the contacts may switch mains or another rail).
      const coil = k.pads.find((x) => live(x.net) && x.net !== d.net && rail(x.net) && pinNames(x).some((t) => /^(A[12]|COIL\d?|\+|IN\+|1|2)$/.test(t)) && (railVolts(x.net) ?? 0) <= 48);
      const supply = coil?.net ?? nets(k).filter((n) => n !== d.net && rail(n) && (railVolts(n) ?? 0) <= 48).sort((x, y) => (railVolts(x) ?? 0) - (railVolts(y) ?? 0))[0];
      if (!supply || seen.has(k.ref)) continue;
      seen.add(k.ref);
      const diode = (p: Part) => /^(D|TVS|Z|CR)\d/.test(p.ref) || /DIODE|SCHOTTKY|TVS|^1N4\d|^1N5\d|BAT\d|BAV\d|BAS\d|MBR|SS\d{2}|SMAJ|SMBJ|US1|ES1|RS1|M7\b|S1M/i.test(ident(p));
      // A diode from the drain to a rail or ground, directly or through a second one (a zener and a diode in series, for faster release).
      const ends = (n: string) => rail(n) || GND.test(base(n));
      const ds = b.parts.filter((p) => p !== k && p !== q && diode(p) && nets(p).length === 2);
      const clamp = ds.some((p) => on(p, d.net) && nets(p).some((x) => x !== d.net && (ends(x) || ds.some((r) => r !== p && on(r, x) && nets(r).some((y) => y !== x && ends(y))))));
      if (clamp) continue;
      out.push({ rule: 'power', severity: 'fail', title: `${k.ref}: no flyback diode across it`, detail: `${k.ref} (${k.value}) is switched by ${q.ref} (${q.value}) between ${base(supply)} and ${q.ref}'s ${pinNames(d)[0] ?? 'drain'}, with no diode across it. A coil keeps its current flowing when the transistor turns off: with nowhere to go, it drives ${base(d.net)} tens to hundreds of volts above the rail, and ${q.ref} breaks down, often on the first switch. Put a diode (1N4148 for a small relay, 1N400x or a Schottky for bigger loads) across ${k.ref}, cathode to ${base(supply)}.`, nets: [d.net, supply], at: d.at });
    }
  }
  return out;
}

/**
 * A buck converter's bootstrap pin (BST, BOOT, BS, CB) needs its capacitor to the switch node, the pin it
 * rides on to drive the high-side switch. Missing, or to ground instead, the high side never turns on.
 */
function bootstrap(b: Board): Finding[] {
  const out: Finding[] = [];
  // Half-bridge gate drivers, one channel at a time (VB1/HO1/VS1, BST_A/GH_A/SH_A): the bootstrap capacitor goes
  // from VB to VS, the phase node. Drawn to the HO gate output instead, it charges nothing and the high-side
  // MOSFET never turns on.
  for (const u of b.parts.filter((p) => /^(U|IC)\d/i.test(p.ref))) {
    const ch = (re: RegExp) => new Map(u.pads.filter((q) => live(q.net)).flatMap((q) => pinNames(q).map((t) => re.exec(t)).filter(Boolean).map((m) => [m![2] ?? '', q] as const)));
    const vb = ch(/^(VB|VBS|BST|BOOT|CB)_?([A-C1-3])$/), vs = ch(/^(VS|HS|SH|PH|SW)_?([A-C1-3])$/), ho = ch(/^(HO|HG|GH|GHS|DH)_?([A-C1-3])$/);
    for (const [k, qb] of vb) {
      const qs = vs.get(k), qh = ho.get(k);
      if (!qs || !qh || qs.net === qh.net) continue;
      const caps = b.parts.filter((c) => /^C\d/.test(c.ref) && nets(c).length === 2 && nets(c).includes(qb.net));
      if (!caps.length || caps.some((c) => nets(c).includes(qs.net))) continue;
      const wrong = caps.find((c) => nets(c).includes(qh.net));
      if (!wrong) continue;
      out.push({ rule: 'power', severity: 'fail', title: `${u.ref} (${u.value}): bootstrap capacitor ${wrong.ref} goes to the gate output ${pinNames(qh)[0]}`, detail: `${wrong.ref} (${wrong.value}) on ${u.ref}'s ${pinNames(qb)[0]} pin goes to ${base(qh.net)}, the ${pinNames(qh)[0]} gate output. A bootstrap capacitor goes from ${pinNames(qb)[0]} to ${pinNames(qs)[0]} (${base(qs.net)}), the phase node it rides on: only then does it charge while the low side conducts and lift the high-side gate above the supply. As drawn the high-side MOSFET never turns on. Move its other end to ${base(qs.net)}.`, nets: [qb.net, qh.net], at: wrong.at });
    }
  }
  for (const u of b.parts.filter((p) => /^(U|IC|PS|VR)\d/i.test(p.ref))) {
    const bst = u.pads.find((q) => live(q.net) && pinNames(q).some((t) => /^(BST|BOOT|BS|CB|BTST|CBOOT|BOOT\d)$/.test(t)));
    // Every switch-node pin (SW and a separate PHASE sense pin, on some): the capacitor may go to either.
    const sws = u.pads.filter((q) => live(q.net) && pinNames(q).some((t) => /^(SW|LX|PH|PHASE|SW\d|LX\d)$/.test(t)));
    const sw = sws[0];
    if (!bst || !sw || sws.some((q) => q.net === bst.net)) continue;
    const swNets = new Set(sws.map((q) => q.net));
    // A small series resistor on either side of the capacitor (it slows the high-side edge) still counts.
    const small = (r: Part) => /^R\d/.test(r.ref) && nets(r).length === 2 && (ohms(r.value) ?? 1e9) <= 100;
    const grow = (start: Set<string>) => { const s2 = new Set(start); for (const r of b.parts.filter(small)) if (nets(r).some((n) => s2.has(n))) nets(r).forEach((n) => s2.add(n)); return s2; };
    const bSide = grow(new Set([bst.net])), sSide = grow(swNets);
    const caps = b.parts.filter((c) => /^C\d/.test(c.ref) && nets(c).length === 2 && nets(c).some((n) => bSide.has(n)));
    if (caps.some((c) => nets(c).some((n) => sSide.has(n)))) continue;
    const name = `${u.ref} (${u.value})`;
    const wrong = caps.find((c) => nets(c).some((n) => GND.test(base(n))));
    out.push({ rule: 'power', severity: 'fail', title: wrong ? `${name}: bootstrap capacitor ${wrong.ref} goes to ground` : `${name}: no bootstrap capacitor`, detail: wrong ? `${wrong.ref} (${wrong.value}) on ${u.ref}'s ${pinNames(bst)[0]} pin goes to ${base(nets(wrong).find((n) => n !== bst.net)!)}, but a bootstrap capacitor goes to the switch node (${base(sw.net)}, the ${pinNames(sw)[0]} pin): it rides on the switch node to lift the high-side gate above the input. To ground, the converter cannot turn its high side on and puts out nothing. Move ${wrong.ref}'s other end to ${base(sw.net)}.` : `${u.ref}'s ${pinNames(bst)[0]} pin has no capacitor to its switch node (${base(sw.net)}). The high-side switch is driven from that capacitor: without it, the converter puts out nothing. The datasheet gives the value, typically 100 nF, from ${pinNames(bst)[0]} to ${pinNames(sw)[0]}.`, nets: [bst.net, sw.net], at: bst.at });
  }
  return out;
}

/**
 * ESP32 (the original) modules wire GPIO6 to 11 (SD0–SD3, CMD, CLK) to their own flash: anything else on
 * them stops it booting. An ESP32-S3 module with octal PSRAM (N8R8, N16R8) uses IO35 to IO37 for it. And
 * GPIO34 to 39 of the original ESP32 are inputs only: they cannot light an LED or drive a transistor.
 */
function esp32Pins(b: Board): Finding[] {
  const out: Finding[] = [];
  const others = (n: string, me: Part) => b.parts.filter((p) => p !== me && on(p, n));
  for (const m of b.parts.filter((p) => /ESP32/i.test(p.value))) {
    const classic = /ESP32-(WROOM-3[2]|WROOM-32\w*|WROVER\w*|SOLO\w*|MINI-1\b|PICO)|ESP32-WROOM-32|ESP-?WROOM-?32|^ESP32$|ESP32-D0WD/i.test(m.value) && !/-S2|-S3|-C\d|-H\d|-P4/i.test(m.value);
    const module = /WROOM|WROVER|SOLO|MINI|PICO/i.test(m.value);
    const flashPins = m.pads.filter((x) => live(x.net) && pinNames(x).some((t) => /^(SD[0-3]|SDO|SDI|CMD|CLK|SHD\/SD2|SWP\/SD3|SCK\/CLK|SCS\/CMD|IO(6|7|8|9|10|11)|GPIO(6|7|8|9|10|11))$/.test(t)));
    // A PSRAM or a second flash on the bus is how Espressif adds memory to a module: shared on purpose.
    const memory = flashPins.some((q) => others(q.net, m).some((p) => /PSRAM|APS\d{4}|LY68|IPS\d{4}|ESP-?PSRAM|W25Q|GD25|IS25|MX25|PY25|ZB25|XM25|FLASH/i.test(p.value)));
    if (classic && module && !memory) {
      for (const q of flashPins) {
        const o = others(q.net, m).filter((p) => !/^TP\d/.test(p.ref));
        if (!o.length) continue;
        out.push({ rule: 'mcu', severity: 'fail', title: `${m.ref} (${m.value}): flash pin ${pinNames(q)[0]} wired to ${o.map((p) => p.ref).slice(0, 3).join(', ')}`, detail: `On ${m.value} modules GPIO6 to GPIO11 (SD0 to SD3, CMD, CLK) run to the module's own SPI flash. ${pinNames(q)[0]} is wired to ${o.map((p) => `${p.ref} (${p.value})`).slice(0, 3).join(', ')} on ${base(q.net)}: anything that loads or drives it corrupts the flash bus, and the module does not boot. Leave these pins unconnected and move the signal to a free GPIO.`, nets: [q.net], at: q.at });
      }
    }
    if (/-S3/i.test(m.value) && module && /N\d+R(8|16)|R8V?\b/i.test(m.value)) {
      for (const q of m.pads.filter((x) => live(x.net) && pinNames(x).some((t) => /^(IO|GPIO)3[5-7]$/.test(t)))) {
        if (!others(q.net, m).filter((p) => !/^TP\d/.test(p.ref)).length) continue;
        out.push({ rule: 'mcu', severity: 'fail', title: `${m.ref} (${m.value}): ${pinNames(q)[0]} is the octal PSRAM's`, detail: `${m.value} has octal PSRAM, which takes IO35, IO36 and IO37 inside the module: they are not free GPIO. ${pinNames(q)[0]} is wired out on ${base(q.net)}; use another pin.`, nets: [q.net], at: q.at });
      }
    }
    if (classic) {
      for (const q of m.pads.filter((x) => live(x.net) && pinNames(x).some((t) => /^(IO|GPIO)3[4-9]$|^SENSOR_V[PN]$/.test(t)))) {
        // Driving a load: an LED, or a transistor's gate or base, straight or through one resistor.
        const reach = new Set([q.net, ...b.parts.filter((r) => /^R\d/.test(r.ref) && on(r, q.net) && nets(r).length === 2).flatMap((r) => nets(r))]);
        const load = b.parts.find((p) => p !== m && ((/^(D|LED)\d/.test(p.ref) && /LED/i.test(ident(p))) || (/^Q\d/.test(p.ref) && p.pads.some((x) => reach.has(x.net) && pinNames(x).some((t) => /^(G|B|GATE|BASE)$/.test(t))))) && p.pads.some((x) => reach.has(x.net) && !GND.test(base(x.net)) && !rail(x.net)));
        if (!load) continue;
        out.push({ rule: 'mcu', severity: 'warn', title: `${m.ref} (${m.value}): input-only ${pinNames(q)[0]} drives ${load.ref}`, detail: `GPIO34 to GPIO39 of the ESP32 are inputs only: no output driver, no pull-up or pull-down. ${pinNames(q)[0]} is wired to ${load.ref} (${load.value}), which it cannot ${/^Q/.test(load.ref) ? 'switch' : 'light'}. Move it to an output-capable GPIO.`, nets: [q.net], at: q.at });
      }
    }
  }
  return out;
}

/**
 * A linear regulator burns (Vin − Vout) × I. From the rails its pins are on, the current it can pass before
 * its junction reaches 125 °C in a 40 °C box, for its package's usual θJA on a small board.
 */
function ldoHeat(b: Board): Finding[] {
  const out: Finding[] = [];
  const LDO = /AMS1117|LM1117|LD1117|NCP1117|AZ1117|SPX1117|TLV1117|AP2112|AP2125|AP7361|AP7365|AP7333|XC6206|XC6220|XC6210|MCP1700|MCP1702|MCP1703|MCP1711|MCP1725|MCP1825|MCP1826|MIC5219|MIC5504|MIC5205|TLV7\d{3}|TLV7\d\d|TPS7A\d|TPS73\d|TPS79\d|LP2985|LP5907|LP38\d\d|RT9013|RT9080|RT9193|HT73\d\d|HT75\d\d|ME6211|ME6206|SPX3819|LM1086|LDL1\d\d|LD39\d\d|BL8555|LM78\d\d|L78\d\d|LM317/i;
  const thetaJA = (p: Part): [number, string] | null => {
    const s = ident(p);
    if (/SOT-?23|SOT-?353|SC-?70|SOT-?553|SOT-?563/i.test(s)) return [220, 'SOT-23'];
    if (/SOT-?89/i.test(s)) return [130, 'SOT-89'];
    if (/SOT-?223/i.test(s)) return [90, 'SOT-223'];
    if (/TO-?252|DPAK/i.test(s)) return [55, 'TO-252'];
    if (/TO-?263|D2PAK/i.test(s)) return [40, 'TO-263'];
    if (/TO-?220/i.test(s)) return [50, 'TO-220 without a heatsink'];
    if (/DFN|SON|WSON|X2SON|USON/i.test(s)) return [70, 'DFN'];
    return null;
  };
  for (const u of b.parts.filter((p) => /^(U|IC|VR)\d/i.test(p.ref) && LDO.test(p.value))) {
    const pin = (re: RegExp) => u.pads.find((q) => live(q.net) && pinNames(q).some((t) => re.test(t)));
    const vin = pin(/^V?IN\d*$|^VI$/), vout = pin(/^V?OUT\d*$|^VO$/);
    if (!vin || !vout) continue;
    const vi = railVolts(vin.net), vo = railVolts(vout.net), th = thetaJA(u);
    if (!vi || !vo || !th || vi <= vo) continue;
    const drop = vi - vo, imax = (125 - 40) / (th[0] * drop);
    if (imax >= 0.4) continue;
    const ma = Math.round(imax * 1000 / 10) * 10;
    // What it feeds: a radio or a microcontroller draws bursts of hundreds of mA.
    const hungry = b.parts.find((p) => p !== u && on(p, vout.net) && /ESP32|ESP8266|WROOM|WROVER|NRF5\d|NRF91|SIM\d{3}|QUECTEL|EC2\d|BG9\d|NINA|SARA|RP2040|RP235|STM32[FHL][47]|CC13|CC26|RAK|LORA|SX12|RFM9|WIZ|W5500|LAN8|ENC28|RTL8|PI ?ZERO|COMPUTE|CM[345]/i.test(ident(p)));
    out.push({ rule: 'power', severity: hungry && imax < 0.3 ? 'warn' : 'info', title: `${u.ref} (${u.value}): ${vi} V to ${vo} V, about ${ma} mA before it overheats`, detail: `${u.ref} drops ${+drop.toFixed(2)} V from ${base(vin.net)} to ${base(vout.net)} and burns that times its current: at 100 mA, ${(drop * 0.1).toFixed(2)} W. In a ${th[1]} (about ${th[0]} °C/W on a small board) it reaches 125 °C inside at about ${ma} mA in a 40 °C box, then shuts down or fails. ${hungry ? `It feeds ${hungry.ref} (${hungry.value}), which draws more than that in bursts. ` : ''}Feed it from a lower rail, use a buck converter, or a package with a thermal pad and copper under it.`, nets: [vin.net, vout.net], at: u.at });
  }
  return out;
}

/**
 * Two regulators' outputs on one rail: each tries to set the voltage, the higher one feeds current back
 * into the other, and an LDO or buck fed backwards can latch up or fail. Load switches, ideal diodes and
 * power muxes that are meant to share an output are left out.
 */
function sharedOutputs(b: Board): Finding[] {
  const out: Finding[] = [];
  const REG = /AMS1117|LM1117|LD1117|NCP1117|AZ1117|AP2112|AP7361|XC6206|XC6220|MCP1700|MCP1825|MIC5219|MIC5504|TLV7\d{2,3}|TPS7A\d|TPS73\d|LP5907|RT9013|RT9080|HT73\d\d|ME6211|SPX3819|LM1086|LM78\d\d|L78\d\d|LM317|LM2596|MP1584|MP2307|TPS54\d|TPS56\d|TPS62\d|TPS63\d|TLV625\d\d|AP63\d\d|AP62\d\d|MT2492|MT3608|SY80\d\d|RT8059|XL40\d\d|LMR\d{5}|AOZ\d{4}|SIC4\d\d|TPSM\d|R-78|HLK-|IRM-/i;
  const NOT = /TPS2\d{3}|LTC4\d{3}|LM66\d|MAX40200|ideal|ORING|TPS22|SLG59|AP22|SY628|MIC20\d\d/i;
  const by = new Map<string, Part[]>();
  for (const u of b.parts.filter((p) => REG.test(p.value) && !NOT.test(ident(p)))) {
    const o = u.pads.find((q) => live(q.net) && pinNames(q).some((t) => /^V?OUT\d*$|^VO$|^\+?VO$/.test(t)));
    if (!o || GND.test(base(o.net))) continue;
    by.set(o.net, [...(by.get(o.net) ?? []), u]);
  }
  for (const [net, us] of by) {
    if (us.length < 2) continue;
    out.push({ rule: 'power', severity: 'warn', title: `${us.map((u) => u.ref).join(' and ')}: two regulators drive ${base(net)}`, detail: `${us.map((u) => `${u.ref} (${u.value})`).join(' and ')} both have their output on ${base(net)}. Regulators do not share: the one set a little higher supplies everything and pushes current back into the other's output, which an LDO or a synchronous buck does not tolerate (it can latch up or fail). Unless they are meant to be fitted one at a time, separate the rails or join them through ORing diodes or an ideal-diode controller.`, nets: [net], at: us[0].at });
  }
  return out;
}

export function protection(b: Board): Finding[] {
  return [...flyback(b), ...bootstrap(b), ...esp32Pins(b), ...ldoHeat(b), ...sharedOutputs(b)];
}
