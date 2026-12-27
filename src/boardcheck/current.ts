// Power traces too thin for their current. The current a board says a trace carries: the rating of the
// fuse on it (a fuse lets that much through for as long as you like, so the trace has to as well). A net
// with a pour of its own is left alone, as are neck-downs into pads shorter than 2 mm.
//
// IPC-2221's fit, the one KiCad's calculator uses: I = 0.048 × ΔT^0.44 × A^0.725 (A in mil²), on the copper
// weight of the layer from the stackup (35 µm, 1 oz, when it has none). Its external curve is used on inner
// layers too: IPC-2152's measurements found them no hotter, and IPC-2221's inner curve (half) overstates.
import type { Board, Part, Pad, Pt, Track } from './board';
import { base } from './intent';
import type { Finding } from './rules';
import { PD_SINK } from './ratings';

/** A fuse's rating from its value: 2A, T2A, 500mA, 1.1A PTC, F1AL250V. Volts and other numbers are skipped. */
export function fuseAmps(p: Part): number | null {
  const m = `${p.value} ${p.props?.Current ?? ''}`.match(/(?:^|[^\d.])([TF]?)(\d+(?:[.,]\d+)?)\s*(m?A)(?:[LH](?=\d|\b))?(?![a-z])/i);
  if (!m) return null;
  const a = +m[2].replace(',', '.') * (m[3].toLowerCase() === 'ma' ? 1e-3 : 1);
  return a > 0 && a <= 63 ? a : null;
}

const MIL = 0.0254;
/** The current (A) a trace this wide (mm) carries at a rise of dT (°C), on copper t thick (mm). */
export const ipcAmps = (w: number, t: number, dT: number) => 0.048 * dT ** 0.44 * ((w / MIL) * (t / MIL)) ** 0.725;
/** The rise (°C) of a trace w wide carrying I. */
export const ipcRise = (i: number, w: number, t: number) => (i / (0.048 * ((w / MIL) * (t / MIL)) ** 0.725)) ** (1 / 0.44);
/** The width (mm) that carries I at a rise of dT. */
export const ipcWidth = (i: number, t: number, dT: number) => ((i / (0.048 * dT ** 0.44)) ** (1 / 0.725) / (t / MIL)) * MIL;

export function traceCurrent(b: Board): Finding[] {
  const out: Finding[] = [];
  const cu = (layer: string) => (b.stackup.find((l) => l.kind === 'copper' && l.name === layer)?.t ?? 35e-6) * 1e3;
  const amps = new Map<string, { a: number; fuse: Part; why?: string }>();
  // Rows of the same trace behind the same fuse (a battery pack's balance taps) are one mistake: one finding, naming them all.
  const rows = new Map<string, { f: Finding; net: string; fuse: string }[]>();
  // A USB PD sink asks the charger for up to 3 A (5 A with an e-marked cable): the VBUS from its
  // connector, linked to it through the CC lines, carries that.
  for (const s of b.parts.filter((p) => PD_SINK.test(`${p.value} ${p.lib}`))) {
    const cc = new Set(s.pads.map((q) => q.net).filter((n) => /(^|_)CC\d?$/i.test(base(n))));
    for (const j of b.parts.filter((p) => /^(J|USB|P|CN)\d/i.test(p.ref) && p.pads.some((q) => cc.has(q.net)))) {
      for (const n of new Set(j.pads.map((q) => q.net).filter((n) => /VBUS/i.test(base(n))))) if (!amps.has(n)) amps.set(n, { a: 3, fuse: j, why: `the 3 A a USB PD charger gives ${s.ref} (${s.value})` });
    }
  }
  for (const f of b.parts.filter((p) => /^(F|FU|PTC|PF)\d/i.test(p.ref) && p.pads.filter((q) => q.net).length >= 2)) {
    const a = fuseAmps(f);
    if (a === null) continue;
    for (const q of f.pads) if (q.net && (!amps.has(q.net) || amps.get(q.net)!.a < a)) amps.set(q.net, { a, fuse: f });
  }
  for (const [net, { a, fuse, why }] of amps) {
    if (b.zones.some((z) => z.net === net)) continue;
    const all = b.tracks.filter((t) => t.net === net);
    const rise = (t: Track) => ipcRise(a, t.w, cu(t.layer));
    const hot = all.filter((t) => Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y) >= 2 && rise(t) > 20).sort((x, y) => rise(y) - rise(x));
    if (!hot.length) continue;
    // Only a trace the current has to cross: one that cuts the fuse off from every part that sources or
    // sinks power on the net (a connector, chip, regulator, relay, transistor, inductor, diode). A branch to
    // an LED, a divider or a test point carries next to nothing, and which of two loads draws what is unknown.
    const heavy = b.parts.filter((p) => p !== fuse && /^(J|P|CN|CON|USB|K|PS|U|IC|Q|L|T|SW|BT|D|CR|VR|F)\d/i.test(p.ref) && !/LED/i.test(`${p.value} ${p.lib}`)).flatMap((p) => p.pads.filter((q) => q.net === net));
    const start = fuse.pads.filter((q) => q.net === net);
    const t = hot.find((x) => cuts(b, all, x, start, heavy));
    if (!t) continue;
    const dT = rise(t);
    const need = ipcWidth(a, cu(t.layer), 10);
    const oz = cu(t.layer) / 0.035;
    const f: Finding = {
      rule: 'current', severity: dT > 60 ? 'fail' : 'warn',
      title: why ? `${base(net)}: ${t.w} mm trace for ${fmt(a)} of USB PD` : `${base(net)}: ${t.w} mm trace for the ${fmt(a)} ${fuse.ref} lets through`,
      detail: `${base(net)} ${why ? `carries ${why}, from ${fuse.ref},` : `is on fuse ${fuse.ref} (${fuse.value}), which carries ${fmt(a)} for as long as you like,`} and runs ${t.w} mm wide on ${t.layer} (${oz >= 0.95 && oz <= 1.05 ? '1 oz' : `${(cu(t.layer) * 1e3).toFixed(0)} µm`} copper). At ${fmt(a)} that trace runs ${dT > 100 ? 'over 100' : `about ${Math.round(dT)}`} °C above the board (IPC-2221)${dT > 60 ? `, enough to lift it or brown the board${why ? '' : ' before the fuse opens'}` : ''}. For a 10 °C rise make it ${need.toFixed(2)} mm, or pour it.`,
      nets: [net], at: { x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 },
    };
    const key = `${base(net).replace(/\d+/g, '#')}|${why ?? fuse.value}|${a}|${t.w}|${f.severity}`;
    rows.set(key, [...(rows.get(key) ?? []), { f, net, fuse: fuse.ref }]);
  }
  const byNum = (x: string, y: string) => x.localeCompare(y, undefined, { numeric: true });
  for (const row of rows.values()) {
    if (row.length < 3) { out.push(...row.map((r) => r.f)); continue; }
    const nets = row.map((r) => base(r.net)).sort(byNum), fuses = [...new Set(row.map((r) => r.fuse))].sort(byNum);
    const { f, net, fuse } = row[0], to = (xs: string[]) => (xs.length > 1 ? `${xs[0]} to ${xs[xs.length - 1]}` : xs[0]);
    const title = f.title.slice(base(net).length).replace(' mm trace ', ' mm traces ').replace(`${fuse} lets`, `${to(fuses)} ${fuses.length > 1 ? 'let' : 'lets'}`);
    out.push({ ...f, title: `${to(nets)}${title}`, detail: `${row.length} nets alike: ${nets.join(', ')}. ${f.detail}`, nets: row.map((r) => r.net) });
  }
  return out;
}

const fmt = (a: number) => (a < 1 ? `${Math.round(a * 1000)} mA` : `${+a.toFixed(2)} A`);

/**
 * Whether taking track x out of the net's copper leaves the fuse's pads joined to none of the heavy pads
 * (they were joined with it in). Tracks join at shared or touching ends, through vias, and at pads.
 */
function cuts(b: Board, tracks: Track[], x: Track, start: Pad[], heavy: Pad[]): boolean {
  if (!heavy.length) return false;
  const reach = (ts: Track[]) => {
    const touch = (p: Pt, t: Track) => segPt(p, t.a, t.b) <= t.w / 2 + 0.01;
    const onPad = (p: Pt, q: Pad) => Math.abs(p.x - q.at.x) <= Math.max(q.w, q.h) / 2 + 0.01 && Math.abs(p.y - q.at.y) <= Math.max(q.w, q.h) / 2 + 0.01;
    const seen = new Set<Track>(), pads = new Set<Pad>(start), queue: Track[] = [];
    const visit = (t: Track) => { if (!seen.has(t)) { seen.add(t); queue.push(t); } };
    for (const t of ts) if (start.some((q) => onPad(t.a, q) || onPad(t.b, q))) visit(t);
    const vias = b.vias.filter((v) => v.net === start[0].net);
    while (queue.length) {
      const t = queue.pop()!;
      for (const p of [t.a, t.b]) {
        const via = vias.some((v) => Math.hypot(v.at.x - p.x, v.at.y - p.y) <= v.size / 2 + 0.01);
        for (const u of ts) if (!seen.has(u) && (u.layer === t.layer || via) && (touch(p, u) || touch(u.a, t) || touch(u.b, t))) visit(u);
        for (const q of heavy) if (onPad(p, q)) pads.add(q);
        // Through a pad of a passive part (a jumper, a sense resistor) the copper carries on: any other part's pad on the net.
        for (const part of b.parts) for (const q of part.pads) if (q.net === start[0].net && onPad(p, q)) for (const u of ts) if (!seen.has(u) && (onPad(u.a, q) || onPad(u.b, q))) visit(u);
      }
    }
    return heavy.some((q) => pads.has(q));
  };
  return reach(tracks) && !reach(tracks.filter((t) => t !== x));
}

function segPt(c: Pt, s: Pt, e: Pt): number {
  const dx = e.x - s.x, dy = e.y - s.y, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((c.x - s.x) * dx + (c.y - s.y) * dy) / l)) : 0;
  return Math.hypot(c.x - s.x - t * dx, c.y - s.y - t * dy);
}
