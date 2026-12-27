// A microcontroller drawn in another pin order: its nets are named after its own pins (PA8, PB3, GPIO12), and most of
// them land on other pins of the chip. The symbol was made for another package, or a script counted the pads wrongly.
import type { Board, Part } from './board';
import { base } from './intent';
import type { Finding } from './rules';
import { ident, pinNames } from './design';

const PORT = /^(P[A-K]\d{1,2}|GPIO\d{1,2}|IO\d{1,2})$/;
const live = (n: string) => !!n && !/^(unconnected|net|noconn)-\(/i.test(base(n));

/** The chip's port pins whose net carries a port name: right, or another of the chip's own pins. */
function named(p: Part) {
  const own = new Map<string, string>();
  for (const q of p.pads) for (const t of pinNames(q)) if (q.num && PORT.test(t)) own.set(t, q.num);
  const right = new Set<string>(), wrong = new Map<string, { pin: string; net: string; num: string; home: string }>();
  if (own.size < 12) return { right, wrong };
  for (const q of p.pads.filter((x) => x.num && live(x.net))) {
    const net = base(q.net).toUpperCase(), home = own.get(net);
    if (!home) continue;
    if (home === q.num) right.add(q.num);
    else if (pinNames(q).length) wrong.set(q.num, { pin: pinNames(q)[0]!, net: base(q.net), num: q.num, home });
  }
  return { right, wrong };
}

export function pinOrder(b: Board): Finding[] {
  const out: Finding[] = [];
  for (const p of b.parts.filter((x) => /^(U|IC|MCU)\d*/i.test(x.ref))) {
    const { right, wrong } = named(p);
    // A few are pins moved for the layout, or another chip's names; most of a dozen or more is the whole order.
    if (wrong.size < 6 || wrong.size < 2 * right.size) continue;
    // Nobody asks an original ESP32 for GPIO6 to 11, its flash pins: such names (GPIO1 to GPIO8 in a row) are the board's own count.
    if (/ESP32(?!-?[SCHP]\d)/i.test(p.value) && [...wrong.values()].filter((x) => /^(GPIO|IO)([6-9]|1[01])$/i.test(x.net)).length >= 2) continue;
    const all = [...wrong.values()], some = all.slice(0, 3);
    out.push({
      rule: 'mcu', severity: 'fail', title: `${p.ref} (${p.value}): wired in another pin order`,
      detail: `${wrong.size} nets named after ${p.ref}'s own pins sit on other pins of it: ${some.map((x) => `${x.net} is on pad ${x.num}, which is ${x.pin} (${x.net} is pad ${x.home})`).join('; ')}. The symbol's pin numbers do not match a ${p.value.split(/\s/)[0]} on this footprint (${ident(p).split(':').pop()?.trim()}), so power, reset and programming pins are on the wrong pads too and the chip cannot run. Take the pin numbers from the datasheet's table for this package, and compare every pad before ordering.`,
      nets: all.slice(0, 8).map((x) => x.net), at: p.at,
    });
  }
  return out;
}

/** With the whole chip out of order, what other checks say about single pins of it only repeats that. */
export function unlessReordered(fs: Finding[]): Finding[] {
  const refs = fs.filter((f) => f.rule === 'mcu' && / wired in another pin order$/.test(f.title)).map((f) => f.title.split(' (')[0]!);
  if (!refs.length) return fs;
  return fs.filter((f) => / wired in another pin order$/.test(f.title) || !(/^(mcu|wiring)$/.test(f.rule) && refs.some((r) => f.title.startsWith(`${r} `))));
}
