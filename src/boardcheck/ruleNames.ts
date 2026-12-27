// Board check's rule sections: the name each rule id is shown under, and what the page says when a rule
// found nothing to check. Shared by the page and the command line.
import type { Severity } from './rules';

export const RULES: { id: string; name: string; none: string }[] = [
  { id: 'usbc', name: 'USB-C', none: 'No USB-C receptacle was found.' },
  { id: 'clocks', name: 'Crystals', none: 'No crystal was found.' },
  { id: 'antenna', name: 'Antennas', none: 'No module with a printed antenna was found.' },
  { id: 'power', name: 'Regulators', none: 'No buck converter or LDO was found.' },
  { id: 'strapping', name: 'ESP32 strapping pins', none: 'No ESP32 strapping pin is pulled the wrong way.' },
  { id: 'basics', name: 'I2C, LEDs and power input', none: 'Every I2C line has a pull-up, every LED a resistor, and the power input its capacitor.' },
  { id: 'fab', name: 'Fab limits', none: "Every trace, via and edge clearance is within JLCPCB's standard process." },
  { id: 'wiring', name: 'Crossed wiring', none: 'No USB D+/D− or UART TX/RX crossing, and no polarised capacitor reversed (by the pin names the board carries).' },
  { id: 'mains', name: 'Mains spacing', none: 'No mains (L, N, AC) net next to a fuse, varistor, transformer or AC-DC module was found.' },
  { id: 'current', name: 'Trace current', none: 'No trace on a fused net is too thin for the fuse rating (of the fuses whose value gives one).' },
  { id: 'width', name: 'Trace widths', none: 'No power trace or pair runs thinner than its netclass, and no supply necks down between its source and its loads.' },
  { id: 'ratings', name: 'Capacitor ratings', none: 'No capacitor says a rating below the voltage across it (of those that state one).' },
  { id: 'partno', name: 'Part numbers', none: 'No part has the part number of another value, another part or another package (where the number says it).' },
  { id: 'mcu', name: 'Chip pins', none: 'Every power pin is connected, and no STM32 or ESP32 boot pin was found to check.' },
  { id: 'impedance', name: 'Impedance', none: 'No coupled pairs or single-ended fast nets to solve.' },
  { id: 'loss', name: 'Insertion loss', none: 'No PCIe (8 GT/s and up) or USB 3 pairs to measure.' },
  { id: 'stubs', name: 'Via stubs', none: 'The fast nets have no through vias that change layer, so there are no stubs.' },
  { id: 'return', name: 'Return vias', none: 'The fast nets never change reference plane, so no return vias are needed.' },
  { id: 'gaps', name: 'Reference plane', none: 'No fast nets over a plane to check.' },
  { id: 'coupling', name: 'Pair coupling', none: 'No pairs to check.' },
  { id: 'crosstalk', name: 'Crosstalk', none: 'No fast pairs with a stackup to measure against.' },
  { id: 'length', name: 'Length matching', none: 'No pairs with a known length limit to compare.' },
  { id: 'accap', name: 'AC capacitors', none: 'No fast pair runs through series capacitors on both halves.' },
  { id: 'skew', name: 'Lane skew', none: 'No MIPI, LVDS or HDMI bus with two or more lanes routed between the same two parts.' },
  { id: 'pdn', name: 'Power integrity', none: 'No capacitor of a fast or large IC reaches its plane through a long trace.' },
  { id: 'emc', name: 'EMC', none: 'No fast net runs along a plane edge, and the ground pours are stitched.' },
  { id: 'esd', name: 'ESD protection', none: 'No protection diode on a connector line was found.' },
  { id: 'ddr', name: 'DDR matching', none: 'No DDR memory chip was found.' },
  { id: 'thermal', name: 'Thermal vias', none: 'No part with an exposed pad was found.' },
  { id: 'decoupling', name: 'Decoupling', none: 'Every IC power pin has a capacitor within about 4 mm.' },
];

export const RULE_NAME: Record<string, string> = Object.fromEntries(RULES.map((r) => [r.id, r.name]));
/** What a finding's severity is called, on the page and on the command line. */
export const WORD: Record<Severity, string> = { fail: 'Fix', warn: 'Check', pass: 'Good', info: 'Note' };
