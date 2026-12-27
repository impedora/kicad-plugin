// The Arduino Nano's A6 and A7 are inputs of the ATmega328P's analogue converter and nothing else (ADC6 and ADC7 in its
// datasheet): digitalWrite does nothing there. A chip select, a transistor's gate or a driver's mode pin on one of them
// is never driven.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { pinNames } from './design';
import type { Finding } from './rules';

const DRIVEN = /^[~{/]*N?(CS\d?|SS|SCS|CE|EN|ENABLE|OE|MOSI|SDI|SCK|SCLK|CLK|STEP|DIR|MS[123]|SLEEP|SLP|RESET|RST|PWM|IN[1-4AB]?|LATCH|DIN|DC|INH|S[0-3])[}]*$/i;
const NAMED = /(^|[_/ -])N?(CS|SS|SCS|MOSI|SCK|SCLK|CLK|STEP|DIR|MS[123]|PWM|LATCH|LED)\d*([_ -]|$)/i;

export function nanoAnalogOnly(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const u of b.parts) {
    const id = `${u.value} ${u.lib}`;
    if (!/Arduino[_ -]?Nano/i.test(id) || /EVERY|ESP32|RP2040|33|IOT|BLE|CONNECT|MATTER|\bR4\b/i.test(id) || new Set(u.pads.map((q) => q.num)).size !== 30) continue;
    const hit: { q: Pad; name: string; to: { p: Part; q: Pad }[] }[] = [];
    for (const [num, name] of [['25', 'A6'], ['26', 'A7']] as const) {
      const q = u.pads.find((x) => x.num === num);
      if (!q?.net || (q.fn && !pinNames(q).some((f) => f.toUpperCase() === name))) continue;
      const to = b.parts.flatMap((p) => (p === u || /^(TP|J|P|H|JP|SJ|SW)\d/i.test(p.ref) ? [] : p.pads.filter((x) => x.net === q.net).map((x) => ({ p, q: x }))));
      const takes = (x: { p: Part; q: Pad }) => (/^Q\d/i.test(x.p.ref) ? x.q.num === '1' || pinNames(x.q).some((f) => /^[GB]$/i.test(f)) : pinNames(x.q).some((f) => DRIVEN.test(f)) || (/^(U|IC|A)\d/i.test(x.p.ref) && NAMED.test(base(q.net))));
      // Something else that sets the level (a sensor's output, a second controller) makes it an input after all.
      const parts = to.filter((x) => !/^(R|C|D)\d/i.test(x.p.ref));
      if (parts.length && parts.every(takes)) hit.push({ q, name, to: parts });
    }
    if (hit.length) out.push({
      rule: 'mcu', severity: 'fail', nets: hit.map((h) => h.q.net), at: hit[0]!.q.at,
      title: `${u.ref} (Arduino Nano): ${hit.map((h) => h.name).join(' and ')} cannot drive ${hit.map((h) => base(h.q.net)).join(' and ')}`,
      detail: `On the Nano, A6 and A7 are analogue inputs only: the ATmega328P has no digital output behind them. Here ${hit.map((h) => `${h.name} goes to ${h.to.slice(0, 3).map((x) => `${x.p.ref} pin ${x.q.num}`).join(', ')}`).join('; ')}, which wait${hit.length === 1 && hit[0]!.to.length === 1 ? 's' : ''} for a level nobody sets. Use A0 to A5 or a digital pin. (The Nano Every and the Nano ESP32 can drive these pins; name the board so in its value if you fit one.)`,
    });
  }
  return out;
}
