/**
 * Turning a YAML parse failure into something a contributor can act on.
 *
 * WHY THIS EXISTS. Loading a package whose `rdf.yaml` has an indentation error reported
 * "Successfully loaded 7 files" with no warning, then rendered the simple form completely empty.
 * The only trace was `Error parsing YAML: gL` in the browser console, a minified error name. The
 * editor did set an error in its state, and nothing rendered it. A contributor seeing an empty form
 * may retype the whole descriptor over a file that had one fixable line wrong.
 *
 * js-yaml already carries everything needed: the reason, the line, and a snippet with a caret. The
 * work here is only to present it, and to keep the numbers one-based because that is what an
 * editor's gutter shows.
 */

export interface YamlProblem {
  /** One sentence, safe to render as prose. */
  summary: string;
  /** One-based line number, or null when the error carries no position. */
  line: number | null;
  /** The excerpt with its caret, newlines intact. Empty when the error carries none. */
  snippet: string;
}

interface YamlErrorLike {
  name?: string;
  reason?: string;
  message?: string;
  mark?: { line?: number; column?: number; snippet?: string };
}

/**
 * Describe a thrown YAML error.
 *
 * `fileName` is named in the summary so a package with several YAML files says which one failed.
 */
export function describeYamlError(error: unknown, fileName = 'the descriptor'): YamlProblem {
  const e = (error || {}) as YamlErrorLike;
  const mark = e.mark || {};
  const line = typeof mark.line === 'number' && mark.line >= 0 ? mark.line + 1 : null;

  // `reason` is the human half of the message and omits the position, which we place ourselves.
  // Falling back to `message` keeps a non-YAML error readable rather than blank, and the minified
  // class name that used to reach the console is never shown on its own.
  let detail = (e.reason || '').trim();
  if (!detail) {
    const message = String(e.message || '').trim();
    detail = message.split('\n')[0] || 'the file could not be read as YAML';
  }

  const where = line === null ? '' : ` at line ${line}`;
  return {
    summary: `${fileName} could not be read${where}: ${detail}.`,
    line,
    snippet: typeof mark.snippet === 'string' ? mark.snippet : '',
  };
}
