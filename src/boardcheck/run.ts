// Reading a board and running Board check on it, the same way in the browser (worker.ts) and on the
// command line (cli/impedora.ts): read the .kicad_pcb, take netclass targets from the .kicad_pro if there
// is one, guess the fast nets, run every rule, and give each finding a place on the board.
import { applyPins, type SchFile } from './pins';
import { namePins } from './pinnames';
import { readBoard, fabStackups, type Board } from './board';
import { guessIntent, netclassTargets, withNetclasses, type Intent } from './intent';
import { boardLayers, checkBoard, GND, isPower, type Finding } from './rules';
import { gnd, supply } from './pinouts';
import { keyAll } from './ignore';
import { netclassWidths } from './widths';
import { farads, ohms } from './design';
import { copiesNote, copiesOf, intentOf, onCopies } from './panels';

export interface Summary { stackupName?: string; stackupFrom?: Board['stackupFrom']; fabs?: string[]; netclasses: number; copper: string[]; planeNet: Record<string, string>; thickness: number; nets: number; tracks: number; vias: number; parts: number; warnings: string[] }

/**
 * A board straight from Update PCB from Schematic: no tracks or vias yet, and no outline or most parts
 * outside it (KiCad drops new footprints in a cluster beside the board). Distances between parts mean
 * nothing until they are placed.
 */
function unplaced(b: Board): Board['unplaced'] {
  if (b.tracks.length || b.vias.length || !b.parts.length) return undefined;
  if (!b.edges?.length) return 'no outline';
  const o = b.outline;
  const inside = b.parts.filter((p) => p.at.x >= o.x0 && p.at.x <= o.x1 && p.at.y >= o.y0 && p.at.y <= o.y1).length;
  return inside < b.parts.length / 2 ? 'outside the outline' : undefined;
}
/** The rules whose findings with a distance in the title measure placement: decoupling, crystals, regulators, ESD, thermal vias, antennas. */
const PLACEMENT = new Set(['decoupling', 'clocks', 'power', 'esd', 'thermal', 'antenna']);

const proReadable = (pro: string) => { try { return typeof JSON.parse(pro) === 'object'; } catch { return false; } };

/** Read a board (and its project file, for netclass targets) and guess which nets are fast. */
export function loadBoard(text: string, pro?: string, opts: { stackup?: string; schematic?: SchFile[] } = {}): { board: Board; intent: Intent; summary: Summary } {
  const board = readBoard(text, opts);
  // KiCad 5 boards carry no pin names; the schematic next to the board has them.
  const named = opts.schematic?.length ? applyPins(board, opts.schematic) : 0;
  const nameless = () => board.parts.filter((p) => p.pads.length > 2 && !p.pads.some((q) => q.fn !== undefined || q.type !== undefined)).length;
  const bare = nameless();
  // Where there is no schematic, KiCad's library and the net names still give many of them.
  namePins(board);
  const worked = bare - nameless();
  const chips = board.parts.filter((p) => p.pads.length > 2).length;
  if (chips && bare > chips / 2) board.warnings.push(named ? `Pin names were read from the schematic for ${named} parts; ${bare - worked} parts with more than two pins still have none, so checks that need pin names skip them.` : `This board carries no pin names (KiCad 5 boards, and boards some tools write, have none), ${worked ? `so they were worked out for ${worked} of ${bare} parts from KiCad's symbol library and the net names; the checks that need them skip the other parts` : 'so the checks that need them (swapped buses, regulator and crystal parts, flyback diodes...) are skipped'}. Add the schematic (KiCad 5's .sch files with the -cache.lib, or .kicad_sch) or the exported netlist (.net) with the board, or update the board from the schematic in KiCad 6 or later and save it.`);
  if (pro) { board.project = true; board.widths = netclassWidths(pro, board.nets); }
  const { planeNet } = boardLayers(board);
  const targets = pro ? netclassTargets(pro, board.nets) : new Map();
  board.unplaced = unplaced(board);
  if (board.unplaced === 'no outline') board.warnings.splice(0, board.warnings.length, ...board.warnings.filter((w) => !w.startsWith('No board outline')));
  if (board.unplaced) board.warnings.push(`The parts are not placed yet: no tracks, and ${board.unplaced === 'no outline' ? 'no board outline' : 'most parts sit outside the board outline'}. Distance checks (decoupling, crystals, regulators, ESD, thermal vias) are shown as notes until the parts are placed.`);
  if (pro && !proReadable(pro)) board.warnings.push('The project file (.kicad_pro) could not be read, so each pair is checked against the usual target for its interface.');
  const copies = copiesOf(board), note = copiesNote(copies);
  if (note) board.warnings.push(note);
  const guess = guessIntent(board);
  // KiKit's own net names (Board_3-USB_D+) hide what a net is for: read each board by its plain ones.
  for (const c of copies) if (c.board.nets.some((n) => c.panelNet(n) !== n)) {
    namePins(c.board);
    const own = guessIntent(c.board), pairs = own.pairs.map((x) => ({ ...x, p: c.panelNet(x.p), n: c.panelNet(x.n) })), singles = own.singles.map((x) => ({ ...x, net: c.panelNet(x.net) }));
    const nets = new Set(c.board.nets.map(c.panelNet));
    guess.pairs = [...guess.pairs.filter((x) => !nets.has(x.p)), ...pairs];
    guess.singles = [...guess.singles.filter((x) => !nets.has(x.net)), ...singles];
  }
  const intent = withNetclasses(guess, targets);
  const summary: Summary = { stackupName: board.stackupName, stackupFrom: board.stackupFrom, fabs: fabStackups(board.copper.length), netclasses: intent.pairs.filter((p) => p.role.netclass).length, copper: board.copper, planeNet, thickness: board.thickness, nets: board.nets.length, tracks: board.tracks.length, vias: board.vias.length, parts: board.parts.length, warnings: board.warnings };
  return { board, intent, summary };
}

/** A finding with nets but no place gets one: the middle of its nets' longest track, so it can be marked on the board. */
function placed(b: Board, f: Finding): Finding {
  if (f.at || !f.nets.length) return f;
  let best: Board['tracks'][number] | undefined, bl = 0;
  for (const t of b.tracks) if (f.nets.includes(t.net)) { const l = Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y); if (l > bl) { bl = l; best = t; } }
  return best ? { ...f, at: { x: (best.a.x + best.b.x) / 2, y: (best.a.y + best.b.y) / 2 }, layer: f.layer ?? best.layer } : f;
}

/**
 * Placed but not routed yet (no tracks, no vias): every exposed pad lacks its thermal vias because no via
 * exists yet. One note lists them, with the array each needs, instead of a warning per part.
 */
function beforeRouting(b: Board, fs: Finding[]): Finding[] {
  if (b.unplaced || b.tracks.length || b.vias.length) return fs;
  const nat = (a: string, c: string) => a.localeCompare(c, undefined, { numeric: true });
  const vias = fs.filter((f) => f.rule === 'thermal' && f.severity !== 'pass' && /\bvias? under its\b/.test(f.title)).sort((a, c) => nat(a.title, c.title));
  if (vias.length < 2) return fs;
  const want = (f: Finding) => Number(/about (\d+) here/.exec(f.detail)?.[1] ?? 0);
  const value = (f: Finding) => /^\S+ \(([^)]+)\)/.exec(f.detail)?.[1] ?? '';
  const ref = (f: Finding) => f.title.split(':')[0];
  const groups = new Map<string, Finding[]>();
  for (const f of vias) groups.set(`${value(f)}|${want(f)}`, [...(groups.get(`${value(f)}|${want(f)}`) ?? []), f]);
  const lines = [...groups.values()].map((g) => { const v = value(g[0]), w = want(g[0]); return `${g.map(ref).sort(nat).join(', ')}${v ? ` (${v})` : ''}${w ? `: about ${w} each` : ''}`; });
  const note: Finding = {
    rule: 'thermal', severity: 'info',
    title: `Thermal vias: ${vias.length} exposed pads have none yet`,
    detail: `The board is not routed yet (no tracks or vias), so none of these exposed pads has its thermal vias: ${lines.join('; ')}. Plan the arrays before routing, as they take the space under the part: TI's QFN/SON attachment note puts them on a pitch of about 1.0 mm with 0.3 mm drills. Once the board has tracks or vias, each pad is checked on its own.`,
    nets: [], at: vias[0].at, layer: vias[0].layer,
  };
  return [...fs.filter((f) => !vias.includes(f)), note];
}

/**
 * Capacitors and resistors named for their job (C_BULK_24V1, C_OUT_LDO_1, R_EN1, Rusb1, Cboot1) are checked
 * as C and R parts: the rules know parts by their ref letter. Each gets a stand-in ref for the run
 * (C90001), and the findings are given back their own names.
 */
export function plainRefs(b: Board): { board: Board; back: (f: Finding) => Finding } {
  const taken = new Set(b.parts.map((p) => p.ref));
  const names = new Map<string, string>();
  let i = 90000;
  const parts = b.parts.map((p) => {
    if (/^[CR]\d+$/.test(p.ref) || p.pads.filter((q) => q.net).length !== 2 || /BEAD|FERRITE/i.test(p.value) || /Inductor|Ferrite|(^|:)L_/i.test(p.lib ?? '')) return p;
    const kind = /^C(?!N\d|ON|R\d|T\d)[A-Z_]/i.test(p.ref) && farads(p.value) != null ? 'C' : /^R(?!N\d|V\d|L\d|T\d|F\d)[A-Z_]/i.test(p.ref) && ohms(p.value) != null ? 'R' : null;
    if (!kind) return p;
    let ref = `${kind}${++i}`;
    while (taken.has(ref)) ref = `${kind}${++i}`;
    names.set(ref, p.ref);
    return { ...p, ref };
  });
  if (!names.size) return { board: b, back: (f) => f };
  const re = new RegExp(`\\b(${[...names.keys()].join('|')})\\b`, 'g');
  const put = (t: string) => t.replace(re, (m) => names.get(m) ?? m);
  return { board: { ...b, parts }, back: (f) => ({ ...f, title: put(f.title), detail: put(f.detail) }) };
}

/**
 * A ground net with a name no rule knows: "~", or POWER_0 beside POWER_3V3 and POWER_P12. On a board with no
 * net called ground, a net that 0 V names, or that carries three or more pins named GND or VSS and none named
 * for a supply, is checked as GND; findings give it back its own name in their nets.
 */
export function plainGround(b: Board): { board: Board; back: (f: Finding) => Finding } {
  const none = { board: b, back: (f: Finding) => f };
  const last = (n: string) => n.split('/').pop() ?? n;
  if (b.nets.some((n) => GND.test(last(n)))) return none;
  const pins = (n: string) => b.parts.flatMap((p) => p.pads.filter((q) => q.net === n).map((q) => (q.fn ?? '').toUpperCase().replace(/_\d+$/, '')));
  // By its pins only on a board that names no net for ground at all (not GND_PWR and GND_SHIELD, or two isolated grounds).
  const groundNamed = b.nets.some((n) => /GND|VSS|GROUND|EARTH/i.test(last(n)));
  const named = b.nets.filter((n) => last(n) === '~' || /^(POWER|PWR|RAIL)_?0V?$|^(POWER|PWR|SYSTEM|SYS|MAIN|COMMON|CIRCUIT)_?GROUND$/i.test(last(n)) || (!groundNamed && (() => {
    const ps = pins(n);
    return ps.filter((t) => /^(GND|VSS|VSSA|AGND|DGND|PGND|GNDA|EP|EPAD)\d*$/.test(t)).length >= 3 && !ps.some((t) => /^(VCC|VDD|VIN|VBUS|V\+|3V3|5V)/.test(t));
  })()));
  // atopile names a net after any pad on it, ground too ("cathode", "cin-power-lv"). Ground is then known by what
  // sits on it: the busiest net of the board, at one end of most of its capacitors, and not named for a supply
  // (nor by KiCad itself, Net-(J1-Pin_1): on a split supply that is the middle, with a rail below it).
  if (!named.length) {
    const pads = new Map<string, number>(), caps = new Map<string, number>();
    let all = 0;
    for (const p of b.parts) {
      const on = p.pads.map((q) => q.net).filter(Boolean);
      for (const n of on) pads.set(n, (pads.get(n) ?? 0) + 1);
      if (!/^C\d/.test(p.ref) || new Set(on).size !== 2) continue;
      all++;
      for (const n of new Set(on)) caps.set(n, (caps.get(n) ?? 0) + 1);
    }
    const [top, n] = [...pads].reduce((a, z) => (z[1] > a[1] ? z : a), ['', 0]);
    // Or, on an audio board whose capacitors mostly sit in the signal path, the net with four times the pads of any other.
    const next = Math.max(0, ...[...pads].filter(([m]) => m !== top).map(([, k]) => k));
    // Not on a board with a second ground of some size: two grounds stay two.
    const second = [...pads].some(([m, k]) => m !== top && k >= 0.1 * n && /GND|VSS|GROUND|EARTH/i.test(last(m)));
    // Nor when that net is named for a supply: then the ground itself is wired to it, which the pin checks tell.
    const main = n >= 100 && n >= 4 * next && !second && !/^\+|^\d+V|VCC|VDD|VBUS|V?BAT/i.test(last(top)) && (caps.get(top) ?? 0) >= 0.4 * all && pins(top).some((t) => /^(GND|VSS)$/.test(t));
    if (main || (n >= 15 && all >= 5 && (caps.get(top) ?? 0) >= 0.7 * all && !/GND|VSS|HV\d*$|^Net-\(/i.test(last(top)) && (gnd(top) || !(isPower(last(top)) || supply(top))))) named.push(top);
  }
  if (named.length !== 1) return none;
  const from = named[0], to = 'GND';
  const swap = (n: string) => (n === from ? to : n);
  const board: Board = {
    ...b,
    nets: b.nets.map(swap),
    tracks: b.tracks.map((t) => (t.net === from ? { ...t, net: to } : t)),
    vias: b.vias.map((v) => (v.net === from ? { ...v, net: to } : v)),
    zones: b.zones.map((z) => (z.net === from ? { ...z, net: to } : z)),
    parts: b.parts.map((p) => (p.pads.some((q) => q.net === from) ? { ...p, pads: p.pads.map((q) => (q.net === from ? { ...q, net: to } : q)) } : p)),
  };
  // Titles and details name the net as the board does, unless that name says nothing ("~").
  const own = last(from), word = (t: string) => (own === '~' ? t : t.replace(/(?<![\w/+-])GND(?![\w+-])/g, own));
  return { board, back: (f) => ({ ...f, title: word(f.title), detail: word(f.detail), nets: f.nets.map((n) => (n === to ? from : n)) }) };
}

/** Every rule's findings, each placed on the board where it can be. The boards of a panel are checked one by one. */
export const runChecks = (b: Board, intent: Intent): Finding[] => {
  const cs = copiesOf(b);
  return keyAll(cs.length ? onCopies(cs, cs.map((c) => checkOne(c.board, intentOf(c, intent)))) : checkOne(b, intent));
};

const checkOne = (b00: Board, intent: Intent): Finding[] => {
  const { board: b0, back: backGnd } = plainGround(b00);
  const { board: b, back: backRefs } = plainRefs(b0);
  const back = (f: Finding) => backGnd(backRefs(f));
  const demote = (f: Finding): Finding => (b.unplaced && PLACEMENT.has(f.rule) && f.severity !== 'pass' && /\d mm\b/.test(f.title) ? { ...f, severity: 'info', detail: `Before placement: ${f.detail}` } : f);
  // On a file with no nets at all every pin would be told as open.
  const netless = !b.parts.some((p) => p.pads.some((q) => q.net));
  // Spacing between parts dropped on top of each other means nothing yet.
  return beforeRouting(b, checkBoard(b, intent)).filter((f) => !(b.unplaced && f.rule === 'mains') && !(netless && /not connected|left (open|floating)/.test(f.title))).map((f) => placed(b00, demote(back(f))));
};
