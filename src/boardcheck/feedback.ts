// "Wrong?" on a finding: a GitHub issue on impedora/board-check. The address carries only the rule, its
// severity and where it ran (the site, or the KiCad plugin and its version): never the finding's text, which
// can name nets and parts from a board under NDA. The designer pastes whatever they choose to share
// (Copy in the panel puts the findings on the clipboard) after reading the draft, then sends it or closes it.
import type { Finding } from './rules';
import { RULE_NAME, WORD } from './ruleNames';

export const ISSUES = 'https://github.com/impedora/board-check/issues/new';

/** The issue's address for this finding, from `where` (the site, or the KiCad plugin and its version). */
export function wrongUrl(f: Pick<Finding, 'rule' | 'severity'>, where: string): string {
  const name = RULE_NAME[f.rule] ?? f.rule;
  const title = `Wrong finding: ${name} (${f.rule}, ${WORD[f.severity]})`.slice(0, 200);
  const body = [
    `**Finding** rule \`${f.rule}\` (${name}), ${WORD[f.severity]}, from ${where}`,
    '',
    '**What is wrong with it?**',
    '',
    '(What the board really has here, and why this finding does not apply. Paste the finding text here only if it names nothing confidential: Copy in Board check puts it on the clipboard. A screenshot of that spot in KiCad helps. Nothing from your board was added to this issue.)',
  ].join('\n');
  return `${ISSUES}?${new URLSearchParams({ title, body, labels: 'wrong finding' }).toString()}`;
}
