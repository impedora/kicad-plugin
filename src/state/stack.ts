// The stackup's layers and the trace stack built from them: plain TypeScript, safe to use in a worker.
import type { Dielectric, TraceStack } from '../physics/traceModel';

export interface Layer { id: number; kind: 'copper' | 'dielectric'; name: string; t: number; er: number; plane?: boolean; /** Loss tangent of a dielectric. */ tanD?: number; }

/** Loss tangent assumed for a dielectric that has none entered (standard FR-4). */
export const DEFAULT_TAND = 0.02;

/** traceStack on any layer list (Board check builds one from a KiCad board). */
export function traceStackIn(ls: Layer[], id: number): TraceStack | null {
  const i = ls.findIndex((l) => l.id === id);
  if (i < 0 || ls[i].kind !== 'copper') return null;
  const walk = (dir: -1 | 1) => {
    const slabs: Dielectric[] = [];
    let crossed = false, pending = 0, name = '';
    for (let j = i + dir; j >= 0 && j < ls.length; j += dir) {
      const l = ls[j];
      if (l.kind === 'copper' && l.plane) { if (slabs.length) slabs[slabs.length - 1].h += pending; return { slabs, plane: true, crossed, name }; }
      if (l.kind === 'dielectric') { if (!slabs.length) name = l.name; slabs.push({ h: l.t + pending, er: l.er, tanD: l.tanD ?? DEFAULT_TAND }); pending = 0; } else { crossed = true; pending += l.t; }
    }
    // Reached the board surface: copper there (an outer signal layer) is not part of the dielectric.
    return { slabs, plane: false, crossed: crossed && slabs.length > 0 && pending === 0, name };
  };
  const up = walk(-1), down = walk(1);
  if (!up.plane && !down.plane) return null;
  const [near, far] = down.plane ? [down, up] : [up, down];
  if (!near.slabs.length) return null;
  // Slabs are collected trace-side first; the solver wants the plane side first for "below".
  const below = [...near.slabs].reverse(), above = far.slabs;
  const a = near.slabs[0], b = far.slabs[0];
  const fill = b ? { er: (a.er + b.er) / 2, tanD: (a.tanD + b.tanD) / 2 } : undefined;
  return { below, above, topPlane: far.plane, fill, crossed: near.crossed || far.crossed, names: { below: near.name, ...(b ? { above: far.name } : {}) } };
}

