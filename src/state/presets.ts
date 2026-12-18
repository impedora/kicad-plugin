// The stackups the calculators start from: fabricators' published stackups and generic examples.
// Plain data, so Board check can use them too; the app's store gives each layer its own id.
import { DEFAULT_TAND, type Layer } from './stack';

const L = (kind: Layer['kind'], name: string, tUm: number, er = 1, plane = false, tanD = DEFAULT_TAND): Layer => ({ id: 0, kind, name, t: tUm * 1e-6, er, plane, ...(kind === 'dielectric' ? { tanD } : {}) });

/** JLCPCB's calculator: finished 1 oz outer copper is 1.6 mil (µm). */
const JLC_OUTER = 1.6 * 25.4;

export const PRESET_LAYERS: Record<string, () => Layer[]> = {
  // JLCPCB: as its impedance calculator gives each stackup (thickness and εr of every layer), with the
  // outer copper its calculator uses for 1 oz: 1.6 mil.
  'JLCPCB 2-layer, 1.6 mm (JLC0216)': () => [
    L('copper', 'Top', JLC_OUTER), L('dielectric', 'NP-155F core', 1430, 4.42), L('copper', 'Bottom', JLC_OUTER, 1, true),
  ],
  'JLCPCB 4-layer, 1.6 mm (JLC04161H-7628)': () => [
    L('copper', 'L1 Top', JLC_OUTER), L('dielectric', '7628 prepreg', 210.4, 4.4),
    L('copper', 'L2 (plane)', 15.2, 1, true), L('dielectric', 'NP-155F core', 1065, 4.38),
    L('copper', 'L3 (plane)', 15.2, 1, true), L('dielectric', '7628 prepreg', 210.4, 4.4),
    L('copper', 'L4 Bottom', JLC_OUTER),
  ],
  'JLCPCB 4-layer, 1.6 mm (JLC04161H-3313)': () => [
    L('copper', 'L1 Top', JLC_OUTER), L('dielectric', '3313 prepreg', 99.4, 4.1),
    L('copper', 'L2 (plane)', 15.2, 1, true), L('dielectric', 'NP-155F core', 1265, 4.42),
    L('copper', 'L3 (plane)', 15.2, 1, true), L('dielectric', '3313 prepreg', 99.4, 4.1),
    L('copper', 'L4 Bottom', JLC_OUTER),
  ],
  'JLCPCB 4-layer, 1.6 mm (JLC04161H-2116)': () => [
    L('copper', 'L1 Top', JLC_OUTER), L('dielectric', '2116 prepreg', 116.4, 4.16),
    L('copper', 'L2 (plane)', 15.2, 1, true), L('dielectric', 'NP-155F core', 1265, 4.42),
    L('copper', 'L3 (plane)', 15.2, 1, true), L('dielectric', '2116 prepreg', 116.4, 4.16),
    L('copper', 'L4 Bottom', JLC_OUTER),
  ],
  'JLCPCB 4-layer, 1.6 mm (JLC04161H-1080)': () => [
    L('copper', 'L1 Top', JLC_OUTER), L('dielectric', '1080 prepreg', 76.4, 3.91),
    L('copper', 'L2 (plane)', 15.2, 1, true), L('dielectric', 'NP-155F core', 1265, 4.42),
    L('copper', 'L3 (plane)', 15.2, 1, true), L('dielectric', '1080 prepreg', 76.4, 3.91),
    L('copper', 'L4 Bottom', JLC_OUTER),
  ],
  'JLCPCB 6-layer, 1.6 mm (JLC06161H-3313)': () => [
    L('copper', 'L1 Top', JLC_OUTER), L('dielectric', '3313 prepreg', 99.4, 4.1),
    L('copper', 'L2 (plane)', 15.2, 1, true), L('dielectric', 'NP-155F core', 550, 4.41),
    L('copper', 'L3', 15.2), L('dielectric', '2116 prepreg', 108.8, 4.16),
    L('copper', 'L4', 15.2), L('dielectric', 'NP-155F core', 550, 4.41),
    L('copper', 'L5 (plane)', 15.2, 1, true), L('dielectric', '3313 prepreg', 99.4, 4.1),
    L('copper', 'L6 Bottom', JLC_OUTER),
  ],
  'JLCPCB 6-layer, 1.6 mm (JLC06161H-7628)': () => [
    L('copper', 'L1 Top', JLC_OUTER), L('dielectric', '7628 prepreg', 210.4, 4.4),
    L('copper', 'L2 (plane)', 15.2, 1, true), L('dielectric', 'NP-155F core', 400, 4.36),
    L('copper', 'L3', 15.2), L('dielectric', '7628 prepreg', 202.8, 4.4),
    L('copper', 'L4', 15.2), L('dielectric', 'NP-155F core', 400, 4.36),
    L('copper', 'L5 (plane)', 15.2, 1, true), L('dielectric', '7628 prepreg', 210.4, 4.4),
    L('copper', 'L6 Bottom', JLC_OUTER),
  ],
  // PCBWay: its first regular 1 oz / 1 oz stackup, thicknesses after lamination.
  'PCBWay 4-layer, 1.6 mm': () => [
    L('copper', 'L1 Top', 35), L('dielectric', '7628 prepreg', 185.5, 4.74),
    L('copper', 'L2 (plane)', 35, 1, true), L('dielectric', 'Core', 1030, 4.6),
    L('copper', 'L3 (plane)', 35, 1, true), L('dielectric', '7628 prepreg', 185.5, 4.74),
    L('copper', 'L4 Bottom', 35),
  ],
  'PCBWay 6-layer, 1.6 mm': () => [
    L('copper', 'L1 Top', 35), L('dielectric', '2116 prepreg', 119.5, 4.45),
    L('copper', 'L2 (plane)', 35, 1, true), L('dielectric', 'Core', 430, 4.6),
    L('copper', 'L3', 35), L('dielectric', '7628 prepreg', 175, 4.74),
    L('copper', 'L4', 35), L('dielectric', 'Core', 430, 4.6),
    L('copper', 'L5 (plane)', 35, 1, true), L('dielectric', '2116 prepreg', 119.5, 4.45),
    L('copper', 'L6 Bottom', 35),
  ],
  'Generic 4-layer, 1.6 mm (example)': () => [
    L('copper', 'L1 Top', 35), L('dielectric', 'Prepreg', 210, 4.3),
    L('copper', 'L2 GND', 35, 1, true), L('dielectric', 'Core', 1040, 4.5),
    L('copper', 'L3 PWR', 35, 1, true), L('dielectric', 'Prepreg', 210, 4.3),
    L('copper', 'L4 Bottom', 35),
  ],
  'Generic 6-layer, 1.6 mm (example)': () => [
    L('copper', 'L1 Top', 35), L('dielectric', 'Prepreg', 100, 4.2),
    L('copper', 'L2 GND', 18, 1, true), L('dielectric', 'Core', 300, 4.4),
    L('copper', 'L3 Signal', 18), L('dielectric', 'Prepreg', 658, 4.3),
    L('copper', 'L4 Signal', 18), L('dielectric', 'Core', 300, 4.4),
    L('copper', 'L5 GND', 18, 1, true), L('dielectric', 'Prepreg', 100, 4.2),
    L('copper', 'L6 Bottom', 35),
  ],
  'Generic 2-layer, 1.6 mm (example)': () => [
    L('copper', 'Top', 35), L('dielectric', 'Core', 1530, 4.5), L('copper', 'Bottom', 35, 1, true),
  ],
  // Fabricators' stackups: only what the fabricator publishes, with the page and the date it was read.
  // AISLER's drawing gives a range for each εr (prepreg 4.0 to 4.3, core 4.5 to 4.6): the middle of each.
  'AISLER 4-layer, 1.6 mm': () => [
    L('copper', 'TOP', 35), L('dielectric', '2× 1080 prepreg', 140, 4.15),
    L('copper', 'IN1 (plane)', 35, 1, true), L('dielectric', 'FR-4 core', 1200, 4.55),
    L('copper', 'IN2 (plane)', 35, 1, true), L('dielectric', '2× 1080 prepreg', 140, 4.15),
    L('copper', 'BOT', 35),
  ],
  // Multi-CB's defined layer buildup 4L-01: 18 µm foil plated up to 35 µm outside, prepreg thickness after pressing.
  'Multi-CB 4-layer, 1.6 mm (4L-01)': () => [
    L('copper', 'TOP', 35), L('dielectric', '2× 1080 prepreg', 140, 4.0),
    L('copper', 'IN2 (plane)', 35, 1, true), L('dielectric', 'FR-4 core', 1200, 4.6),
    L('copper', 'IN3 (plane)', 35, 1, true), L('dielectric', '2× 1080 prepreg', 140, 4.0),
    L('copper', 'BOT', 35),
  ],
  'OSH Park 2-layer, 1.6 mm (FR4)': () => [
    L('copper', 'Top', 35.6), L('dielectric', 'KB6167F FR-4 core', 1524, 4.5), L('copper', 'Bottom', 35.6, 1, true),
  ],
  'OSH Park 4-layer, 1.6 mm (FR408HR)': () => [
    L('copper', 'L1 Top', 43.2), L('dielectric', 'FR408HR 2113 prepreg', 199.9, 3.61, false, 0.009),
    L('copper', 'L2 (plane)', 17.5, 1, true), L('dielectric', 'FR408HR core', 990.6, 3.87, false, 0.009),
    L('copper', 'L3 (plane)', 17.5, 1, true), L('dielectric', 'FR408HR 2113 prepreg', 199.9, 3.61, false, 0.009),
    L('copper', 'L4 Bottom', 43.2),
  ],
  'OSH Park 6-layer, 1.6 mm (FR408HR)': () => [
    L('copper', 'L1 Top', 43.2), L('dielectric', 'FR408HR 106 prepreg', 110.7, 3.23, false, 0.011),
    L('copper', 'L2 (plane)', 17.5, 1, true), L('dielectric', 'FR408HR 2113 core', 101.6, 3.66, false, 0.009),
    L('copper', 'L3', 17.5), L('dielectric', 'FR408HR core', 925.6, 3.71, false, 0.009),
    L('copper', 'L4', 17.5), L('dielectric', 'FR408HR 2113 core', 101.6, 3.66, false, 0.009),
    L('copper', 'L5 (plane)', 17.5, 1, true), L('dielectric', 'FR408HR 106 prepreg', 110.7, 3.23, false, 0.011),
    L('copper', 'L6 Bottom', 43.2),
  ],
};
