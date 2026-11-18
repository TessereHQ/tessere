// What part of a JSON text parses: its value, and whether the text holds all
// of it.
type Parsed = { value: unknown; complete: boolean };

const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

// The characters a number, `true`, `false` or `null` is written with, at the
// start of the rest of a text.
const LITERAL = /^[-+.\w]+/;

class NotJson extends Error {}

// Reads the JSON a model has written so far, as far as it is certain.
class PartialParser {
  private at = 0;

  constructor(private readonly text: string) {}

  parse(): unknown {
    const parsed = this.value();
    return parsed?.value;
  }

  // A value, or undefined where the text ends before anything of it is
  // certain.
  private value(): Parsed | undefined {
    this.skipSpace();
    if (this.at >= this.text.length) {
      return undefined;
    }
    switch (this.text.charAt(this.at)) {
      case '{':
        return this.object();
      case '[':
        return this.array();
      case '"':
        return this.string();
      default:
        return this.literal();
    }
  }

  private object(): Parsed {
    this.at += 1;
    const value: Record<string, unknown> = {};
    for (;;) {
      this.skipSpace();
      const char = this.text[this.at];
      if (char === undefined) {
        return { value, complete: false };
      }
      if (char === '}') {
        this.at += 1;
        return { value, complete: true };
      }
      if (char === ',') {
        this.at += 1;
        continue;
      }
      if (char !== '"') {
        throw new NotJson();
      }
      // A key without its value is left out: it is not certain yet.
      const key = this.string();
      this.skipSpace();
      if (!key.complete || this.at >= this.text.length) {
        return { value, complete: false };
      }
      if (this.text[this.at] !== ':') {
        throw new NotJson();
      }
      this.at += 1;
      const entry = this.value();
      if (entry === undefined) {
        return { value, complete: false };
      }
      value[key.value as string] = entry.value;
      if (!entry.complete) {
        return { value, complete: false };
      }
    }
  }

  private array(): Parsed {
    this.at += 1;
    const value: unknown[] = [];
    for (;;) {
      this.skipSpace();
      const char = this.text[this.at];
      if (char === undefined) {
        return { value, complete: false };
      }
      if (char === ']') {
        this.at += 1;
        return { value, complete: true };
      }
      if (char === ',') {
        this.at += 1;
        continue;
      }
      const item = this.value();
      if (item === undefined) {
        return { value, complete: false };
      }
      value.push(item.value);
      if (!item.complete) {
        return { value, complete: false };
      }
    }
  }

  // A string, so far as it is written: a string not yet closed is given as
  // it stands, without an escape that is cut off.
  private string(): Parsed {
    this.at += 1;
    let value = '';
    while (this.at < this.text.length) {
      const char = this.text.charAt(this.at);
      if (char === '"') {
        this.at += 1;
        return { value, complete: true };
      }
      if (char !== '\\') {
        value += char;
        this.at += 1;
        continue;
      }
      const escape = this.text[this.at + 1];
      if (escape === undefined) {
        break;
      }
      if (escape === 'u') {
        const hex = this.text.slice(this.at + 2, this.at + 6);
        if (hex.length < 4) {
          break;
        }
        value += String.fromCharCode(parseInt(hex, 16));
        this.at += 6;
        continue;
      }
      value += ESCAPES[escape] ?? escape;
      this.at += 2;
    }
    this.at = this.text.length;
    return { value, complete: false };
  }

  // A number or a literal, only once something follows it: `12` may still
  // become `123`, and `tr` is not yet `true`.
  private literal(): Parsed | undefined {
    const match = LITERAL.exec(this.text.slice(this.at));
    if (match === null) {
      throw new NotJson();
    }
    this.at += match[0].length;
    if (this.at >= this.text.length) {
      return undefined;
    }
    try {
      return { value: JSON.parse(match[0]) as unknown, complete: true };
    } catch {
      throw new NotJson();
    }
  }

  private skipSpace(): void {
    while (this.at < this.text.length && ' \t\n\r'.includes(this.text.charAt(this.at))) {
      this.at += 1;
    }
  }
}

/**
 * The value of JSON that a model is still writing, so far as it is certain:
 * open strings, lists and objects are closed, and a key without its value, or
 * a number or literal that may not be complete, is left out. Undefined when
 * nothing of a value is written yet, or the text is not JSON, such as a
 * sentence before it.
 */
export function parsePartial(text: string): unknown {
  try {
    return new PartialParser(text).parse();
  } catch (error) {
    if (error instanceof NotJson) {
      return undefined;
    }
    throw error;
  }
}
