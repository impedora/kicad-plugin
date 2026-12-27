// How sure a "fix" is. Every "fix" on about 1,250 boards that Board check had never seen was judged by hand (rounds 48,
// 52 and 54). Most kinds were nearly always right; a few were wrong on a third or more of their boards, each for
// a reason that can be read from the board: the footprint is the designer's own, so its pads may be numbered to
// match their symbol, or the net has no name and goes on through a jumper to the real supply. Without the proof,
// those findings are still told, but as something to check, with what to look at.
import type { Board, Part } from './board';
import type { Finding } from './rules';
import { railVolts } from './ratings';

/**
 * A footprint of a real package: one of KiCad's own, a copy that keeps KiCad's name for it, or one named the way the IPC,
 * EasyEDA or Espressif name theirs. Its pads are numbered as on the package, not to match the designer's symbol.
 */
export function knownBody(p: Part): boolean {
  const lib = p.lib ?? '', name = lib.split(':').pop() ?? '';
  if (/^(Package_|Housings_|TO_SOT_Packages|RF_Module|RF_GPS|Sensor|LED_SMD|LED_THT|Crystal|Oscillator|Diode_|Relay_|Converter_|Display|Module:|OptoDevice|Battery_Management|Regulator|Connector|Pin_Headers|Socket_)/.test(lib)) return true;
  // SOIC-8_3.9x4.9mm_P1.27mm, DIP-14_W7.62mm, SOT-23-5, TO-252-3_TabPin2.
  return /^[A-Z]{0,5}(QFP|QFN|DFN|SON|SOP|SOIC|SO|LGA|BGA|DIP)-\d+(-\d+EP)?_.*\d+(\.\d+)?x\d+(\.\d+)?mm/i.test(name)
    || /^(LED|Crystal|Oscillator|Relay)_.*\d+(\.\d+)?x\d+(\.\d+)?mm/i.test(name)
    || /^DIP-\d+_W[\d.]+mm/i.test(name) || /^[HMTLV]{0,2}(SOIC|SSOP|SOP)-?\d+$/i.test(name)
    || /^(T?SOT-23(-[3568])?|SOT-(323|353|363|143|89|223)(-\d)?(_[A-Z]+-\d+[A-Z]*)?|SC-70-\d|TO-(92|220|247|252|263)(-\d+)?)(_(TabPin\d|Handsoldering|HandSoldering|Vertical|Inline))*$/i.test(name)
    // SOIC127P600X175-8N and SOP-8_L4.9-W3.9-P1.27-LS6.0-BL: pitch and body are in the name.
    || /^(SOIC|SOP|SOT|QFN|QFP|SON|BGA|DFN|TO)\d+P\d+X\d+(X\d+)?-\d+/i.test(name)
    || /^[A-Z]+[A-Z0-9-]*_L[\d.]+-W[\d.]+-P[\d.]+/i.test(name)
    // An ESP-01 is a 2 × 4 header, which makers number both ways.
    || (espressif(name) && !/ESP(8266)?-?01/i.test(name));
}
/** A bare Espressif module, by the maker's own part number: ESP32-C3-WROOM-02, not a dev board that carries one. */
const espressif = (s: string) => /ESP(32|8266|-?(01|12))/i.test(s) && /WROOM|WROVER|MINI-\d|ESP(8266)?-?(01|12)/i.test(s) && !/CP210|CH340|DEV|BREAKOUT|BOARD|\d\d-?PIN|NODEMCU|HUZZAH/i.test(s);

interface Doubt {
  is: RegExp;
  /** What makes this one sure. */
  sure: (f: Finding, p: Part | undefined) => boolean;
  /** What to look at, when it is not. */
  look: string;
}

const own = 'its footprint is not a KiCad one, so its pads may be numbered to match the symbol. Compare the pad numbers with the drawing in the datasheet';
/**
 * The pads that disagree, as pinouts.ts and libpins.ts list them. Proof is a pin on ground that does not belong there, or a
 * ground pin on a named net. Not proof alone: a ground pad left open, an op-amp's V- on a supply with no voltage in its
 * name, a signal pin on a net that only has a voltage in its name (SDI_3V), a ground pin on a net with no name when the
 * file gives no pin names (a transistor or a resistor may join it to ground).
 */
const hard = (f: Finding, p: Part) => {
  const list = f.detail.split(/\. The symbol/)[0]!;
  if (/ numbers these pins otherwise: |, a signal\b| the output p| USB D[+−] /.test(list)) return true;
  const items = [...list.matchAll(/\b(?:pad|pin) \S+ \(([^)]*\)?)\) on (\S+?)(?:[,;]|$|\s)/g)].map((m) => ({ fn: m[1]!, net: m[2]! }));
  return items.length > 1 || items.some(({ fn, net }) => {
    if (/GND|^VSS/i.test(net)) return true;
    // Except on a supply named above ground: +3.3VA is no negative supply.
    if (/^(V-|VS-|VEE)/i.test(fn)) return /^\+\d/.test(net) || (railVolts(net) ?? 0) > 0;
    // A data or clock pin on the 3.3 V rail itself carries no data; a chip select or an SDO there sets a mode or an address.
    if (/^(SDI|SDA|SCK|SCL)/i.test(fn)) return /^\+?\d+V\d*$/.test(net);
    if (/^(I\/O|SDO|CS|CSB)/i.test(fn)) return false;
    return !(p.named && /^NET-\(/i.test(net)) && /GND|VSS|VCC|VDD|VIN|OUT|USB_/i.test(fn);
  });
};

const DOUBTS: Doubt[] = [
  { is: /: (pads|pins) do not match (the |KiCad's )/, sure: (f, p) => !!p && knownBody(p) && hard(f, p),
    look: 'the pin numbers were compared with a table, and this footprint or symbol may be a variant with an order of its own. Check it against the datasheet of the exact part' },
  { is: /: pin order does not match (SOT-23|TO-92)$/, sure: (_f, p) => !!p && knownBody(p), look: own },
  // Everyone wires an ISP, Qwiic or Pi debug plug one way. The Arm, Tag-Connect and serial ones get wired to makers' own cables.
  { is: /: (Tag-Connect TC2030 SWD|Arm (Cortex )?\d\d-pin \S+|FTDI 6-pin serial) pin order: /, sure: () => false,
    look: 'many makers wire this connector to a cable of their own. If yours is the standard one, renumber the pins; if it is your own, this is fine' },
  { is: /: Grove pin order: the order is reversed/, sure: (_f, p) => !!p && /^(Connector|Seeed)/i.test(p.lib ?? ''),
    look: 'this footprint may be numbered from the other end. Check on the drawing which pad meets SCL when the cable is plugged in' },
  { is: /: (\d+ )?power pins? .*(is|are) not connected$|: \d+ power pins are not connected$|: EN is not connected$/, sure: (_f, p) => !!p && (knownBody(p) || espressif(p.value)),
    look: 'this is a module or a footprint of your own, where a pin with a supply name can be an output or may stay open. Check its datasheet' },
  { is: /: no output capacitor on (Net-\(|N-\d)/i, sure: () => false,
    look: 'this net has no name, so it may go on through a jumper, switch or filter to the supply that has the capacitors. If nothing sits close to the regulator itself, add one there' },
  { is: /: a crystal pin on ground$/, sure: () => false,
    look: 'some oscillator inputs and ceramic filters are wired this way on purpose. Check the oscillator drawing in the datasheet of the chip' },
  { is: / feedback on the \+ input$/, sure: (f) => /goes back straight on its \+ input/.test(f.detail),
    look: 'a comparator or an oscillator is wired this way on purpose. If this one should amplify, swap the two inputs' },
  { is: /: no flyback diode across it$/, sure: (_f, p) => !!p && (p.pads.length >= 4 || /^Relay_/i.test(p.lib ?? '') || (/^M\d/i.test(p.ref) && /MOTOR/i.test(p.value))) && !/^CONN/i.test(p.value) && (/^(K|RL|RLY|REL)\d/i.test(p.ref) || /RELAY|SRD|G5|G2|G6|JQC|HF3|HK4|DIP\w*-1A|SOLENOID|VALVE|MOTOR|DC\d+V?|\d+VDC/i.test(`${p.value} ${p.lib}`)),
    look: 'the part is not named as a relay or a motor. If it is a coil, add the diode' },
  // A pair or a trace known only by its name: MIC_OUT+ and MIC_OUT- are a pair too, and RF_ENABLE is no antenna line.
  { is: /Ω differential, target 100 Ω$/, sure: (f) => !/ of the Differential pair target /.test(f.detail) && !/\(Differential pair\) all use /.test(f.detail) || /^TP(IN|OUT|RX?|TX?)±/i.test(f.title),
    look: 'the pair is known only by its two names, and slow or audio pairs need no impedance. If this one is fast, set its width and gap' },
  // A trace called RF may be a short-wave one, where a centimetre is nothing, or an antenna drawn in copper.
  { is: /^[^±]*RF[^±]*: [\d.]+ mm over a gap in its reference plane$/, sure: (f) => /USB|HDMI|PCI|SATA|LVDS|ETH|_P\/N/i.test(f.title),
    look: 'the net is known as RF only by its name. At Wi-Fi, Bluetooth or GPS frequencies, fill the plane under it; below about 100 MHz a gap this size matters little' },
  { is: /: [\d.]+ Ω, target 50 Ω$/, sure: (f) => !/ from RF practice/.test(f.detail) || /ANT|GNSS|GPS|LTE|WIFI|LORA|2G4|SMA|U\.?FL|(^|[^A-Z])RF_?(IO|IN|OUT|AMP|LNA?|PA|FEED|SW|P|N)([^A-Z]|$)/i.test(/^\d+ RF nets/.test(f.title) ? f.detail.split(': ')[0]! : f.title.split(': ')[0]!),
    look: 'the net is known as RF only by its name. If it carries the radio signal, set its width; a slow line named RF needs nothing' },
];

/** "U4 (AMS1117-3.3): …" is about U4, "6 × WS2812B (D59, D60, D61…): …" about D59. */
const partOf = (b: Board, title: string): Part | undefined => {
  const m = /^\d+ × .*?\(([^\s,()]+),/.exec(title) ?? /^(\S+?)(?: \(|: )/.exec(title);
  return m ? b.parts.find((p) => p.ref === m[1]) : undefined;
};

/** Findings of the kinds that are often wrong become something to check, unless the board proves them. */
export function weighDoubt(b: Board, fs: Finding[]): Finding[] {
  return fs.map((f) => {
    if (f.severity !== 'fail') return f;
    const d = DOUBTS.find((x) => x.is.test(f.title));
    if (!d || d.sure(f, partOf(b, f.title))) return f;
    return { ...f, severity: 'warn' as const, detail: `${f.detail} Told as a question, because ${d.look}.` };
  });
}
