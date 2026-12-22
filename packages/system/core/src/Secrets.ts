import { SECRET_MASK } from './Debugger';

/**
 * The values of a script's secrets, which are replaced with `‹secret›`
 * wherever they appear, as CI systems mask secrets in their logs (NFR-002):
 * by the debug session, in what it sends (DBG-014), and by the telemetry
 * engine, in what it records on a span. A secret is masked whatever its
 * length. A value derived from a secret, such as a part of it, or the secret
 * written another way, such as escaped inside JSON, isn't caught.
 */
export class Secrets {
  private readonly values: readonly string[];

  constructor(secrets: readonly string[]) {
    // The longest first, so that a secret that holds another is masked whole.
    this.values = [...new Set(secrets.filter((secret) => secret.length > 0))].sort((a, b) => b.length - a.length);
  }

  /** A text, with each secret in it masked. */
  mask(text: string): string {
    let masked = text;
    for (const secret of this.values) {
      if (masked.includes(secret)) {
        masked = masked.split(secret).join(SECRET_MASK);
      }
    }
    return masked;
  }

  /**
   * A value, with each string in it masked, at any depth, but not the names
   * of its entries, which are the protocol's: a value as text is masked where
   * it is written, before it is quoted.
   */
  deep(value: unknown): unknown {
    if (this.values.length === 0) {
      return value;
    }
    if (typeof value === 'string') {
      return this.mask(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.deep(item));
    }
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, this.deep(entry)]));
    }
    return value;
  }
}
