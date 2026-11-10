const PARAMETER = /\{([^{}]*)\}/g;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Turns a route's path, with parameters written as `{name}` (LHTTP-002), into
 * the pattern of Fastify's router, which writes them as `:name`.
 *
 * @throws Error if the path is not valid.
 */
export function toRoutePattern(path: string): string {
  if (!path.startsWith('/')) {
    throw new Error(`The path '${path}' must start with '/'`);
  }
  if (path.includes('}{')) {
    throw new Error(
      `The path '${path}' has two parameters with nothing between them`,
    );
  }
  const seen = new Set<string>();
  // A colon is literal in a script, but starts a parameter in Fastify, which
  // reads `::` as a literal colon.
  const pattern = path
    .replaceAll(':', '::')
    .replace(PARAMETER, (_, name: string) => {
      if (!NAME.test(name)) {
        throw new Error(
          `The path '${path}' has an invalid parameter name '{${name}}'`,
        );
      }
      if (seen.has(name)) {
        throw new Error(`The path '${path}' has the parameter {${name}} twice`);
      }
      seen.add(name);
      return `:${name}`;
    });
  if (/[{}*]/.test(pattern)) {
    throw new Error(
      `The path '${path}' may contain '{' and '}' only around a parameter name, and no '*'`,
    );
  }
  return pattern;
}
