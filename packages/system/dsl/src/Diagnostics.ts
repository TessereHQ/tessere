import type { SourceLocation } from './Node';

export type DiagnosticSeverity = 'error' | 'warning' | 'hint';

export type DiagnosticCode =
  | 'DSL_SYNTAX'
  | 'DSL_SCRIPT_NOT_FOUND'
  | 'DSL_IMPORT'
  | 'DSL_UNKNOWN_TYPE'
  | 'DSL_TYPE_NOT_ACCEPTED'
  | 'DSL_ID_REQUIRED'
  | 'DSL_UNKNOWN_ATTRIBUTE'
  | 'DSL_MISSING_REQUIRED'
  | 'DSL_INVALID_VALUE'
  | 'DSL_DUPLICATE_NAME'
  | 'DSL_DUPLICATE_ID'
  | 'DSL_UNRESOLVED_REFERENCE'
  | 'DSL_REFERENCE_CYCLE'
  | 'DSL_EXCLUSIVE'
  | 'DSL_UNKNOWN_EVENT'
  | 'DSL_FILE_NOT_FOUND'
  | 'DSL_INVALID_FILE'
  | 'DSL_UNKNOWN_NAME'
  | 'DSL_UNKNOWN_PROPERTY'
  | 'DSL_NO_EFFECT'
  | 'DSL_SHADOWED_ID'
  | 'DSL_UNKNOWN_CONFIG_KEY'
  | 'DSL_NOT_ALLOWED'
  | 'DSL_INVALID_EXPRESSION'
  | 'DSL_EXPRESSION_WARNING';

/** A change of a script's text: what replaces the range of a file that `location` gives. */
export type TextEdit = { readonly location: SourceLocation; readonly text: string };

/** A fix the DSL suggests for a problem (DSL-015, DSL-100): what it does, and the edits that make it. */
export type Fix = { readonly title: string; readonly edits: readonly TextEdit[] };

/**
 * A problem found in a script (DSL-100). Its location is where what it
 * concerns starts and, in `end`, where it ends, when that is known.
 */
export class Diagnostic {
  /** The fixes the DSL suggests for it, if it knows any, such as the name that was meant. */
  public readonly fixes?: readonly Fix[];

  constructor(
    public readonly severity: DiagnosticSeverity,
    public readonly code: DiagnosticCode,
    public readonly message: string,
    public readonly location: SourceLocation | null,
    fixes: readonly Fix[] = [],
  ) {
    if (fixes.length > 0) {
      this.fixes = fixes;
    }
  }

  toString(): string {
    const summary = `${this.severity} ${this.code}: ${this.message}`;
    if (this.location === null) {
      return summary;
    }
    const { file, importChain, line, column } = this.location;
    const imports = importChain.map((path) => `\n  imported from ${path}`);
    const position = `${file ?? '<script>'}:${line + 1}:${column + 1}`;
    return `${position}: ${summary}${imports.join('')}`;
  }
}
