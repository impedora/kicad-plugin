// A board file that holds one design several times over (a panel, or every version of it side by side), all on the same
// nets: what looks like four regulators on one rail is one regulator on each of four boards.
import type { Board, Part } from './board';

const cache = new WeakMap<Board, boolean>();
const twin = (a: Part, z: Part) => {
  const at = new Map(z.pads.map((q) => [q.num, q.net])), on = a.pads.filter((q) => q.net && !/^unconnected-/i.test(q.net));
  return on.length >= 12 && on.filter((q) => at.get(q.num) === q.net).length >= 0.8 * on.length;
};

/** True when the same chip, of 16 pads or more, sits twice on the same nets. */
export function copies(b: Board): boolean {
  let is = cache.get(b);
  if (is === undefined) {
    const big = b.parts.filter((p) => p.pads.length >= 16 && /^(U|IC)\d/i.test(p.ref));
    is = big.some((a, i) => big.slice(i + 1).some((z) => z.value === a.value && z.lib === a.lib && twin(a, z)));
    cache.set(b, is);
  }
  return is;
}
