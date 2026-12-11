// Helpers of the distribution's own, which its services.yaml mounts on the
// Mustache engine, as a custom distribution mounts its own (CORE-051).

type Render = (text: string) => string;

/** A Mustache lambda: the text of its section, rendered, in capitals. */
export function shout(): (text: string, render: Render) => string {
  return (text, render) => `${render(text).toUpperCase()}!`;
}
