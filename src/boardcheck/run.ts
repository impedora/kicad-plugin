// Reading a board and running Board check on it, the same way in the browser (worker.ts) and on the
// command line (cli/impedora.ts): read the .kicad_pcb, take netclass targets from the .kicad_pro if there
// is one, guess the fast nets, run every rule, and give each finding a place on the board.
import { applyPins, type SchFile } from './pins';
import { readBoard, fabStackups, type Board } from './board';
import { guessIntent, netclassTargets, withNetclasses, type Intent } from './intent';
import { boardLayers, checkBoard, type Finding } from './rules';
import { keyAll } from './ignore';
import { netclassWidths } from './widths';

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
  const bare = board.parts.filter((p) => p.pads.length > 2 && !p.pads.some((q) => q.fn !== undefined || q.type !== undefined)).length;
  const chips = board.parts.filter((p) => p.pads.length > 2).length;
  if (chips && bare > chips / 2) board.warnings.push(named ? `Pin names were read from the schematic for ${named} parts; ${bare} parts with more than two pins still have none, so checks that need pin names skip them.` : 'This board carries no pin names (KiCad 5 boards, and boards some tools write, have none), so the checks that need them (swapped buses, regulator and crystal parts, flyback diodes...) are skipped. Add the schematic (KiCad 5\'s .sch files with the -cache.lib, or .kicad_sch) or the exported netlist (.net) with the board, or update the board from the schematic in KiCad 6 or later and save it.');
  if (pro) { board.project = true; board.widths = netclassWidths(pro, board.nets); }
  const { planeNet } = boardLayers(board);
  const targets = pro ? netclassTargets(pro, board.nets) : new Map();
  board.unplaced = unplaced(board);
  if (board.unplaced === 'no outline') board.warnings.splice(0, board.warnings.length, ...board.warnings.filter((w) => !w.startsWith('No board outline')));
  if (board.unplaced) board.warnings.push(`The parts are not placed yet: no tracks, and ${board.unplaced === 'no outline' ? 'no board outline' : 'most parts sit outside the board outline'}. Distance checks (decoupling, crystals, regulators, ESD, thermal vias) are shown as notes until the parts are placed.`);
  if (pro && !proReadable(pro)) board.warnings.push('The project file (.kicad_pro) could not be read, so each pair is checked against the usual target for its interface.');
  const intent = withNetclasses(guessIntent(board), targets);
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

/** Every rule's findings, each placed on the board where it can be. */
export const runChecks = (b: Board, intent: Intent): Finding[] => {
  const demote = (f: Finding): Finding => (b.unplaced && PLACEMENT.has(f.rule) && f.severity !== 'pass' && /\d mm\b/.test(f.title) ? { ...f, severity: 'info', detail: `Before placement: ${f.detail}` } : f);
  // Spacing between parts dropped on top of each other means nothing yet.
  return keyAll(beforeRouting(b, checkBoard(b, intent)).filter((f) => !(b.unplaced && f.rule === 'mains')).map((f) => placed(b, demote(f))));
};
