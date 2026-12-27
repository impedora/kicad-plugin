// A chain of addressable LEDs (WS2812, SK6812) passes its data on from each LED's DOUT to the next one's DIN. One
// DIN left open, or on a net nothing drives, and that LED and every one after it stay dark. DRC lists an open pin
// among dozens of harmless ones, so it is easy to miss.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import type { Finding } from './rules';
import { ident, pinNames } from './design';

const live = (n: string) => !!n && n !== '~' && !/^unconnected-/i.test(n);
const PIXEL = /WS28\d\d|SK68\d\d|SK98\d\d|APA10\d|NEOPIXEL|XL-?\d{4}RGB|TX1812|HD107|LC8822|IN-PI\d/i;
const named = (p: Part, re: RegExp) => p.pads.filter((q) => pinNames(q).some((t) => re.test(t)));
const dins = (p: Part) => named(p, /^(DIN|DI|SDI|DATA_?IN)$/i);
const douts = (p: Part) => named(p, /^(DOUT|DO|SDO|DATA_?OUT)$/i);

export function ledChain(b: Board): Finding[] {
  const leds = b.parts.filter((p) => /^(D|LED|U|L|NEO|RGB|WS|PX|DL|DS)[A-Z_]*\d/i.test(p.ref) && PIXEL.test(ident(p)) && dins(p).length && douts(p).length);
  if (leds.length < 2) return [];
  const on = new Map<string, { p: Part; q: Pad }[]>();
  for (const p of b.parts) for (const q of p.pads) if (live(q.net)) on.set(q.net, [...(on.get(q.net) ?? []), { p, q }]);
  // The LED whose DOUT feeds each DIN.
  const fed = (l: Part) => dins(l).some((d) => live(d.net) && on.get(d.net)!.some((x) => x.p !== l && leds.includes(x.p) && douts(x.p).includes(x.q)));
  // A chain is what most of them are in; LEDs each on a pin of their own, or an unwired sheet, are not one.
  if (leds.filter(fed).length < leds.length / 2) return [];
  // Two footprints for one LED (a keyboard that can be built either way up) join their DINs, and one of them is wired.
  const dark = leds.filter((l) => dins(l).every((d) => !live(d.net) || on.get(d.net)!.every((x) => leds.includes(x.p) && dins(x.p).includes(x.q))));
  return dark.map((l) => {
    const d = dins(l)[0];
    const after: Part[] = [];
    for (let at: Part | undefined = l; at && after.length < leds.length;) {
      const out: string[] = douts(at).map((q) => q.net).filter(live);
      at = leds.find((x) => x !== l && !after.includes(x) && dins(x).some((q) => out.includes(q.net)));
      if (at) after.push(at);
    }
    const many = after.length > 1 ? `, and the ${after.length} LEDs after it (${after[0].ref} to ${after[after.length - 1].ref})` : after.length ? `, and ${after[0].ref} after it` : '';
    return {
      rule: 'wiring', severity: 'fail', title: `${l.ref} (${l.value}): no data reaches its ${pinNames(d)[0]}`,
      detail: `${l.ref} is one of ${leds.length} addressable LEDs that pass their data along, each DOUT to the next DIN. ${live(d.net) ? `Its ${pinNames(d)[0]} is on ${base(d.net)}, and nothing on that net drives it` : `Its ${pinNames(d)[0]} is not connected`}, so ${l.ref}${many} stay${after.length ? '' : 's'} dark. Wire it to the DOUT of the LED before it, or to the microcontroller's data pin if it is the first.`,
      nets: live(d.net) ? [d.net] : [], at: d.at,
    };
  });
}
