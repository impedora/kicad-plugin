// Board check inside KiCad: the results panel the KiCad plugin shows in its own window
// (plugins/panel.py). The plugin makes one page holding this script, the board and its project file; the
// checks run here, in KiCad's web view or a browser's, with nothing sent anywhere. Picking a finding asks
// the plugin to highlight its nets and bring them into view in the PCB editor.
import { loadBoard, runChecks, type Summary } from '../boardcheck/run';
import { RULES, RULE_NAME, WORD } from '../boardcheck/ruleNames';
import type { Finding, Severity } from '../boardcheck/rules';
import { applyIgnores, parseIgnores, parseStackup, type IgnoreEntry } from '../boardcheck/ignore';
import { wrongUrl } from '../boardcheck/feedback';

declare const __VERSION__: string;
interface Data { name: string; pcb: string; pro: string | null; zoom: boolean; ignores?: string | null; canSave?: boolean; stackup?: string; sch?: { name: string; text: string }[] | null; /** The plugin's own version, where it is not the one this was built with. */ version?: string; /** The plugin selects what a finding is about, and zooms to it. */ selects?: boolean }
type Msg = { do: 'show'; nets: string[]; refs: string[]; parts: boolean; at?: { x: number; y: number }; layer?: string } | { do: 'again' } | { do: 'full' } | { do: 'link'; url: string } | { do: 'clear' } | { do: 'copy'; text: string } | { do: 'ignore'; key: string; title: string } | { do: 'unignore'; key: string } | { do: 'stackup'; name: string };

/** To the plugin: wx's script message handler where the web view has one, else a navigation the plugin stops. */
function post(m: Msg) {
  const s = JSON.stringify(m);
  const w = window as unknown as { impedora?: { postMessage(s: string): void }; webkit?: { messageHandlers?: { impedora?: { postMessage(s: string): void } } } };
  try {
    if (w.webkit?.messageHandlers?.impedora) return w.webkit.messageHandlers.impedora.postMessage(s);
    if (w.impedora?.postMessage) return w.impedora.postMessage(s);
  } catch { /* fall through to a navigation */ }
  location.href = 'impedora:' + encodeURIComponent(s);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const order: Record<Severity, number> = { fail: 0, warn: 1, info: 2, pass: 3 };
const GROUPS: { sev: Severity; name: string }[] = [{ sev: 'fail', name: 'To fix' }, { sev: 'warn', name: 'To check' }, { sev: 'info', name: 'Notes' }];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// The same script runs twice: in the page, and as a Web Worker that does the solving, so the window keeps
// scrolling and answering while a big board takes seconds.
const inWorker = typeof document === 'undefined';
const root = inWorker ? (null as unknown as HTMLElement) : document.getElementById('app')!;
interface Result { findings: Finding[]; summary: Summary; refs: string[]; ms: number }
function compute(d: Data): Result {
  const t0 = performance.now();
  const { board, intent, summary: s } = loadBoard(d.pcb, d.pro ?? undefined, { stackup: d.stackup, schematic: d.sch ?? undefined });
  const found = runChecks(board, intent).sort((a, b) => order[a.severity] - order[b.severity]);
  return { findings: found, summary: s, refs: board.parts.map((p) => p.ref), ms: performance.now() - t0 };
}
let findings: Finding[] = [];
let summary: Summary | undefined;
let ms = 0;
let filter: Severity | 'all' = 'all';
let picked = -1;
let data: Data;
let refs = new Set<string>();
let entries: IgnoreEntry[] = [];
/** What the verdict counts: everything not accepted as ignored. */
const active = () => findings.filter((f) => f.ignored === undefined);
/** Rules about parts (a capacitor, a crystal, a resistor): their findings light up the parts they name, not every pad of a supply. */
const PART_RULES = new Set(['usbc', 'clocks', 'antenna', 'power', 'strapping', 'basics', 'mcu', 'decoupling', 'esd', 'thermal', 'pdn', 'ratings', 'wiring', 'partno']);
/** The board's parts that a finding names, in the order it names them (the part the finding is about first). */
function named(f: Finding): string[] {
  const out: string[] = [];
  for (const m of `${f.title} ${f.detail}`.matchAll(/\b[A-Z]{1,4}\d{1,4}[A-Z]?\b/g)) if (refs.has(m[0]) && !out.includes(m[0])) out.push(m[0]);
  return out;
}

function head(): string {
  const n = (s: Severity) => active().filter((f) => f.severity === s).length;
  const ign = findings.length - active().length;
  const say = [n('fail') ? `<span class="n fail">${n('fail')} to fix</span>` : '', n('warn') ? `<span class="n warn">${n('warn')} to check</span>` : '', !n('fail') && !n('warn') ? '<span class="n good">Nothing to fix or check</span>' : ''].join('');
  const sub = `${plural(n('pass'), 'check', 'checks')} passed${n('info') ? `, ${plural(n('info'), 'note', 'notes')}` : ''}${ign ? `, ${ign} ignored` : ''} · ${ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`}`;
  const chips = n('fail') + n('warn') + n('info') > 0
    ? `<div class="filters" role="group" aria-label="Show"><button type="button" data-filter="all" class="${filter === 'all' ? 'on' : ''}">All</button>${GROUPS.filter((g) => n(g.sev)).map((g) => `<button type="button" data-filter="${g.sev}" class="f-${g.sev} ${filter === g.sev ? 'on' : ''}">${g.name} <span>${n(g.sev)}</span></button>`).join('')}</div>`
    : '';
  return `<div class="verdict"><p class="say">${say}</p><p class="sub">${sub}</p>${chips}</div>`;
}

function item(f: Finding, i: number): string {
  const where = f.at ? `<p class="where">x ${f.at.x.toFixed(2)}, y ${f.at.y.toFixed(2)} mm${f.layer ? ` · ${esc(f.layer)}` : ''}</p>` : '';
  const can = f.nets.length > 0 || !!f.at || named(f).length > 0;
  const title = can ? `<button type="button" class="title" data-pick="${i}"><b>${esc(f.title)}</b></button>` : `<b>${esc(f.title)}</b>`;
  const acts = f.severity === 'pass' ? '' : `<p class="mini">${f.ignored === undefined ? `<button type="button" data-ignore="${i}" title="Accept this finding: it leaves the verdict here, on the command line and in CI">Ignore</button>` : `<button type="button" data-restore="${i}">Check it again</button>`}<button type="button" data-wrong="${i}" title="Tell us this finding is wrong: opens a GitHub issue with the rule name only, nothing from your board">Wrong?</button></p>`;
  return `<li class="${f.severity}${i === picked ? ' picked' : ''}" id="f${i}"><span class="badge">${WORD[f.severity]}</span><div><span class="rule">${esc(RULE_NAME[f.rule] ?? f.rule)}</span>${title}<p>${esc(f.detail)}</p>${where}${acts}</div></li>`;
}

function passed(): string {
  const parts: string[] = [];
  for (const r of RULES) {
    const all = findings.filter((f) => f.rule === r.id);
    const ok = all.filter((f) => f.severity === 'pass');
    if (!all.length) parts.push(`<h3>${esc(r.name)}</h3><p class="none">${esc(r.none)}</p>`);
    else if (ok.length) parts.push(`<h3>${esc(r.name)}</h3><ul class="finds">${ok.map((f) => `<li class="pass"><span class="badge">${WORD.pass}</span><div><b>${esc(f.title)}</b><p>${esc(f.detail)}</p></div></li>`).join('')}</ul>`);
  }
  const n = findings.filter((f) => f.severity === 'pass').length;
  return `<details class="passed"><summary>${n ? `${plural(n, 'check', 'checks')} passed, and what else was looked at` : 'What was checked'}</summary>${parts.join('')}</details>`;
}

function render() {
  const board = summary ? `${plural(summary.nets, 'net', 'nets')}, ${summary.copper.length} copper layers, ${plural(summary.parts, 'part', 'parts')}${summary.netclasses ? `, ${plural(summary.netclasses, 'netclass target', 'netclass targets')}` : ''}` : '';
  const warn = summary?.warnings.length ? `<ul class="warnings">${summary.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
  const hint = active().some((f) => f.severity !== 'pass') ? `<p class="hint">Pick a finding to ${data.selects ? 'select it in the PCB editor and zoom to it' : `highlight it in the PCB editor${data.zoom ? ' (and scroll to it when it is off screen)' : ''}`}. Esc clears it.</p>` : '';
  const groups = GROUPS.filter((g) => filter === 'all' || filter === g.sev).map((g) => {
    const list = findings.map((f, i) => [f, i] as const).filter(([f]) => f.severity === g.sev && f.ignored === undefined);
    return list.length ? `<h2>${g.name}</h2><ul class="finds">${list.map(([f, i]) => item(f, i)).join('')}</ul>` : '';
  }).join('');
  const gone = findings.map((f, i) => [f, i] as const).filter(([f]) => f.ignored !== undefined);
  const ignoredList = gone.length ? `<details class="ignored"${gone.length <= 3 ? ' open' : ''}><summary>${plural(gone.length, 'finding', 'findings')} ignored</summary><p class="none">${data.canSave === false ? 'Save the board (Ctrl+S) to keep these: until then they last while this window is open.' : `Kept in ${esc(data.name.replace(/\.kicad_pcb$/i, ''))}.impedora.json next to the board, which the command line and the GitHub Action read too.`}</p><ul class="finds">${gone.map(([f, i]) => item(f, i)).join('')}</ul></details>` : '';
  root.innerHTML = `
    <header class="bar">
      <div class="who"><b>${esc(data.name)}</b><span>${board}</span>${stackSelect()}</div>
      <div class="acts"><button type="button" class="act" data-do="again" title="Check the board as it is now (F5)">Check again</button><button type="button" class="act quiet" data-do="copy" title="Copy the results as text, for a forum post or a design review">Copy</button><button type="button" class="act quiet" data-do="full" title="Open this board in Impedora Board check in your browser, with the board view and the fast-net list">Full report</button></div>
    </header>
    ${head()}
    <main class="list">${warn}${hint}${groups}${ignoredList}${passed()}
      <p class="foot">Estimates from the board file and Impedora's models, not a sign-off. Refill zones (B) before checking, so the planes are in the board. <a href="https://impedora.com/board-check/" data-link>impedora.com</a> · plugin ${data.version ?? __VERSION__}</p>
    </main>`;
}

/** Which stackup it is checked on: the file's, or a fab's picked here (kept in <board>.impedora.json). */
function stackSelect(): string {
  const fabs = summary?.fabs ?? [];
  if (!fabs.length) return '';
  const own = summary?.stackupFrom === 'file' ? 'Stackup from the board file' : summary?.stackupFrom === 'default' ? "Board file (KiCad's default εr)" : summary?.stackupName && !data.stackup ? `${summary.stackupName} (named on the board)` : 'Typical stackup (the file has none)';
  return `<label class="stack">Checked on <select data-stackup title="Check against your fab's stackup: impedance, crosstalk and loss change with it">${[`<option value="">${esc(own)}</option>`, ...fabs.map((f) => `<option value="${esc(f)}"${f === data.stackup ? ' selected' : ''}>${esc(f)}</option>`)].join('')}</select></label>`;
}

/** The results as plain text, for a forum post, an issue or a design review. */
function asText(): string {
  const n = (v: Severity) => active().filter((f) => f.severity === v).length;
  const ign = findings.length - active().length;
  const lines = [`Impedora Board check: ${data.name}${summary ? ` (${summary.copper.length} layers, ${plural(summary.parts, 'part', 'parts')})` : ''}`,
    [n('fail') ? `${n('fail')} to fix` : '', n('warn') ? `${n('warn')} to check` : '', `${n('pass')} passed`, n('info') ? plural(n('info'), 'note', 'notes') : '', ign ? `${ign} ignored` : ''].filter(Boolean).join(', ')];
  for (const w of summary?.warnings ?? []) lines.push(`! ${w}`);
  for (const g of GROUPS) {
    const list = active().filter((f) => f.severity === g.sev);
    if (!list.length) continue;
    lines.push('', `${g.name}:`);
    for (const f of list) lines.push(`- [${RULE_NAME[f.rule] ?? f.rule}] ${f.title}`);
  }
  lines.push('', 'Estimates from the board file, not a sign-off. Impedora Board check for KiCad: https://impedora.com/board-check/');
  return lines.join('\n');
}

function pick(i: number) {
  picked = i;
  const f = findings[i];
  root.querySelectorAll('li.picked').forEach((li) => li.classList.remove('picked'));
  document.getElementById(`f${i}`)?.classList.add('picked');
  const r = named(f);
  post({ do: 'show', nets: f.nets, refs: r, parts: PART_RULES.has(f.rule) && r.length > 0, at: f.at, layer: f.layer });
}

if (!inWorker) root.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const p = t.closest<HTMLElement>('[data-pick]');
  if (p) return pick(Number(p.dataset.pick));
  const fl = t.closest<HTMLElement>('[data-filter]');
  if (fl) { filter = fl.dataset.filter as Severity | 'all'; return render(); }
  const d = t.closest<HTMLElement>('[data-do]');
  if (d?.dataset.do === 'again') { root.querySelector('.verdict')?.classList.add('stale'); return post({ do: 'again' }); }
  if (d?.dataset.do === 'full') return post({ do: 'full' });
  if (d?.dataset.do === 'copy') { post({ do: 'copy', text: asText() }); d.textContent = 'Copied'; setTimeout(() => { d.textContent = 'Copy'; }, 1500); return; }
  const ig = t.closest<HTMLElement>('[data-ignore]');
  if (ig) {
    const i = Number(ig.dataset.ignore), f = findings[i];
    entries = [...entries.filter((x) => x.key !== f.key), { key: f.key!, title: f.title, date: new Date().toISOString().slice(0, 10) }];
    findings[i] = { ...f, ignored: '' };
    if (picked === i) { picked = -1; post({ do: 'clear' }); }
    post({ do: 'ignore', key: f.key!, title: f.title });
    return render();
  }
  const rs = t.closest<HTMLElement>('[data-restore]');
  if (rs) {
    const i = Number(rs.dataset.restore), f = findings[i];
    entries = entries.filter((x) => x.key !== f.key);
    findings[i] = { ...f, ignored: undefined };
    delete findings[i].ignored;
    post({ do: 'unignore', key: f.key! });
    return render();
  }
  const wr = t.closest<HTMLElement>('[data-wrong]');
  if (wr) return post({ do: 'link', url: wrongUrl(findings[Number(wr.dataset.wrong)], `the KiCad plugin ${data.version ?? __VERSION__}`) });
  const a = t.closest<HTMLAnchorElement>('a[data-link]');
  if (a) { e.preventDefault(); post({ do: 'link', url: a.href }); }
});
if (!inWorker) root.addEventListener('change', (e) => {
  const sel = (e.target as HTMLElement).closest<HTMLSelectElement>('[data-stackup]');
  if (!sel) return;
  data.stackup = sel.value || undefined;
  post({ do: 'stackup', name: sel.value });
  solve();
});
if (!inWorker) document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && picked >= 0) { picked = -1; render(); post({ do: 'clear' }); }
  // F5, or Cmd/Ctrl+R: check again (and keep the web view from reloading the page on its own).
  if (e.key === 'F5' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r')) { e.preventDefault(); root.querySelector('.verdict')?.classList.add('stale'); post({ do: 'again' }); }
});

function show(r: Result) {
  findings = applyIgnores(r.findings, entries); summary = r.summary; refs = new Set(r.refs); ms = r.ms;
  render();
}
function failed(err: unknown) {
  const why = String((err as Error)?.message ?? err);
  root.innerHTML = `<p class="state error">Board check could not read this board: ${esc(why)}</p><p class="state">Save it (Ctrl+S), refill zones (B) and click Check again. If it keeps failing, <a href="https://github.com/impedora/kicad-plugin/issues" data-link>tell us on GitHub</a>.</p><p class="state"><button type="button" class="act" data-do="again">Check again</button></p>`;
}

function check() {
  try {
    data = JSON.parse(document.getElementById('board')!.textContent!) as Data;
  } catch {
    root.innerHTML = '<p class="state error">The board did not reach this window. Close it and click Impedora Board check again.</p>';
    return;
  }
  data.stackup = data.stackup ?? parseStackup(data.ignores);
  // Kept here from now on: another stackup solves again, with what was ignored or restored since.
  entries = parseIgnores(data.ignores);
  solve();
}

/** Solve the board as `data` says (in a worker where the web view runs one), then show it. */
function solve() {
  const t0 = Date.now();
  const line = () => { root.innerHTML = `<p class="state">Checking ${esc(data.name)}: solving each pair's cross-section…${Date.now() - t0 > 1500 ? ` ${Math.round((Date.now() - t0) / 1000)} s` : ''}</p>`; };
  line();
  const tick = setInterval(line, 1000);
  const done = () => clearInterval(tick);
  const inline = () => setTimeout(() => { try { show(compute(data)); } catch (err) { failed(err); } finally { done(); } }, 30);
  // The worker is this very script, from the page's inline copy of it.
  const me = (document.currentScript ?? document.querySelector('script:not([type])'))?.textContent;
  let worker: Worker | undefined;
  try { if (me && typeof Worker !== 'undefined') worker = new Worker(URL.createObjectURL(new Blob([me], { type: 'text/javascript' }))); } catch { worker = undefined; }
  if (!worker) return inline();
  let answered = false;
  worker.onmessage = (e: MessageEvent<{ ok: boolean; r?: Result; error?: string }>) => {
    answered = true; done(); worker!.terminate();
    if (e.data.ok && e.data.r) show(e.data.r); else failed(e.data.error);
  };
  // A web view that will not start the worker (a blocked blob, an old engine): solve here instead.
  worker.onerror = (e) => { e.preventDefault?.(); if (!answered) { answered = true; worker!.terminate(); inline(); } };
  worker.postMessage(data);
}

if (inWorker) {
  self.onmessage = (e: MessageEvent<Data>) => {
    try { (self as unknown as Worker).postMessage({ ok: true, r: compute(e.data) }); } catch (err) { (self as unknown as Worker).postMessage({ ok: false, error: String((err as Error)?.message ?? err) }); }
  };
} else check();

