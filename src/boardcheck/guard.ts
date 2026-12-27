// One check that breaks on a board must not take the others with it: a badge whose LED resistor had both pads on one
// net stopped the whole report. The rest still answer, and the report says that one of them could not.
import type { Board } from './board';
import type { Finding } from './rules';

export function guard(check: () => Finding[]): Finding[] {
  try {
    return check();
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return [{
      rule: 'basics', severity: 'info', title: 'One check could not run on this board', nets: [],
      detail: `Something on this board is drawn in a way one of the checks does not expect, and it stopped ("${why}"). The other checks ran, but a mistake that check looks for would not show here.`,
    }];
  }
}

/** Every check of a list on one board, each on its own. */
export const each = (b: Board, checks: ((b: Board) => Finding[])[]): Finding[] => checks.flatMap((c) => guard(() => c(b)));
