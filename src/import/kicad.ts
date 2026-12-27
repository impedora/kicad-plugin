/**
 * Read the board stackup from a KiCad .kicad_pcb file (KiCad 6 and later), in the browser.
 * Only the (layers …) and (setup (stackup …)) sections are used. Nothing is uploaded.
 *
 * Reference planes: KiCad layers declared as type "power" are marked as planes, and so are copper
 * layers whose user name looks like a plane (GND, PWR, VCC, plane…). Outer layers are never assumed
 * to be planes. Every plane flag can be changed afterwards on the Stackup page.
 */

export type SExp = string | SExp[];

/** Parse an S-expression (KiCad file format). Strings keep their content without quotes. */
export function parseSExp(text: string): SExp {
  // A flat loop over char codes with an explicit stack: board files run to tens of megabytes.
  const n = text.length;
  const stack: SExp[][] = [];
  let i = 0, root: SExp | undefined;
  const push = (v: SExp) => { if (stack.length) stack[stack.length - 1].push(v); else if (root === undefined) root = v; };
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 0xfeff || c === 0xa0) { i++; continue; }
    // KiCad reads a line that starts with # as a comment: a licence header above the board, say.
    if (c === 35 && !stack.length) { while (i < n && text.charCodeAt(i) !== 10) i++; continue; }
    if (c === 40) { // (
      const list: SExp[] = [];
      push(list); stack.push(list); i++;
      continue;
    }
    if (c === 41) { // )
      if (!stack.length) throw new Error(`Unexpected character at position ${i}.`);
      stack.pop(); i++;
      if (!stack.length) return root!;
      continue;
    }
    if (c === 34) { // "
      i++;
      const start = i;
      while (i < n && text.charCodeAt(i) !== 34 && text.charCodeAt(i) !== 92) i++;
      if (i < n && text.charCodeAt(i) === 92) {
        let s = text.slice(start, i);
        while (i < n && text.charCodeAt(i) !== 34) {
          if (text.charCodeAt(i) === 92 && i + 1 < n) { s += text[i + 1]; i += 2; } else s += text[i++];
        }
        i++; push(s);
      } else { push(text.slice(start, i)); i++; }
      continue;
    }
    const start = i;
    while (i < n) {
      const d = text.charCodeAt(i);
      if (d === 40 || d === 41 || d === 32 || d === 9 || d === 10 || d === 13 || d === 12 || d === 11) break;
      i++;
    }
    push(text.slice(start, i));
    if (!stack.length) return root!;
  }
  if (stack.length) throw new Error('Unexpected end of file: unbalanced parentheses.');
  if (root === undefined) throw new Error(`Unexpected character at position ${i}.`);
  return root;
}

const isList = (x: SExp): x is SExp[] => Array.isArray(x);
const head = (x: SExp) => (isList(x) && typeof x[0] === 'string' ? x[0] : '');
const find = (x: SExp, name: string): SExp[] | undefined => (isList(x) ? (x.find((c) => head(c) === name) as SExp[] | undefined) : undefined);
const findAll = (x: SExp, name: string): SExp[][] => (isList(x) ? (x.filter((c) => head(c) === name) as SExp[][]) : []);
const val = (x: SExp | undefined, name: string): string | undefined => { const f = x ? find(x, name) : undefined; return f && typeof f[1] === 'string' ? f[1] : undefined; };

export interface ImportedLayer { kind: 'copper' | 'dielectric'; name: string; t: number; er: number; plane: boolean; /** Loss tangent, when the file gives one. */ tanD?: number }
export interface ImportResult { layers: ImportedLayer[]; warnings: string[] }

const PLANE_NAME = /\b(gnd|ground|pwr|power|vcc|vdd|plane|agnd|dgnd)\b/i;

export function stackupFromKicad(text: string): ImportResult {
  return stackupFromTree(parseSExp(text));
}

/** The same, from a file already parsed (Board check reads the whole board once). */
export function stackupFromTree(root: SExp): ImportResult {
  if (head(root) !== 'kicad_pcb') throw new Error('This is not a KiCad board file (.kicad_pcb).');
  const warnings: string[] = [];

  // Layer table: (layers (0 "F.Cu" signal) (4 "In1.Cu" power "GND") …)
  const table = new Map<string, { type: string; user?: string }>();
  for (const e of (find(root, 'layers') ?? []).slice(1)) {
    if (isList(e) && typeof e[1] === 'string' && typeof e[2] === 'string') table.set(e[1], { type: e[2], user: typeof e[3] === 'string' ? e[3] : undefined });
  }

  const stack = find(find(root, 'setup') ?? [], 'stackup');
  if (!stack) throw new Error('This board has no physical stackup defined. In KiCad: Board Setup → Physical Stackup, then save and import again.');

  const layers: ImportedLayer[] = [];
  const copperNames: string[] = [];
  for (const L of findAll(stack, 'layer')) {
    const name = typeof L[1] === 'string' ? L[1] : '';
    const type = (val(L, 'type') ?? '').toLowerCase();
    const mm = (s: string | undefined) => (s === undefined ? NaN : parseFloat(s) * 1e-3);
    if (type === 'copper') {
      const t = mm(val(L, 'thickness'));
      copperNames.push(name);
      const info = table.get(name);
      const display = info?.user && info.user !== name ? `${name} (${info.user})` : name;
      layers.push({ kind: 'copper', name: display, t: isFinite(t) ? t : 35e-6, er: 1, plane: false });
      if (!isFinite(t)) warnings.push(`${name}: no copper thickness in the file, 35 µm assumed.`);
    } else if (type === 'core' || type === 'prepreg' || type.includes('dielectric')) {
      // A dielectric may have sub-layers. KiCad writes them as a bare `addsublayer` token followed by
      // that sub-layer's properties; a list form (addsublayer …) is accepted too.
      const parts: SExp[][] = [[]];
      for (const item of L.slice(2)) {
        if (item === 'addsublayer') parts.push([]);
        else if (head(item) === 'addsublayer') parts.push((item as SExp[]).slice(1));
        else parts[parts.length - 1].push(item);
      }
      let t = 0, ert = 0, tdt = 0, tdKnown = true;
      for (const p of parts) {
        const tp = mm(val(['_', ...p], 'thickness'));
        const er = parseFloat(val(['_', ...p], 'epsilon_r') ?? '');
        if (!isFinite(tp)) continue;
        t += tp;
        ert += tp * (isFinite(er) ? er : 4.5);
        const td = parseFloat(val(['_', ...p], 'loss_tangent') ?? '');
        if (isFinite(td) && td > 0) tdt += tp * td; else tdKnown = false;
        if (!isFinite(er)) warnings.push(`${name}: no εr in the file, 4.5 assumed.`);
      }
      const material = val(L, 'material');
      layers.push({ kind: 'dielectric', name: `${type === 'core' ? 'Core' : 'Prepreg'}${material ? ` ${material}` : ''}`, t, er: t > 0 ? ert / t : 4.5, plane: false, ...(tdKnown && t > 0 ? { tanD: tdt / t } : {}) });
    }
    // Silkscreen, paste and solder mask are ignored (mask is noted below).
  }
  if (copperNames.length < 1) throw new Error('No copper layers found in the stackup.');

  // Plane detection, never on outer layers
  layers.forEach((l, i) => {
    if (l.kind !== 'copper') return;
    const k = layers.slice(0, i + 1).filter((x) => x.kind === 'copper').length - 1;
    const outer = k === 0 || k === copperNames.length - 1;
    const info = table.get(copperNames[k]);
    if (!outer && (info?.type === 'power' || PLANE_NAME.test(info?.user ?? '') || PLANE_NAME.test(copperNames[k]))) l.plane = true;
  });
  if (!layers.some((l) => l.plane)) warnings.push('No inner plane detected. Tick “Reference plane” on your ground and power layers.');
  if (findAll(stack, 'layer').some((L) => (val(L, 'type') ?? '').toLowerCase().includes('solder mask'))) warnings.push('Solder mask is in the file but not used yet (it lowers outer-layer impedance by a few Ω).');
  return { layers, warnings };
}
