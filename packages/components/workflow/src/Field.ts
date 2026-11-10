export type FieldType =
  'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'email';

// Deliberately simple: one `@`, no spaces, and a dot in the domain.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hasType(type: FieldType, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'email':
      return typeof value === 'string' && EMAIL.test(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return (
        typeof value === 'object' && value !== null && !Array.isArray(value)
      );
  }
}

/** A declared parameter or result field of a workflow (WF-002, WF-008). */
export class Field {
  private readonly required: boolean;

  /**
   * @param required Undefined for true.
   * @param defaultValue Used when the value is missing.
   */
  constructor(
    private readonly id: string,
    private readonly type: FieldType,
    private readonly description: string | undefined,
    required: boolean | undefined,
    private readonly defaultValue: unknown,
  ) {
    this.required = required ?? true;
  }

  getId(): string {
    return this.id;
  }

  getType(): FieldType {
    return this.type;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  isRequired(): boolean {
    return this.required;
  }

  getDefault(): unknown {
    return this.defaultValue;
  }

  /**
   * The value to use for this field, given the value supplied (undefined when
   * it is missing), or a problem with it.
   */
  check(
    value: unknown,
  ): { ok: true; value: unknown } | { ok: false; problem: string } {
    if (value === undefined || value === null) {
      if (this.defaultValue !== undefined) {
        return { ok: true, value: structuredClone(this.defaultValue) };
      }
      return this.required
        ? { ok: false, problem: `'${this.id}' is required` }
        : { ok: true, value: undefined };
    }
    return hasType(this.type, value)
      ? { ok: true, value }
      : {
          ok: false,
          problem: `'${this.id}' must be ${this.type === 'integer' || this.type === 'array' || this.type === 'object' || this.type === 'email' ? 'an' : 'a'} ${this.type}`,
        };
  }
}
