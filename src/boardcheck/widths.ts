// Traces thinner than the board asks of them, which DRC passes: KiCad's netclass track width is the
// width it routes with, not a minimum, so a stretch drawn thin by hand (or left from an earlier route)
// raises no error. Two ways the board says how wide a net should be:
//
// 1. Its netclass (.kicad_pro): a supply in a class wider than the default class and 0.4 mm or more (a
//    "Power" or "+24V Bus" class, 1 mm) with a stretch at half that or less, and 0.3 mm or less. Only nets
//    named as supplies (+24V, VBUS, VMOT): signals put in a wide class are routed thin on purpose.
// 2. The rest of the same supply: a power net routed 0.4 mm or wider for most of its length, with a stretch
//    at half that or less in series between where the power comes in (a connector, a regulator, a fuse, a
//    battery) and what it feeds. All the current goes through that stretch: it runs hottest and drops the
//    most, whatever the rail was sized for.
//
// Neck-downs into fine-pitch pads (under 2 mm long, ending on a pad narrower than the class width) and
// traces under a BGA, where every route necks to pass between the balls, are left alone. Both rules only
// count a thin stretch in series before a part that draws real current: the net's pours, vias and other
// traces are joined into one copper graph, so a stretch with a pour or a wider route beside it passes.
import type { Board, Pad, Pt, Track } from './board';
import { base } from './intent';
import { bgaFields, isPower, GND, type Finding } from './rules';
import type { Intent } from './intent';
import { inPolyFast } from './board';
import { railVolts } from './ratings';

export interface NetWidth { cls: string; w?: number; dp?: number; gap?: number }
export interface NetWidths { def?: number; nets: Map<string, NetWidth> }

const wild = (p: string) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');

/** Each net's netclass and its track and pair widths, from the .kicad_pro (KiCad 6 net lists, 7+ patterns and assignments). */
export function netclassWidths(pro: string, nets: string[]): NetWidths {
  const out: NetWidths = { nets: new Map() };
  type Cls = { name?: string; nets?: string[]; track_width?: number; diff_pair_width?: number; diff_pair_gap?: number };
  let j: { net_settings?: { classes?: Cls[]; netclass_patterns?: { netclass: string; pattern: string }[]; netclass_assignments?: Record<string, string | string[]> | null } };
  try { j = JSON.parse(pro); } catch { return out; }
  const ns = j?.net_settings ?? {};
  const classes = new Map((ns.classes ?? []).filter((c) => c.name).map((c) => [c.name!, c]));
  out.def = classes.get('Default')?.track_width;
  const set = (net: string, name: string) => {
    const c = classes.get(name);
    if (!c || name === 'Default' || out.nets.has(net)) return;
    out.nets.set(net, { cls: name, w: c.track_width || undefined, dp: c.diff_pair_width || undefined, gap: c.diff_pair_gap || undefined });
  };
  for (const [net, c] of Object.entries(ns.netclass_assignments ?? {})) set(net, Array.isArray(c) ? c[0] : c);
  for (const c of ns.classes ?? []) for (const net of c.nets ?? []) if (c.name) set(net, c.name);
  const pats = (ns.netclass_patterns ?? []).map((p) => ({ cls: p.netclass, re: wild(p.pattern) }));
  if (pats.length) for (const net of nets) for (const p of pats) if (p.re.test(net)) { set(net, p.cls); break; }
  return out;
}

const len = (t: Track) => Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y);
const onPad = (p: Pt, q: Pad) => Math.abs(p.x - q.at.x) <= Math.max(q.w, q.h) / 2 + 0.01 && Math.abs(p.y - q.at.y) <= Math.max(q.w, q.h) / 2 + 0.01;
/** Supplies by name, beyond the rail names rules.ts knows: USB VBUS, motor and battery supplies. */
const SUPPLY = /(^|_)(VBUS|VMOT|VMOTOR|VM|VBATT?|BATT?\+?|VIN|VSYS|VPWR|PWR_?IN|V_?IN|VSUPPLY|VDC|DC_?IN)(_[A-Z0-9]+)?$|^\+?\d+V\d*[_ ]?(BUS|IN|PWR|SYS|MAIN)?$/i;
/** Where power comes into a net: a connector, a regulator's output or a switch node, a fuse, a battery, a power FET. */
/** Parts that draw amps: converters and regulators, motor and LED drivers, radios and modems, FPGAs and SoCs. */
const HEAVY = /DRV8|TMC2|TMC5|A49[0-9]{2}|L298|L6[0-9]{3}|BTS|VNH|TB6|MP[0-9]{4}|TPS5|TPS6|LM25|LM26|LMR|AP6[0-9]|SY8|MT36|XL[0-9]{4}|AMS1117|LM1117|LD1117|NCP1117|AP2112|LM78|LM317|WROOM|WROVER|ESP32|SIM[0-9]|BG9|EC2[05]|SARA|QUECTEL|MODEM|IC[E4]40|ECP5|XC7|CYCLONE|JETSON|CM[45]|FUSB|CH224|STUSB|AUDIO|PAM8|TPA[0-9]|MAX983|MCP738|EG3|IR21|IRS2|FAN73|UCC27|UCC21|LM510|MIC44|TC44|TP40[56]|BQ2[45]|LTC40|IP53|CN30|ETA60/i;
/** Linear and switching regulators by part number, for boards without pin names. */
const REGULATOR = /AMS1117|LM1117|LD1117|NCP1117|AZ1117|AP2112|AP21\d\d|XC62\d\d|MIC5\d{3}|MIC39\d{3}|RT90\d\d|LP59\d\d|LP29\d\d|TLV7\d|TPS7\d|MCP17\d\d|HT7[35]\d\d|ME62\d\d|SPX\d{4}|LM78|L78|LM317|NCP1\d\d|LDL\d|LDO/i;
const SOURCE_REF = /^(J|P|CN|CON|USB|BT|F|FU|PTC|PS)\d/i;
const SOURCE_PIN = /^(V?OUT\d?|VO|SW\d?|LX\d?|PH|VBUS|VSYS|BAT|D)$/i;
/** Parts that draw from a net: chips, connectors, relays, inductors, transistors, diodes, regulators. */
const LOAD_REF = /^(J|P|CN|CON|USB|K|PS|U|IC|Q|L|T|D|CR|VR|M|MOD|A)\d/i;

const ohmsPerMm = (w: number, t: number) => 1.72e-5 / (w * t); // copper at 20 °C, ρ in Ω·mm
const mV = (v: number) => (v < 1 ? `${(v * 1000).toFixed(0)} mV` : `${v.toFixed(2)} V`);

export function traceWidths(b: Board, intent: Intent, widths?: NetWidths): Finding[] {
  const out: Finding[] = [];
  const fields = bgaFields(b);
  const inBga = (p: Pt) => fields.some((f) => p.x >= f.x0 && p.x <= f.x1 && p.y >= f.y0 && p.y <= f.y1);
  const cu = (layer: string) => (b.stackup.find((l) => l.kind === 'copper' && l.name === layer)?.t ?? 35e-6) * 1e3;
  const pads = new Map<string, Pad[]>();
  for (const p of b.parts) for (const q of p.pads) if (q.net) pads.set(q.net, [...(pads.get(q.net) ?? []), q]);
  const pairNets = new Set(intent.pairs.flatMap((p) => [p.p, p.n]));
  /** A neck-down into a pad smaller than the width asked: short, and ending on such a pad. */
  const neckDown = (t: Track, w: number) => len(t) < 2 && (pads.get(t.net) ?? []).some((q) => Math.min(q.w, q.h) < w * 1.05 && (onPad(t.a, q) || onPad(t.b, q)));
  const byNet = new Map<string, Track[]>();
  for (const t of b.tracks) byNet.set(t.net, [...(byNet.get(t.net) ?? []), t]);
  const done = new Set<string>();
  /** The thin tracks in series between where the net's power comes in and a part that draws real current. */
  const inSeries = (net: string, ts: Track[], thin: Track[]): Track[] => {
    const ps = pads.get(net) ?? [];
    const part = new Map(b.parts.flatMap((p) => p.pads.map((q) => [q, p] as const)));
    const pin = (q: Pad) => (q.fn ?? '').toUpperCase().replace(/_\d+$/, '');
    // Where the power comes in: a connector, battery or fuse; a regulator's output only when none is on the net.
    // What makes the rail on this board comes first: a regulator's output pin, a buck's inductor, a
    // regulator without pin names whose other supply net is higher (its output is this one), or a 0 Ω link
    // from a regulator's output. A connector on a rail made here is one of its loads (a header carrying 3V3 out).
    const v = railVolts(net);
    const regOut = (q: Pad) => { const p = part.get(q); if (!p || !/^(U|IC|VR|PS)\d/i.test(q.ref)) return false;
      if (SOURCE_PIN.test(pin(q)) && !/^D$/.test(pin(q))) return true;
      if (q.fn || v === null || !REGULATOR.test(p.value)) return false;
      return p.pads.some((x) => x.net && x.net !== net && !GND.test(base(x.net)) && (railVolts(x.net) ?? Infinity) > v); };
    const inductor = (q: Pad) => { const p = part.get(q); return !!p && /^L\d/.test(q.ref) && p.pads.length === 2 && p.pads.some((x) => x.net && x.net !== net && !GND.test(base(x.net))); };
    const link = (q: Pad) => { const p = part.get(q); if (!p || p.pads.length !== 2 || !/^R\d/.test(q.ref) || !/^0(R|Ω|\s*OHM)?$/i.test(p.value.trim())) return false;
      const o = p.pads.find((x) => x.net !== net)?.net; return !!o && (pads.get(o) ?? []).some((x) => x !== q && regOut(x)); };
    const made = ps.filter((q) => regOut(q) || inductor(q) || link(q));
    const outside = ps.filter((q) => SOURCE_REF.test(q.ref));
    const sources = made.length ? [...made, ...outside.filter((q) => /^(F|FU|PTC|BT)\d/i.test(q.ref))] : outside.length ? outside : ps.filter((q) => SOURCE_PIN.test(pin(q)));
    const loads = ps.filter((q) => LOAD_REF.test(q.ref) && !/LED/i.test(`${part.get(q)?.value} ${part.get(q)?.lib}`));
    if (!sources.length || loads.length < 2) return [];
    const g = copperGraph(b, net, ts, ps);
    const before = g.reach(sources, null);
    // In series: taking the stretch out leaves a load cut off from every source it reached.
    // ...and one that draws real current: a regulator or converter, a motor driver or power transistor, a
    // relay, an inductor, a radio module, or a connector (what it feeds is off the board). A logic chip's
    // supply pin, pull-ups and LEDs draw milliamps, where a thin trace is fine.
    const heavy = (q: Pad) => { const p = part.get(q); if (!p) return false; const id = `${p.value} ${p.lib}`;
      // A diode in series with the supply (reverse protection, OR-ing) passes everything after it.
      if (/^(D|CR)\d/i.test(q.ref) && p.pads.length === 2 && !/LED|TVS|ESD|ZENER/i.test(id)) { const o = p.pads.find((x) => x.net !== net)?.net; return !!o && !GND.test(base(o)) && (isPower(base(o)) || SUPPLY.test(base(o)) || (pads.get(o) ?? []).some((x) => /^(U|IC|VR|J|L|Q|K)\d/i.test(x.ref))); }
      return /^(J|P|CN|CON|USB|K|L|Q|M|MOD|PS)\d/i.test(q.ref) || HEAVY.test(id) || /^(P?VIN\d?|VI|IN|PVDD|VM|VMOT|VBB|VS|VCC_?RF|VBAT)$/.test(pin(q)) && /^(U|IC|VR)\d/i.test(q.ref); };
    return thin.filter((t) => { const after = g.reach(sources, t); return loads.some((q) => before.has(q) && !after.has(q) && heavy(q) && !sources.some((s) => s.ref === q.ref)); });
  };

  // 1. Against the netclass.
  for (const [net, nw] of widths?.nets ?? []) {
    const ts = byNet.get(net);
    if (!ts?.length) continue;
    // Pairs are judged by their impedance: a stripline pair is narrower than the class's outer-layer width by design.
    // Signals in a wide class (a "supply" class catching a whole sheet's nets, or a DVDD in a 1.4 mm class) are
    // often routed at signal widths on purpose: only a net named as a supply is held to it.
    if (pairNets.has(net)) continue;
    const want = nw.w;
    if (!want || want < 0.4 || (widths?.def && want <= widths.def + 0.005)) continue;
    if (!(isPower(base(net)) || SUPPLY.test(base(net)))) continue;
    const thin = inSeries(net, ts, ts.filter((t) => t.w <= want * 0.5 && t.w <= 0.3 && len(t) >= 0.5 && !neckDown(t, want) && !inBga(t.a) && !inBga(t.b)));
    const L = thin.reduce((s, t) => s + len(t), 0);
    if (L < 1.5) continue;
    const t = thin.reduce((m, x) => (len(x) > len(m) ? x : m));
    const wMin = Math.min(...thin.map((x) => x.w));
    done.add(net);
    const pair = false, power = true;
    out.push({
      rule: 'width', severity: 'warn',
      title: `${base(net)}: ${L.toFixed(1)} mm at ${wMin} mm, its netclass asks ${want} mm`,
      detail: `${base(net)} is in the ${nw.cls} netclass, ${pair ? `routed as a pair at ${want} mm` : `${want} mm wide`}, but ${thin.length === 1 ? 'one stretch runs' : `${thin.length} stretches run`} narrower: ${L.toFixed(1)} mm in all, down to ${wMin} mm on ${t.layer}. KiCad routes with the netclass width but does not hold traces to it, so DRC passes this. ${power ? `All the net's current crosses the thin stretch: at ${wMin} mm it has ${Math.round((wMin / want) * 100)}% of the copper the class gives, runs hottest and drops ${mV(ohmsPerMm(wMin, cu(t.layer)) * L)} per amp.` : `A pair this much narrower than its class sits well off the impedance the class is set for.`} Widen it to ${want} mm (select it, press U to take the whole route, then Edit Track & Via Properties).`,
      nets: [net], at: { x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }, layer: t.layer,
    });
  }

  // 2. Against the rest of the same supply.
  for (const [net, ts] of byNet) {
    if (done.has(net) || pairNets.has(net)) continue;
    const n = base(net);
    if (!(isPower(n) || SUPPLY.test(n))) continue;
    const long = ts.filter((t) => len(t) >= 0.5);
    const total = long.reduce((s, t) => s + len(t), 0);
    if (total < 5) continue;
    // The width the supply is routed at: the length-weighted 70th percentile, so a long thin stretch
    // does not drag it down.
    const sorted = long.slice().sort((x, y) => x.w - y.w);
    let acc = 0, main = sorted[sorted.length - 1].w;
    for (const t of sorted) { acc += len(t); if (acc >= total * 0.7) { main = t.w; break; } }
    if (main < 0.4) continue;
    const thin = ts.filter((t) => t.w <= main * 0.4 && t.w <= 0.25 && len(t) >= 1 && !neckDown(t, main) && !inBga(t.a) && !inBga(t.b));
    if (!thin.length) continue;
    const series = inSeries(net, ts, thin);
    if (!series.length) continue;
    const L = series.reduce((s, t) => s + len(t), 0);
    // Under 3 mm, a neck drops a few milliohms: a pinch past a pad or a via, not a bottleneck.
    if (L < 3) continue;
    const t = series.reduce((m, x) => (len(x) > len(m) ? x : m));
    const drop = ohmsPerMm(t.w, cu(t.layer)) * L;
    out.push({
      rule: 'width', severity: 'warn',
      title: `${n}: ${L.toFixed(1)} mm at ${t.w} mm in a ${main} mm supply`,
      detail: `${n} is routed ${main} mm wide for most of its length, but ${series.length === 1 ? 'a stretch' : `${series.length} stretches`} of ${L.toFixed(1)} mm on ${t.layer} run${series.length === 1 ? 's' : ''} at ${t.w} mm, in series between where its power comes in and what it feeds (no pour or wider trace runs beside it). Every amp the rail carries crosses it: ${Math.round((t.w / main) * 100)}% of the copper of the rest, it runs hottest and drops ${mV(drop)} per amp. Widen it to ${main} mm, or check that the rail carries little current.`,
      nets: [net], at: { x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }, layer: t.layer,
    });
  }
  // 3. A neck between wide runs: a stretch at 0.25 mm or less whose copper on both sides is routed at 2.5 times
  // its width or more (and 0.38 mm or more), with nothing else joining the two sides. Whatever the rest of the
  // rail is routed at, everything that flows from one wide run to the other crosses it: a designer who drew the
  // supply wide on both sides meant it to carry current.
  const flagged = new Set(out.map((f) => f.nets[0]));
  for (const [net, ts] of byNet) {
    if (flagged.has(net) || pairNets.has(net)) continue;
    const n = base(net);
    if (!(isPower(n) || SUPPLY.test(n))) continue;
    const isThin = (t: Track) => t.w <= 0.25 && !inBga(t.a) && !inBga(t.b);
    if (!ts.some((t) => isThin(t)) || !ts.some((t) => t.w >= 0.38)) continue;
    const g = copperGraph(b, net, ts, pads.get(net) ?? []);
    const seen = new Set<Track>();
    let best: { run: Track[]; L: number; w: number; W: number } | null = null;
    for (const t0 of ts) {
      if (seen.has(t0) || !isThin(t0)) continue;
      const run = g.run(t0, isThin);
      run.forEach((t) => seen.add(t));
      const w = Math.max(...run.map((t) => t.w)), L = run.reduce((a, t) => a + len(t), 0);
      if (L < 3) continue;
      const wide = g.around(run).filter((t) => t.w >= Math.max(0.38, 2.5 * w));
      if (wide.length < 2) continue;
      const comp = g.split(run);
      const sides = new Set(wide.map((t) => comp(t)));
      if (sides.size < 2) continue;
      const W = Math.min(...[...sides].map((c) => Math.max(...wide.filter((t) => comp(t) === c).map((t) => t.w))));
      if (!best || L > best.L) best = { run, L, w, W };
    }
    if (!best) continue;
    const t = best.run.reduce((m, x) => (len(x) > len(m) ? x : m));
    out.push({
      rule: 'width', severity: 'warn',
      title: `${n}: ${best.L.toFixed(1)} mm at ${best.w} mm between ${best.W} mm runs`,
      detail: `${n} is routed ${best.W} mm wide or more on both sides of a ${best.L.toFixed(1)} mm stretch at ${best.w} mm on ${t.layer}, and nothing else joins the two sides (no pour, no other route). Everything that flows from one wide run to the other crosses the thin stretch: ${Math.round((best.w / best.W) * 100)}% of their copper, it runs hottest and drops ${mV(ohmsPerMm(best.w, cu(t.layer)) * best.L)} per amp. Widen it to match the runs either side, or check that the rail carries little current there.`,
      nets: [net], at: { x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }, layer: t.layer,
    });
  }
  // 4. A pair routed much narrower than the designer routes its like, at the same pitch: the other pairs of its
  // netclass (or, with no netclass, of its interface) on the same layer, or on an outer layer its netclass's pair
  // width and gap. Same pitch, half the width: the traces were thinned, not the pair redesigned (a different
  // gap or a coplanar pair changes both). It sits far off the impedance the others were built for, whatever the
  // stackup. Full-speed USB is left out: its impedance hardly matters.
  const lw = (vals: [number, number][]) => { const s = vals.slice().sort((x, y) => x[0] - y[0]), tot = s.reduce((a, v) => a + v[1], 0); let acc = 0; for (const v of s) { acc += v[1]; if (acc >= tot / 2) return v[0]; } return 0; };
  const pairTracks = (pr: { p: string; n: string }, layer: string) => [...(byNet.get(pr.p) ?? []), ...(byNet.get(pr.n) ?? [])].filter((t) => t.layer === layer && len(t) >= 0.5 && !inBga(t.a) && !inBga(t.b) && !neckDown(t, 0.08));
  /** Centre-to-centre spacing of a pair on a layer: each P track's middle to the nearest N track, length-weighted. */
  const pitch = (pr: { p: string; n: string }, layer: string) => {
    const ns = (byNet.get(pr.n) ?? []).filter((t) => t.layer === layer);
    const v = (byNet.get(pr.p) ?? []).filter((t) => t.layer === layer && len(t) >= 0.5).map((t) => { const m = { x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }; return [Math.min(...ns.map((u) => segPt(m, u.a, u.b))), len(t)] as [number, number]; }).filter((x) => x[0] < 2);
    return v.length ? lw(v) : 0;
  };
  const clsOf = (pr: { p: string }) => widths?.nets.get(pr.p)?.cls;
  for (const pr of intent.pairs) {
    if (pr.role.kind === 'usb2' && pr.role.rate < 100e6 && !pr.role.netclass) continue;
    const layers = new Set([...(byNet.get(pr.p) ?? []), ...(byNet.get(pr.n) ?? [])].map((t) => t.layer));
    for (const layer of layers) {
      const mine = pairTracks(pr, layer);
      const L = mine.reduce((a, t) => a + len(t), 0) / 2;
      if (L < 3) continue;
      const w = lw(mine.map((t) => [t.w, len(t)])), pt = pitch(pr, layer);
      if (!pt) continue;
      const cls = clsOf(pr);
      const like = intent.pairs.filter((x) => x !== pr && (cls ? clsOf(x) === cls : !clsOf(x) && x.role.kind === pr.role.kind));
      // Pairs routed alike: same pitch (within 15%). Their width is the designer's for this pitch and layer.
      const alike = like.map((x) => ({ x, ts: pairTracks(x, layer), pt: pitch(x, layer) })).filter((o) => o.ts.length && o.pt && Math.abs(o.pt - pt) <= 0.15 * pt);
      let ref = 0, src = '';
      if (alike.reduce((a, o) => a + o.ts.reduce((s, t) => s + len(t), 0), 0) / 2 >= 5) {
        ref = lw(alike.flatMap((o) => o.ts.map((t) => [t.w, len(t)] as [number, number])));
        src = `${cls ? `the other pairs of its ${cls} netclass` : `the other ${pr.role.label} pairs`} on ${layer}, at the same pitch, are routed at`;
      }
      const nw = cls ? widths?.nets.get(pr.p) : undefined;
      if (!ref && nw?.dp && nw.gap && /^[FB]\.Cu$/.test(layer) && Math.abs(nw.dp + nw.gap - pt) <= 0.15 * pt) { ref = nw.dp; src = `its ${cls} netclass asks, at the same pitch,`; }
      if (!ref || w > ref * 0.6) continue;
      const t = mine.reduce((m, x) => (len(x) > len(m) ? x : m));
      out.push({
        rule: 'width', severity: 'warn',
        title: `${pr.name} on ${layer}: ${w} mm traces, ${ref} mm on its like`,
        detail: `${pr.name} runs ${L.toFixed(1)} mm on ${layer} at ${w} mm with its halves ${pt.toFixed(3)} mm apart centre to centre, while ${src} ${ref} mm. Same spacing, a fraction of the width: the traces were thinned, and the pair sits far above the impedance the others were built for (DRC does not hold traces to the netclass width). Route it at ${ref} mm like the others, or check its impedance if it differs on purpose.`,
        nets: [pr.p, pr.n], at: { x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }, layer,
      });
      break;
    }
  }
  return out;
}

const segPt = (c: Pt, a: Pt, e: Pt) => {
  const dx = e.x - a.x, dy = e.y - a.y, l = dx * dx + dy * dy;
  const k = l ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / l)) : 0;
  return Math.hypot(c.x - a.x - k * dx, c.y - a.y - k * dy);
};
const padOn = (q: Pad, layer: string) => q.layers.some((l) => l === layer || l === '*.Cu' || (l === 'F&B.Cu' && /^[FB]\.Cu$/.test(layer)));

/**
 * One net's copper as a graph: tracks, vias, pads and its filled pours, joined where they touch. reach()
 * gives the pads joined to the start pads, with one track taken out.
 */
function copperGraph(b: Board, net: string, ts: Track[], ps: Pad[]) {
  type Node = { kind: 't'; t: Track } | { kind: 'v'; at: Pt; r: number } | { kind: 'p'; q: Pad } | { kind: 'z'; layer: string; poly: Pt[] };
  const nodes: Node[] = [
    ...ts.map((t) => ({ kind: 't' as const, t })),
    ...b.vias.filter((v) => v.net === net).map((v) => ({ kind: 'v' as const, at: v.at, r: v.size / 2 })),
    ...ps.map((q) => ({ kind: 'p' as const, q })),
    ...b.zones.filter((z) => z.net === net).flatMap((z) => z.polys.map((poly) => ({ kind: 'z' as const, layer: z.layer, poly }))),
  ];
  const inPad = (p: Pt, q: Pad) => Math.abs(p.x - q.at.x) <= Math.max(q.w, q.h) / 2 + 0.01 && Math.abs(p.y - q.at.y) <= Math.max(q.w, q.h) / 2 + 0.01;
  const touch = (x: Node, y: Node): boolean => {
    if (x.kind === 't' && y.kind === 't') return x.t.layer === y.t.layer && (segPt(x.t.a, y.t.a, y.t.b) <= y.t.w / 2 + 0.01 || segPt(x.t.b, y.t.a, y.t.b) <= y.t.w / 2 + 0.01 || segPt(y.t.a, x.t.a, x.t.b) <= x.t.w / 2 + 0.01 || segPt(y.t.b, x.t.a, x.t.b) <= x.t.w / 2 + 0.01);
    if (x.kind === 't' && y.kind === 'v') return segPt(y.at, x.t.a, x.t.b) <= y.r + x.t.w / 2;
    if (x.kind === 't' && y.kind === 'p') return padOn(y.q, x.t.layer) && (inPad(x.t.a, y.q) || inPad(x.t.b, y.q) || segPt(y.q.at, x.t.a, x.t.b) <= x.t.w / 2);
    if (x.kind === 't' && y.kind === 'z') return x.t.layer === y.layer && (inPolyFast(x.t.a, y.poly) || inPolyFast(x.t.b, y.poly));
    if (x.kind === 'v' && y.kind === 'p') return inPad(x.at, y.q);
    if (x.kind === 'v' && y.kind === 'z') return inPolyFast(x.at, y.poly);
    if (x.kind === 'p' && y.kind === 'z') return padOn(x.q, y.layer) && inPolyFast(x.q.at, y.poly);
    if (x.kind === 'v' && y.kind === 'v') return Math.hypot(x.at.x - y.at.x, x.at.y - y.at.y) <= x.r + y.r;
    if (x.kind === 'p' && y.kind === 'p') return false;
    if (x.kind === 'z' && y.kind === 'z') return false;
    return touch(y, x);
  };
  const adj: number[][] = nodes.map(() => []);
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) if (touch(nodes[i], nodes[j])) { adj[i].push(j); adj[j].push(i); }
  const tIdx = new Map<Track, number>();
  nodes.forEach((n, i) => { if (n.kind === 't') tIdx.set(n.t, i); });
  return {
    /** The tracks joined to t, on its layer or through vias, that pass the test: one stretch of route. */
    run(t: Track, ok: (t: Track) => boolean): Track[] {
      const out: Track[] = [], seen = new Set<number>([tIdx.get(t)!]), stack = [tIdx.get(t)!];
      while (stack.length) {
        const i = stack.pop()!, n = nodes[i];
        if (n.kind === 't') out.push(n.t);
        for (const j of adj[i]) { const m = nodes[j]; if (seen.has(j) || !((m.kind === 't' && ok(m.t)) || m.kind === 'v')) continue; seen.add(j); stack.push(j); }
      }
      return out;
    },
    /** The tracks that touch a run (directly or through one of its vias) and are not in it. */
    around(run: Track[]): Track[] {
      const inRun = new Set(run.map((t) => tIdx.get(t)!)), out = new Set<Track>();
      const step = (i: number, depth: number) => { for (const j of adj[i]) { const m = nodes[j]; if (inRun.has(j)) continue; if (m.kind === 't') out.add(m.t); else if (m.kind === 'v' && depth < 1) step(j, depth + 1); } };
      for (const i of inRun) step(i, 0);
      return [...out];
    },
    /** The copper split by taking a run out: which piece each track is in. */
    split(run: Track[]): (t: Track) => number {
      const cut = new Set(run.map((t) => tIdx.get(t)!)), id = new Array<number>(nodes.length).fill(-1);
      let c = 0;
      for (let s = 0; s < nodes.length; s++) {
        if (id[s] >= 0 || cut.has(s)) continue;
        const stack = [s]; id[s] = c;
        while (stack.length) { const i = stack.pop()!; for (const j of adj[i]) if (id[j] < 0 && !cut.has(j)) { id[j] = c; stack.push(j); } }
        c++;
      }
      return (t: Track) => id[tIdx.get(t)!];
    },
    reach(start: Pad[], without: Track | null): Set<Pad> {
      const seen = new Set<number>(), out = new Set<Pad>();
      const stack = nodes.flatMap((n, i) => (n.kind === 'p' && start.includes(n.q) ? [i] : []));
      stack.forEach((i) => seen.add(i));
      while (stack.length) {
        const i = stack.pop()!, n = nodes[i];
        if (n.kind === 'p') out.add(n.q);
        // Through a pad the copper carries on to the part's other pads on the net only by the copper itself.
        for (const j of adj[i]) { const m = nodes[j]; if (seen.has(j) || (m.kind === 't' && m.t === without)) continue; seen.add(j); stack.push(j); }
      }
      return out;
    },
  };
}
