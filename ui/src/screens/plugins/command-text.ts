/**
 * Readable form of a server's command line: one option per line.
 *
 * Role: `npx -y pkg --a --b x` is hard to read (and to edit) on one line. Only white space changes: joined again with
 * {@link oneLine}, the text is the command that runs, so what is shown stays exact.
 * Used by: `connector-access.ts` (the editable command) and `McpServerList.tsx`.
 */

/** Words of a command line; double quotes keep a group with spaces together. */
const words = (command: string): string[] => command.match(/(?:"[^"]*"|[^\s"]|"(?![^"]*"))+/g) ?? []

/**
 * `command` with a line break before every `--option`; its value stays next to it. What comes before the first option
 * (the program and the package) is the first line.
 */
export function multiLine(command: string): string {
  return words(command)
    .map((word, i) => (i === 0 ? word : /^--\w/.test(word) ? `\n  ${word}` : ` ${word}`))
    .join('')
}

/** The command on one line, as it is saved. */
export const oneLine = (command: string): string => words(command).join(' ')
