/**
 * Rejects requests whose body does not match a JSON Schema. A placeholder for
 * now: it accepts every request.
 */
export class JsonSchemaValidator {
  constructor(
    private readonly id: string,
    private readonly schema: Record<string, unknown>,
  ) {}

  getId(): string {
    return this.id;
  }

  getSchema(): Record<string, unknown> {
    return this.schema;
  }

  validate(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
