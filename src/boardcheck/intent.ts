/**
 * What each net is for, guessed from KiCad's names, so the rules know which nets are fast and what
 * impedance they need. The user confirms or changes every guess on the Board check page; nothing here
 * is final.
 */
import type { Board, Part } from './board';
import { farads, pinNames } from './design';

export type Kind = 'usb2' | 'usb3' | 'ethernet' | 'pcie' | 'sata' | 'hdmi' | 'dp' | 'lvds' | 'mipi' | 'pair' | 'rf' | 'ddr' | 'se';
export interface Role {
  kind: Kind;
  label: string;
  /** Target impedance: differential for a pair, single-ended for RF (Ω). */
  z: number;
  /** Bit rate (b/s) or carrier (Hz for RF): the frequency the via rules check against. */
  rate: number;
  /** The KiCad netclass the target came from, when the project file names one. */
  netclass?: string;
}
export interface DiffPair { name: string; p: string; n: string; role: Role }
export interface Intent { pairs: DiffPair[]; singles: { net: string; role: Role }[] }

const ROLES: Record<Kind, Omit<Role, 'kind'>> = {
  usb2: { label: 'USB 2.0', z: 90, rate: 480e6 },
  usb3: { label: 'USB 3', z: 90, rate: 5e9 },
  ethernet: { label: 'Ethernet', z: 100, rate: 125e6 },
  pcie: { label: 'PCIe', z: 85, rate: 8e9 },
  sata: { label: 'SATA', z: 100, rate: 6e9 },
  hdmi: { label: 'HDMI', z: 100, rate: 3.4e9 },
  dp: { label: 'DisplayPort', z: 100, rate: 5.4e9 },
  lvds: { label: 'LVDS', z: 100, rate: 1e9 },
  mipi: { label: 'MIPI', z: 100, rate: 1.5e9 },
  pair: { label: 'Differential pair', z: 100, rate: 1e9 },
  rf: { label: 'RF', z: 50, rate: 2.4e9 },
  // Single-ended: DQ, address, command and control of a DDR3/DDR4 chip; any net in a single-ended netclass.
  ddr: { label: 'DDR', z: 50, rate: 1.6e9 },
  se: { label: 'Single-ended', z: 50, rate: 1e9 },
};
export const role = (kind: Kind): Role => ({ kind, ...ROLES[kind] });

/**
 * PCIe's generation from the net name (PCIE_GEN4_…, /Gen5/…): Gen 3 is assumed without one.
 * The rate is the symbol rate, so Gen 6 (64 GT/s PAM4) counts as 32 GBd, the same Nyquist as Gen 5.
 */
export function withGeneration(r: Role, name: string): Role {
  // A SerDes link's reference clock (PCIE_REFCLK, CLK100M, SATA_CLK) is a 100 MHz HCSL clock whose edges
  // take a few hundred picoseconds: judged at 1.5 Gb/s (a 200 ps edge), not at the link's bit rate.
  if ((r.kind === 'pcie' || r.kind === 'sata' || r.kind === 'usb3') && /(REF_?)?CLK|CLOCK/i.test(name.slice(name.lastIndexOf('/') + 1))) return { ...r, label: `${r.label} reference clock`, rate: 1.5e9 };
  if (r.kind !== 'pcie') return r;
  // Only an explicit GEN: in PCIE0, PCIE1… the digit is usually the controller, not the generation.
  const m = name.toUpperCase().match(/GEN_?([1-6])(?![0-9])/);
  const gen = m ? +m[1] : 3;
  const rate = [2.5e9, 5e9, 8e9, 16e9, 32e9, 32e9][gen - 1];
  return gen === 3 ? r : { ...r, label: `PCIe Gen ${gen}`, rate };
}

/** KiCad's subscript and superscript markup, read as plain text: "3.3V_{QWIIC}" → "3.3V_QWIIC", "V_{DD}" → "VDD". */
const plainText = (n: string) => (n.includes('{') ? n.replace(/(^|[^A-Za-z0-9])V_\{((?:DD|CC|SS|EE|BUS|BATT?|IN|OUT|SYS|REF)[^{}]*)\}/gi, (m, a: string, x: string) => (/^SSD/i.test(x) ? m : `${a}V${x}`)).replace(/[_^]\{([^{}]*)\}/g, '_$1') : n);
/** The last part of a hierarchical KiCad net name, upper case: "/USB/USB_D+" → "USB_D+". */
export const base = (net: string) => plainText(net.slice(net.lastIndexOf('/') + 1)).toUpperCase();

// Suffix pairs, longest first: D+/D-, DP/DM, _P/_N, +/-, P/N after a digit or underscore.
const SUFFIX: [RegExp, string, string][] = [
  [/^(.*(?:TD|RD|TX|RX))\+$/, '+', '-'], [/^(.*(?:TD|RD|TX|RX))-$/, '+', '-'], // Ethernet TD+/RD+, before "D+"
  [/^(.*)D\+$/, 'D+', 'D-'], [/^(.*)D-$/, 'D+', 'D-'],
  [/^(.*)DP$/, 'DP', 'DM'], [/^(.*)DM$/, 'DP', 'DM'], [/^(.*)DP$/, 'DP', 'DN'], [/^(.*)DN$/, 'DP', 'DN'], // USB_DP/DM, UP_DP/DN
  [/^(.*)_P$/, '_P', '_N'], [/^(.*)_N$/, '_P', '_N'],
  [/^(.*)\+$/, '+', '-'], [/^(.*)-$/, '+', '-'],
  [/^(.*[0-9_])P$/, 'P', 'N'], [/^(.*[0-9_])N$/, 'P', 'N'],
  // P or N glued to a lane name: USB_SSRXP, FT_TXN, REFCLKP, HDMI_TXCP.
  [/^(.*(?:TX|RX|CLK|CK|TXC|RXC))P$/, 'P', 'N'], [/^(.*(?:TX|RX|CLK|CK|TXC|RXC))N$/, 'P', 'N'],
];

// The pair's own name decides first; the sheet path ("/USB/…") only when the name says nothing.
function kindOf(stem: string, path: string, plusMinus: string): Kind {
  const st = stem.toUpperCase(), pa = path.toUpperCase();
  const own = kindIn(st, plusMinus), sheet = kindIn(pa, plusMinus);
  // TX and RX lanes on a USB sheet or connector are SuperSpeed (USB-C names them TX1, RX2…), not Ethernet or USB 2.0.
  const lane = /(^|[^A-Z])(SS)?(TX|RX)\d?([^A-Z]|$)/.test(st) && !/ETH|MDI|RJ45|TRD/.test(st);
  if (lane && /USB/.test(pa) && (own === 'ethernet' || own === null)) return 'usb3';
  // A USB 3 port's D+ and D− (USB3A_DP, USB3_2_D_P) are its USB 2.0 pair; the 5 Gb/s lanes are named SS, TX or RX.
  if (own === 'usb3' && !/SS|TX|RX/.test(st) && (/^D[+P]$/.test(plusMinus) || /(^|[^A-Z])D$/.test(st))) return 'usb2';
  return own ?? sheet ?? (plusMinus === 'D+' || plusMinus === 'DP' ? 'usb2' : 'pair');
}
function kindIn(s: string, plusMinus: string): Kind | null {
  // Sideband pairs (DisplayPort AUX, USB-C SBU) run at about 1 Mb/s: a pair, not the fast lanes beside them.
  if (/(^|[^A-Z])(AUX|SBU)/.test(s)) return 'pair';
  if (/SSTX|SSRX|USB3|SS_?TX|SS_?RX/.test(s)) return 'usb3';
  if (/PCIE|PET[0-9]|PER[0-9]|REFCLK/.test(s)) return 'pcie';
  if (/SATA|(^|[^A-Z])S_(TX|RX)/.test(s)) return 'sata';
  if (/HDMI|TMDS/.test(s)) return 'hdmi';
  if (/DISPLAYPORT|EDP|(^|[^A-Z])DP\d|_DP_?\d|ML_|LANE\d/.test(s) && !/USB/.test(s.replace(/DP\d.*/, ''))) return 'dp';
  if (/MIPI|CSI|DSI|D_?PHY/.test(s)) return 'mipi';
  if (/LVDS/.test(s)) return 'lvds';
  if ((/ETH|MDI|RJ45|TRD|TXP|RXP|TD_|RD_|\bTX[0-9]?_?\b|\bRX[0-9]?_?\b/.test(s) || /^(TD|RD|TX|RX)$/.test(s)) && !/USB/.test(s)) return 'ethernet';
  // USB 2.0 has only D+ and D−: a USB pair named TX or RX (USB1_TXP, USB2_RXN) is a SuperSpeed lane.
  if (/USB/.test(s) && /(^|[^A-Z])(TX|RX)/.test(s)) return 'usb3';
  if (/USB/.test(s)) return 'usb2';
  return null;
}

export function guessIntent(b: Board): Intent {
  const nets = new Set(b.nets);
  const byUpper = new Map(b.nets.map((n) => [n.toUpperCase(), n]));
  const pairs: DiffPair[] = [];
  const used = new Set<string>();
  for (const net of b.nets) {
    if (used.has(net)) continue;
    const up = net.toUpperCase();
    const cut = up.lastIndexOf('/') + 1;
    const path = up.slice(0, cut), name = up.slice(cut);
    // A lane number after P or N: S_RXP0 / S_RXN0, PCIE_TXP3 / PCIE_TXN3.
    const lane = name.match(/^(.*(?:TX|RX|CLK|CK))([PN])(\d{1,2})$/);
    if (lane) {
      const [, stem, , d] = lane;
      const p = byUpper.get(`${path}${stem}P${d}`), n = byUpper.get(`${path}${stem}N${d}`);
      if (p && n && !used.has(p) && !used.has(n)) {
        used.add(p); used.add(n);
        const label = (net.slice(1, net.lastIndexOf('/') + 1) + p.slice(p.lastIndexOf('/') + 1, p.length - 1 - d.length) + `${d} P/N`).replace(/^\//, '');
        pairs.push({ name: label, p, n, role: withGeneration(role(kindOf(stem, path, 'P')), `${path}/${stem}`) });
        continue;
      }
    }
    for (const [re, sp, sn] of SUFFIX) {
      const m = name.match(re);
      if (!m) continue;
      const stem = m[1];
      // Analog pairs (current sense, ADC inputs, references) are not controlled-impedance links.
      // CAN, RS-485 and LIN are slow differential buses, not controlled-impedance links; nor is an ADC's analog input sheet.
      if (/SENSE|SNS|ISEN|SHUNT|VREF|REF_|AIN|ADC|BAT|VBUS|VCC|VDD|GND|CAN|RS485|RS_485|485|LIN/.test(stem) || /(^|\/)(ADC|AFE|ANALOG)[^/]*\/$/.test(path)) break;
      const p = byUpper.get(path + stem + sp), n = byUpper.get(path + stem + sn);
      if (p && n && p !== n && nets.has(p) && nets.has(n) && !used.has(p) && !used.has(n)) {
        used.add(p); used.add(n);
        const tail = { 'D+': 'D±', DP: sn === 'DN' ? 'DP/DN' : 'DP/DM', _P: '_P/N', '+': '±', P: 'P/N' }[sp] ?? '';
        const label = (net.slice(1, net.lastIndexOf('/') + 1) + p.slice(p.lastIndexOf('/') + 1, p.length - sp.length) + tail).replace(/^\//, '');
        pairs.push({ name: label, p, n, role: withGeneration(role(kindOf(stem, path, sp)), `${path}/${stem}`) });
      } else if (sn === 'DM') continue; // no DM: try DN
      break;
    }
  }
  // What a pair plugs into says what it is when its name does not: an RJ45 or LAN magnetics make it
  // Ethernet (MX1±, PORT0/A±), a USB, HDMI, DisplayPort or SATA connector the same.
  const partsOn = new Map<string, string[]>();
  for (const part of b.parts) for (const q of part.pads) if (q.net) partsOn.set(q.net, [...(partsOn.get(q.net) ?? []), `${part.lib} ${part.value}`.toUpperCase()]);
  const via = (net: string): Kind | 'usb' | null => {
    const ps = partsOn.get(net) ?? [];
    if (ps.some((x) => /RJ-?45|8P8C|MAGJACK|HR911|HANRUN|LAN.?TRANS|H1102|HX11\d\d|ETHERNET.?TRANS|PULSE.?H\d|LPJ\d/.test(x))) return 'ethernet';
    if (ps.some((x) => /HDMI/.test(x))) return 'hdmi';
    if (ps.some((x) => /DISPLAYPORT|DP_CONN|DP-CONN/.test(x))) return 'dp';
    if (ps.some((x) => /SATA/.test(x))) return 'sata';
    if (ps.some((x) => /USB/.test(x) && /CONN|RECEPT|USB_[ABC]|TYPE.?C|USB-?C|MICRO/.test(x))) return 'usb';
    return null;
  };
  for (const pr of pairs) {
    const k = via(pr.p) ?? via(pr.n);
    if (!k) continue;
    const guessed = pr.role.kind, st = base(pr.p).toUpperCase();
    // Sidebands (USB-C SBU, DisplayPort AUX, CC) sit on the same connector but stay slow pairs.
    if (/(^|[^A-Z])(AUX|SBU|CC\d?)([^A-Z]|$)/.test(st)) continue;
    if (k === 'ethernet' && (guessed === 'pair' || guessed === 'usb2')) pr.role = role('ethernet');
    else if (k === 'usb' && guessed === 'pair') pr.role = role(/(^|[^A-Z])(SS)?(TX|RX)\d?/.test(st) ? 'usb3' : 'usb2');
    else if (k !== 'usb' && k !== 'ethernet' && guessed === 'pair') pr.role = role(k);
  }
  // A pair named like a power or analog terminal (B+/B− of a battery, Vin± of an ADC, OUT± of an amplifier,
  // a motor's or a speaker's ±) that nothing marks as a link (no interface in its name, no RJ45, USB or
  // HDMI connector on it) is not a controlled-impedance pair. A bare A±/B±/C±/D± on an RJ45 stays Ethernet.
  const TERMINAL = /^(B|BT|BAT|BATT|BATTERY|PACK|CELL|V|VC|VI|VO|VIN|VOUT|VBAT|IN|OUT|INPUT|OUTPUT|PWR|POWER|SUPPLY|DC|AC|PV|SOLAR|CHG|CHARGE|LOAD|SPK|SPEAKER|LS|HP|EAR|EARPIECE|RCV|RECEIVER|MIC|LINE|AUDIO|MOT|MOTOR|M\d?|LED|PELTIER|HEAT|HEATER|COIL|SOLENOID|BUZ|BUZZER|PIEZO|NTC|TEMP|THERM|TC|RTD|SG|BRIDGE)\d{0,2}$|^(MOT|MOTOR|COIL|WINDING)_?[A-D]\d?$/;
  // The same by its last word, for a name with a prefix (GRAD_COIL, MP0_C1 and MP0_V for a MAX232's charge-pump
  // capacitor and output, button_vol, SPEAKER_L), and with a number after an underscore (MOT_3). Not IN or OUT
  // alone, which an LVDS_OUT± or CLK_IN± pair ends in too.
  const TAIL = /^(MOT|MOTOR|COIL|WINDING|SPK|SPEAKER|HP|EAR|EARPIECE|MIC|LINE|AUDIO|LED|PELTIER|HEAT|HEATER|SOLENOID|BUZ|BUZZER|PIEZO|BTN|BUTTON|MICBUTTON|VOL|VOLUME|LFO|RAIL|VRAIL|BAT|BATT|V|VC|VIN|VOUT|PWR|POWER)\d{0,2}[LRAB]?$|^C[1-4]$/;
  const terminal = (n: string) => {
    const s = base(n).toUpperCase().replace(/(\+|P|_P|DP)$/, ''), t = s.replace(/_(\d+|[LR])$/, '$1');
    return TERMINAL.test(s) || TERMINAL.test(t) || TAIL.test(t.split(/[_ ]/).pop()!);
  };
  // The two ends of one part, named after it (D1_+ and D1_- on D1, the LED of a vactrol), are no pair either.
  const ends = (pr: DiffPair) => { const s = base(pr.p).toUpperCase().replace(/[_-]?(\+|P|A)$/, ''); return b.parts.some((p) => p.ref.toUpperCase() === s && p.pads.some((q) => q.net === pr.p) && p.pads.some((q) => q.net === pr.n)); };
  for (let i = pairs.length - 1; i >= 0; i--) if (pairs[i].role.kind === 'pair' && (terminal(pairs[i].p) || ends(pairs[i]))) pairs.splice(i, 1);
  // Two nets joined by a current-sense shunt (a few milliohms between them) are a power path with its
  // sense points, not a signal pair: a motor driver's A_P/A_N phase nets, say.
  const shunt = (v: string) => {
    // The resistance first, its tolerance and power after a slash or a space: "20m / 1% / 1W".
    v = v.trim().split(/\s*[/,]\s*|\s+(?=\d+(\.\d+)?\s*(%|W)|0\d{3}|1206|2512)/)[0];
    const m = v.replace(/\s/g, '').match(/^(\d+(?:\.\d+)?)(m)?(?:Ω|R|OHMS?)?$/i) ?? v.match(/^R(\d+)$/i);
    if (!m) return false;
    const ohms = v.match(/^R\d+$/i) ? Number('0.' + m[1]) : Number(m[1]) * (m[2] ? 1e-3 : 1);
    return ohms > 0 && ohms <= 0.1;
  };
  const shunted = new Set(b.parts.filter((p) => /^R\d+/.test(p.ref) && p.pads.length >= 2 && new Set(p.pads.map((q) => q.net).filter(Boolean)).size === 2 && shunt(p.value)).map((p) => [...new Set(p.pads.map((q) => q.net).filter(Boolean))].sort().join('|')));
  for (let i = pairs.length - 1; i >= 0; i--) if (shunted.has([pairs[i].p, pairs[i].n].sort().join('|'))) pairs.splice(i, 1);
  // A microfarad capacitor on either half (a supply's bulk capacitor, an audio coupling or output capacitor)
  // marks a pair that carries DC or audio: a ± supply (VRAW_P/N), a balanced line or a headphone output. A fast
  // link's AC-coupling capacitors are 100 to 220 nF. Only pairs guessed from the name alone; a netclass target stays.
  const bulk = new Set(b.parts.filter((p) => /^C\d/i.test(p.ref) && (farads(p.value) ?? 0) >= 1e-6).flatMap((p) => p.pads.map((q) => q.net)).filter(Boolean));
  for (let i = pairs.length - 1; i >= 0; i--) if (pairs[i].role.kind === 'pair' && !pairs[i].role.netclass && (bulk.has(pairs[i].p) || bulk.has(pairs[i].n))) pairs.splice(i, 1);
  // USB 2.0 runs at full speed (12 Mb/s) when the chip on the pair has nothing faster: RP2040, STM32F1,
  // ATmega32U4, CH340 and the like, or a dev board built on one (Pi Pico, Pro Micro). Its edges take 4 ns
  // or more, so impedance and matching hardly matter on board-length runs. A high-speed hub, PHY or
  // module on the same pair keeps it at 480 Mb/s.
  const FS = /RP2040|RP2350|RPI_PICO|(^|[^A-Z])PICO([^A-Z]|$)|PRO_?MICRO|ELITE-?C|NICE.?NANO|XIAO|ATMEGA\d|ATTINY\d|AT90USB|ATSAMD|ATSAML2|SAMD\d\d|STM32(F0|F1|F3|F4|L0|L1|L4|L5|G0|G4|C0|C5|H5|U0|U3|U5[3478]|WB)|GD32F[13]|CH32V[0-2]|CH55\d|CH34[01]|CH910\d|CP210\d|CP2112|FT23[01]X|FT232R|FT230X|PCM27\d\d|PCM29\d\d|MCP22\d\d|NRF52|ESP32-?S[23]|ESP32-?C[36]|EFM8UB|PIC18F|PIC32MX|LPC11U|LPC13|MK20|MKL2/;
  // Slots and module sockets that carry high-speed USB (M.2, mini PCIe, SoM and SODIMM connectors).
  const HOST = /M\.2|NGFF|MINI.?PCIE|MPCIE|SODIMM|DIMM|(^|[^A-Z])SOM([^A-Z]|$)|JETSON|SMARC|QSEVEN|COM.?EXPRESS|USB3|SUPERSPEED/;
  const HS = /USB33\d\d|ULPI|USB25\d\d|USB24\d\d|FE1\.1|GL85\d|TUSB|CYUSB|FX3|FT2232H|FT232H|FT4232H|CM4|CM5|COMPUTE.?MODULE|USB5\d{3}|USB7\d{3}|SL2\.1|CH33[45]|VL8\d\d|ASM\d{4}|JMS\d+|RTL8\d{3}|LAN78|LAN95|AX88/;
  const all = b.parts.map((p) => `${p.lib} ${p.value}`.toUpperCase());
  const boardFs = all.some((x) => FS.test(x)) && !all.some((x) => HS.test(x) || HOST.test(x));
  const seriesNext = (net: string) => b.parts.filter((p) => p.pads.length === 2 && /^(R|FB|L)\d+/.test(p.ref) && p.pads.some((q) => q.net === net)).flatMap((p) => p.pads.map((q) => q.net)).filter((n) => n && n !== net);
  for (const pr of pairs) {
    if (pr.role.kind !== 'usb2' || pr.role.netclass) continue;
    const nets = new Set([pr.p, pr.n, ...seriesNext(pr.p), ...seriesNext(pr.n)]);
    const on = b.parts.filter((p) => p.pads.length >= 6 && p.pads.some((q) => nets.has(q.net))).map((p) => `${p.lib} ${p.value}`.toUpperCase());
    // When only the connector and ESD part sit on the pair (the chip is a header or board-to-board
    // connector away), the board decides: a full-speed chip on it and nothing high-speed anywhere.
    // An STM32F2, F4, F7 or H7 has its full-speed port on PA11 and PA12 (its high-speed one is on PB14 and PB15, or needs a PHY).
    const otgFs = b.parts.some((p) => /STM32(F2|F4|F7|H7[2-5])/i.test(`${p.lib} ${p.value}`) && p.pads.some((q) => nets.has(q.net) && pinNames(q).some((t) => /^PA1[12]$/.test(t))));
    const fs = otgFs || on.some((x) => FS.test(x)) ? !on.some((x) => HS.test(x)) : !on.some((x) => HS.test(x)) && boardFs;
    if (fs) pr.role = { ...pr.role, label: 'USB 2.0 full speed', rate: 12e6 };
  }
  // Remote-sense and feedback pairs (5V_SEN±, VSENSE_P/N, ISNS±) carry DC to a regulator, not a signal.
  const sense = (n: string) => /(^|[^A-Z])(SEN|SENSE|VSENSE|ISENSE|SNS|ISNS|VSNS|FB|KELVIN)([^A-Z]|$)/.test(base(n).toUpperCase());
  for (let i = pairs.length - 1; i >= 0; i--) if (sense(pairs[i].p)) pairs.splice(i, 1);
  // RF lines by name; switch controls, enables, bias feeds and a radio module's SPI lines (RF_CS, RF_CE of an
  // nRF24) that share the prefix are not lines.
  const rfCtl = /(^|[^A-Z])(EN|ENABLE|SW|SEL|CTRL|CTL|V\d?|VCC|VDD|PWR|ON|OFF|LED|N?RSTN?|N?RESETN?|TXD|RXD|BOOT|IRQ|INT|DET|BIAS|GPIO|SHDN|PA_?EN|LNA_?EN|TX_?EN|RX_?EN|CS|CSN|NCS|CE|NSS|SS|SCK|SCLK|MOSI|MISO|SDI|SDO|BUSY|DIO|GDO|SDA|SCL|DIS|DISABLE|DISARM|ARM|PANIC|ALARM|KEY|BTN|BUTTON|TRIG|LOCK|UNLOCK|DATA|DAT|DOUT|DIN|VT|D|POWER|PWR|VCC|VDD|SIGNAL|SIG|MODE|SHIFTED|SHIFT|LS)\d*([^A-Z]|$)/;
  // RF as a robot's right-front wheel (M_RF_PWM, ENC_RF beside M_LF_PWM, ENC_LR): the same name with LF, LR or RR is on the board too.
  const baseNames = new Set(b.nets.map((n) => base(n).toUpperCase()));
  const wheel = (n: string) => /(^|[^A-Z])RF([^A-Z]|$)/.test(base(n).toUpperCase()) && ['LF', 'LR', 'RR'].some((w) => baseNames.has(base(n).toUpperCase().replace(/(^|[^A-Z])RF([^A-Z]|$)/, `$1${w}$2`)));
  // An RF line with no radio near it, only connectors, relays, switches and protection (an HF antenna switch): it may carry
  // a few MHz, where a 50 Ω mismatch or a gap under 200 mm of trace means little. Judged at HF, not 2.4 GHz.
  const box = (p: Part) => /^(J|P|CN|CON|X|K|RL|RLY|SW|S|BNC|SMA|D|GDT)\d/i.test(p.ref) || /Connector|Relay|Coax|SMA|BNC|U\.?FL|IPEX|Switch|GDT|Gas|Spark|Arrester/i.test(p.lib ?? '');
  const radioNear = (net: string) => {
    let front = new Set([net]);
    const seen = new Set([net]);
    for (let k = 0; k < 3; k++) {
      const next = new Set<string>();
      for (const p of b.parts.filter((x) => x.pads.some((q) => front.has(q.net)))) {
        const ns = [...new Set(p.pads.map((q) => q.net).filter((m) => m && !/^unconnected-/i.test(m)))];
        // A transistor counts only as an RF one (BFP420, MMBTH10), not a bias supply's MOSFET.
        if (ns.length > 2 && !box(p) && !/^(E|AE|ANT)\d/i.test(p.ref) && !/Antenna|Antena/i.test(p.lib ?? '') && (!/^(Q|T|VT)\d/i.test(p.ref) || /BF[PRQUG]\d|MMBTH|ATF|SAV|BFU|2SC3356|NE\d{3}|(^|[^A-Z])RF/i.test(p.value))) return true;
        // Through a chip antenna's feed and tune pads (E301: ANT_T1, ANT_T2, RF_CHIP) to the radio.
        if ((ns.length === 2 || /^(E|AE|ANT)\d/i.test(p.ref) || /Antenna|Antena/i.test(p.lib ?? '')) && !box(p)) for (const m of ns) if (!seen.has(m) && !/GND/i.test(base(m))) { seen.add(m); next.add(m); }
      }
      front = next;
    }
    return false;
  };
  // Rf the feedback resistor (RF_100M on its 100 MΩ), and an LED's net (ANT_R, the red one in a drawn antenna).
  // A line on a microcontroller's port pin (RA5, PB3, GPIO12) is logic, whatever its name: RF_IR, a radio's interrupt.
  const portPin = (n: string) => b.parts.some((p) => p.pads.length >= 6 && !/^(J|P|CN|CON|X|TP)\d/i.test(p.ref) && p.pads.some((q) => q.net === n && pinNames(q).some((t) => /^(P[A-K]\d{1,2}|R[A-EGH]\d|GPIO_?\d+|IO\d+|P\d[._]\d{1,2})$/.test(t) || (/^RF\d$/.test(t) && /PIC/i.test(p.value)))));
  // An inductor of 1 µH or more on the line: a transmitter for a few MHz (an 80 m beacon), not a 50 Ω microwave line.
  const hf = (n: string) => b.parts.some((p) => /^L\d/i.test(p.ref) && p.pads.some((q) => q.net === n) && /^\s*([1-9]\d*(\.\d+)?)\s*(u|µ|μ)H?\b/i.test(p.value));
  const notRadio = (n: string) => portPin(n) || b.parts.some((p) => p.pads.some((q) => q.net === n) && ((/^R\d/.test(p.ref) && /^RF_?\d+[KM]$/.test(base(n)) && base(n).replace(/^RF_?/, '') === p.value.toUpperCase().replace(/\s|Ω|OHMS?/g, '')) || /^LED\d/i.test(p.ref) || (/^D\d/i.test(p.ref) && /LED/i.test(`${p.lib} ${p.value}`))));
  const singles = b.nets.filter((n) => !used.has(n) && /(^|[^A-Z])(RF|ANT|ANTENNA)([^A-Z]|$)/.test(base(n)) && !/RFU/.test(base(n)) && !rfCtl.test(base(n).toUpperCase()) && !wheel(n) && !notRadio(n)).map((net) => ({ net, role: !hf(net) && radioNear(net) || !b.parts.some((p) => p.pads.some((q) => q.net === net)) ? role('rf') : { ...role('rf'), rate: 3e7 } }));
  // DDR3/DDR4 SDRAM chips (BGA, 60 pads or more): every signal net on them that is not a pair, a rail or
  // a slow pin (reset, ZQ, VREF, test). Their single-ended impedance is part of the layout guide.
  // Chips only: a DIMM socket's pins say nothing (Jetson modules use the SODIMM socket for everything).
  const dram = b.parts.filter((p) => p.pads.length >= 60 && !/^(J|P|CN|X|CON)\d/i.test(p.ref) && !/DIMM|SOCKET|Bus_|CONN/i.test(p.lib)
    && /DDR[34]|LPDDR|SDRAM|MT4[01]K|MT40A|MT53|AS4C\d+M\d+D[34]|K4[AB]\d|H5(TQ|AN)|NT5(CC|AD)|IS4[36](TR|QR)|W63|W97/i.test(`${p.lib} ${p.value}`));
  const taken = new Set([...used, ...singles.map((s) => s.net)]);
  for (const p of dram) for (const q of p.pads) {
    const n = q.net, bn = base(n).toUpperCase();
    // A signal lands on one ball of the chip; rails and references on several. Unnamed nets (the ZQ
    // resistor's) are left out too.
    if (!n || taken.has(n) || p.pads.filter((x) => x.net === n).length > 1 || /^NET-\(|GND|VSS|VDD|VCC|VTT|REF|ZQ|RESET|RST|TEN|ALERT|DRAM$|^NC|UNCONNECTED|^\+|\d+V\d*$|\d[._]\d/.test(bn)) continue;
    taken.add(n);
    singles.push({ net: n, role: role('ddr') });
  }
  return { pairs, singles };
}

/** The impedance a netclass name asks for: "85Ohm-diff_CSI", "Z90_in", "USB_90R", "Clocks_100Ohm", "100Ω". */
export function targetOf(cls: string): number | null {
  const m = cls.match(/(?:^|[^0-9])(\d{2,3})\s*(?:ohms?|Ω|R(?![A-Z]))/i) ?? cls.match(/(?:^|[^A-Z])Z_?(\d{2,3})(?![0-9])/i);
  const z = m ? Number(m[1]) : NaN;
  return z >= 25 && z <= 150 ? z : null;
}

/** KiCad netclass wildcards: * and ?, matched against the whole net name. */
const wild = (p: string) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');

/**
 * Each net's netclass from the project file (.kicad_pro): KiCad 7+ patterns and assignments, KiCad 6 net
 * lists. Only classes whose name states an impedance are returned.
 */
export function netclassTargets(pro: string, nets: string[]): Map<string, { cls: string; z: number }> {
  const out = new Map<string, { cls: string; z: number }>();
  let j: { net_settings?: { classes?: { name?: string; nets?: string[] }[]; netclass_patterns?: { netclass: string; pattern: string }[]; netclass_assignments?: Record<string, string | string[]> } };
  try { j = JSON.parse(pro); } catch { return out; }
  const ns = j.net_settings ?? {};
  const set = (net: string, cls: string) => { const z = targetOf(cls); if (z && !out.has(net)) out.set(net, { cls, z }); };
  for (const [net, c] of Object.entries(ns.netclass_assignments ?? {})) set(net, Array.isArray(c) ? c[0] : c);
  for (const c of ns.classes ?? []) for (const net of c.nets ?? []) if (c.name) set(net, c.name);
  const pats = (ns.netclass_patterns ?? []).map((p) => ({ cls: p.netclass, re: wild(p.pattern) }));
  if (pats.length) for (const net of nets) for (const p of pats) if (p.re.test(net)) { set(net, p.cls); break; }
  return out;
}

/** The designer's targets override the guessed ones, pair by pair. */
export function withNetclasses(intent: Intent, targets: Map<string, { cls: string; z: number }>): Intent {
  const pairs = intent.pairs.map((p) => {
    const t = targets.get(p.p) ?? targets.get(p.n);
    return t ? { ...p, role: { ...p.role, z: t.z, netclass: t.cls } } : p;
  });
  // A differential netclass (80 Ω and up) on a single net says nothing about its single-ended impedance.
  const singles = intent.singles.map((s) => { const t = targets.get(s.net); return t && t.z < 80 ? { ...s, role: { ...s.role, z: t.z, netclass: t.cls } } : s; });
  // A net in a single-ended netclass (50Ohm-se, SE_50R, 40Ohm_DQ) that no guess picked up: a netclass
  // under 80 Ω on a net that is not half of a pair asks for a single-ended impedance.
  const known = new Set([...pairs.flatMap((p) => [p.p, p.n]), ...singles.map((s) => s.net)]);
  for (const [net, t] of targets) if (!known.has(net) && t.z < 80) singles.push({ net, role: { ...role('se'), z: t.z, netclass: t.cls } });
  return { pairs, singles };
}
