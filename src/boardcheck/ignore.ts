// Ignored findings (and the fab stackup chosen for the board): a finding the designer has looked at and
// accepted, kept in <board>.impedora.json next to the board, so the KiCad plugin, the command line and the GitHub Action all leave it out of the verdict.
// The site keeps its own list in the browser and can save this file.
//
// A finding is known by a key that survives small edits: its rule, its title with measurements masked,
// and its nets. Moving a capacitor from 8.6 to 7.9 mm keeps the key; a finding
// about another part or net is another key.
import type { Finding } from './rules';

export interface IgnoreEntry { key: string; title?: string; reason?: string; date?: string }

/** Numbers standing alone in a title ("4.2 mm", "88 Ω", "19.0 to 26.4 dB", "2 pairs") change with the layout;
 * names that hold digits (U6, +1.2V_CORE, In2.Cu) do not. */
const MEASURE = /(?<=^|[\s(])[-+]?\d+(?:\.\d+)?(?:\s?(?:mm|µm|um|Ω|ohm|ps|ns|dB|GHz|MHz|kHz|nH|pF|nF|µF|%|×))?(?=$|[\s),;:])/g;

export function findingKey(f: Pick<Finding, 'rule' | 'title' | 'nets'>): string {
  const what = f.title.replace(MEASURE, '#').replace(/\s+/g, ' ').trim();
  return `${f.rule}|${what}|${[...new Set(f.nets)].sort().join(',')}`;
}

/** Keys for a board's findings in report order; twins (one pair's sections at two widths) are told apart as #2, #3. */
export function keyAll<T extends Finding>(findings: T[]): T[] {
  const seen = new Map<string, number>();
  return findings.map((f) => {
    const k = findingKey(f), n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return { ...f, key: n === 1 ? k : `${k}#${n}` };
  });
}

/** The file that holds a board's ignores: FOBtool_HW.kicad_pcb → FOBtool_HW.impedora.json. */
export const ignoreFileName = (board: string) => board.replace(/\.kicad_pcb$/i, '') + '.impedora.json';

/** The entries in an ignore file's text; anything unreadable is no entries, never an error. */
export function parseIgnores(text: string | undefined | null): IgnoreEntry[] {
  if (!text) return [];
  try {
    const j = JSON.parse(text) as { ignore?: unknown };
    if (!Array.isArray(j?.ignore)) return [];
    return j.ignore.filter((e): e is IgnoreEntry => !!e && typeof (e as IgnoreEntry).key === 'string')
      .map((e) => ({ key: e.key, ...(typeof e.title === 'string' ? { title: e.title } : {}), ...(typeof e.reason === 'string' ? { reason: e.reason } : {}), ...(typeof e.date === 'string' ? { date: e.date } : {}) }));
  } catch {
    return [];
  }
}

/** The fab stackup the board is checked on, when one was chosen (the plugin's or the site's stackup list). */
export function parseStackup(text: string | undefined | null): string | undefined {
  try { const j = JSON.parse(text ?? '') as { stackup?: unknown }; return typeof j?.stackup === 'string' && j.stackup ? j.stackup : undefined; } catch { return undefined; }
}

/** The file's text: the chosen stackup and the entries in a stable order, easy to diff in git. */
export function ignoreFileText(entries: IgnoreEntry[], stackup?: string): string {
  const sorted = [...new Map(entries.map((e) => [e.key, e])).values()].sort((a, b) => a.key.localeCompare(b.key));
  return JSON.stringify({ impedora: 1, about: 'Board check settings for this board (impedora.com/board-check): the fab stackup it is checked on, and the findings accepted. Delete an entry to check it again.', ...(stackup ? { stackup } : {}), ignore: sorted }, null, 2) + '\n';
}

/** Marks the findings these entries name as ignored (with the entry's reason, or ''). Passed checks are never ignored. */
export function applyIgnores(findings: Finding[], entries: IgnoreEntry[]): Finding[] {
  if (!entries.length) return findings;
  const by = new Map(entries.map((e) => [e.key, e]));
  return findings.map((f) => {
    if (f.severity === 'pass') return f;
    const e = by.get(f.key ?? findingKey(f));
    return e ? { ...f, ignored: e.reason ?? '' } : f;
  });
}
