// The messages that the extension's language client and its language server
// exchange beside the Language Server Protocol, and what both sides know.

/**
 * The server asks the client which distribution checks the scripts of a
 * directory: the client finds its `tessere` command or image, and gets its
 * export (`tessere export components --json`).
 */
export const DISTRIBUTION_REQUEST = 'tessere/distribution';

export type DistributionParams = {
  /** An absolute directory: a script's project root, or the directory of a file. */
  readonly directory: string;
};

export type DistributionResult = {
  /** The file that holds the distribution's export, as `tessere export components --json` wrote it. */
  readonly file: string;
  /** Changes whenever the export does, so that the server keeps what it builds from one export. */
  readonly key: string;
  /**
   * The project root of the folder's scripts, as an absolute path, when the
   * folder sets one with `tessere.root`. Undefined for the directory of each
   * script's main file.
   */
  readonly root?: string | undefined;
};

/** The client tells the server that distributions may have changed, so that it asks for them again. */
export const DISTRIBUTIONS_CHANGED = 'tessere/distributionsChanged';

/** The packages of the expression engines that the extension has, which check expressions as the distribution does. */
export const BUNDLED_ENGINES: readonly string[] = [
  '@tessere/expression-javascript',
  '@tessere/expression-coffeescript',
  '@tessere/expression-mustache',
];

/** Where the DSL's specification explains each diagnostic code (DSL-100). */
export const DIAGNOSTICS_HELP =
  'https://github.com/TessereHQ/tessere/blob/main/packages/system/dsl/SPEC.md#11-diagnostics';
