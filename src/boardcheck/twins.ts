// The same connector used several times (five servo headers, three UART headers) is wired the same way each time.
// One of them with its ground or its supply pin on nothing, where every other has it wired, was missed. The same goes
// for several displays on one bus: the fifth of a row had its data/command pin left out, and would have stayed dark.
import type { Board, Pad, Part } from './board';
import { base } from './intent';
import { GND, type Finding } from './rules';
import { pinNames, rail } from './design';

const live = (n: string) => !!n && n !== '~' && !/^unconnected-/i.test(n);

export function twins(b: Board): Finding[] {
  const alike = new Map<string, Part[]>();
  for (const p of b.parts) {
    if (!/^(J|P|CN|CON|X|M|MOT|SV|SERVO|H)[A-Z_]*\d/i.test(p.ref) || p.pads.length < 3 || p.pads.length > 8 || new Set(p.pads.map((q) => q.num)).size !== p.pads.length) continue;
    const k = `${p.value}|${p.lib}|${p.pads.length}`;
    alike.set(k, [...(alike.get(k) ?? []), p]);
  }
  const out: Finding[] = [];
  for (const ps of alike.values()) {
    if (ps.length < 3) continue;
    for (const p of ps) {
      const missed: { q: Pad; net: string }[] = [];
      for (const q of p.pads.filter((x) => !live(x.net))) {
        const [net, ...rest] = new Set(ps.filter((x) => x !== p).map((x) => x.pads.find((y) => y.num === q.num)?.net ?? ''));
        if (!rest.length && live(net) && (GND.test(base(net)) || rail(net)) && !p.pads.some((x) => x.net === net)) missed.push({ q, net });
      }
      // With nothing else on it, it is a spare footprint.
      if (!missed.length || !p.pads.some((q) => live(q.net) && b.parts.some((x) => x !== p && x.pads.some((y) => y.net === q.net)))) continue;
      const pin = (q: Pad) => { const t = pinNames(q)[0]; return t && !/^PIN(_?\d+)*$/i.test(t) ? `pin ${q.num} (${t})` : `pin ${q.num}`; };
      const list = missed.map((m) => `${pin(m.q)} is on nothing, where the other ${ps.length - 1} have ${base(m.net)}`).join('; ');
      out.push({
        rule: 'wiring', severity: 'warn', title: `${p.ref} (${p.value}): ${missed.map((m) => pin(m.q)).join(' and ')} not connected, unlike the other ${ps.length - 1}`,
        detail: `${ps.map((x) => x.ref).sort((x, y) => x.localeCompare(y, 'en', { numeric: true })).join(', ')} are the same connector. On ${p.ref}, ${list}. ${missed.some((m) => GND.test(base(m.net))) ? 'Whatever plugs in there has no ground from this board, so neither its supply nor its signals have a way back.' : 'Whatever plugs in there gets no supply from this board.'} If it is left open on purpose, nothing is wrong.`,
        nets: missed.map((m) => m.net), at: missed[0].q.at,
      });
    }
  }
  out.push(...displays(b));
  return out;
}

const DISPLAY = /TFT|OLED|\bLCD|GC9A01|SSD13\d\d|SH110\d|ST77\d\d|ILI9\d+|MAX7219|TM1637/i;

/** Displays that share a bus, one of which has a line of it on nothing. */
function displays(b: Board): Finding[] {
  const alike = new Map<string, Part[]>();
  for (const p of b.parts) {
    if (!(DISPLAY.test(p.value) || DISPLAY.test(p.lib)) || p.dnp || p.pads.length < 3 || p.pads.length > 24 || new Set(p.pads.map((q) => q.num)).size !== p.pads.length) continue;
    const k = `${p.value}|${p.lib}|${p.pads.length}`;
    alike.set(k, [...(alike.get(k) ?? []), p]);
  }
  const out: Finding[] = [];
  for (const ps of alike.values()) {
    if (ps.length < 3) continue;
    for (const p of ps) for (const q of p.pads) {
      if (live(q.net) || !p.pads.some((x) => live(x.net))) continue;
      const nets = new Set(ps.filter((x) => x !== p).map((x) => x.pads.find((y) => y.num === q.num)?.net ?? '')), [net] = nets;
      if (nets.size !== 1 || !live(net) || p.pads.some((x) => x.net === net)) continue;
      const pin = pinNames(q)[0] ? `${pinNames(q)[0]} (pin ${q.num})` : `pin ${q.num}`;
      out.push({
        rule: 'wiring', severity: 'fail', title: `${p.ref} (${p.value}): ${pin} not connected, unlike the other ${ps.length - 1}`,
        detail: `${ps.map((x) => x.ref).sort((x, y) => x.localeCompare(y, 'en', { numeric: true })).join(', ')} are the same display. The other ${ps.length - 1} all have ${pin} on ${base(net)}; on ${p.ref} it is on nothing, so that one will not work like the rest. Connect it to ${base(net)} too.`,
        nets: [net], at: q.at,
      });
    }
  }
  return out;
}
