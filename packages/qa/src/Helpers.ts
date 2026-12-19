// Helpers of the distribution's own, which its services.yaml mounts on the
// Mustache and JavaScript engines, as a custom distribution mounts its own
// (CORE-051).

type Render = (text: string) => string;

/** A Mustache lambda: the text of its section, rendered, in capitals. */
export function shout(): (text: string, render: Render) => string {
  return (text, render) => `${render(text).toUpperCase()}!`;
}

/**
 * A stand-in for a row of a database, as a driver gives it, with its
 * timestamp as a Date, which a component of a distribution's own may give a
 * script: what `util.std.date` converts (CORE-053).
 */
export function row(): { id: number; created_at: Date } {
  return { id: 7, created_at: new Date(Date.UTC(2026, 11, 19, 9, 30)) };
}
