/** Read literally by every supported shell. */
const PLAIN = /^(?:--?[A-Za-z0-9][A-Za-z0-9_-]*(?:=[A-Za-z0-9_-]+)?|[A-Za-z0-9_./][A-Za-z0-9_./:+=-]*)$/;

/**
 * What single quotes do not protect everywhere: control characters, an apostrophe (shells
 * disagree on how to write one, and PowerShell takes curly ones for it as well), and for fish
 * a backslash before another one or at the end.
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f'\u2018-\u201b]|\\\\|\\$/;

/**
 * Builds a command line to type into a pane on Linux or macOS whose shell is not known (sh,
 * bash, zsh, ksh, fish, PowerShell 7.3+). An argument is only accepted in a form that all of
 * them read the same way; otherwise the result is undefined, because a misread argument could
 * turn into a prompt or another command.
 */
export function shellLine(argv: readonly string[]): string | undefined {
  if (argv.some((arg) => UNSAFE.test(arg))) return undefined;
  return argv.map((arg) => (PLAIN.test(arg) ? arg : `'${arg}'`)).join(" ");
}
