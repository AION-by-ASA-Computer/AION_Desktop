/**
 * How the options of an approval request are laid out (see `ConnectorApproval.tsx`). Pure, so it is tested alone.
 */

/** One option written by the service. */
export interface ApprovalChoice {
  value: string
  label: string
}

/**
 * Sorts the options into the refusal, the one-time approval (main button) and the rest (behind a menu).
 *
 * Google's values are `ALLOW_ONCE`, `ALLOW_…_ALWAYS` and `DENY_ONCE`. An option with an unknown value goes to the
 * menu, never to the main button: the user must read it before choosing it.
 */
export function splitChoices(choices: ApprovalChoice[]): { deny?: ApprovalChoice; once?: ApprovalChoice; lasting: ApprovalChoice[] } {
  const deny = choices.find((c) => c.value.startsWith('DENY'))
  const once = choices.find((c) => c.value === 'ALLOW_ONCE')
  return { deny, once, lasting: choices.filter((c) => c !== deny && c !== once) }
}
