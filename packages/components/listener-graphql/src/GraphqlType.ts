import type { GraphqlResolver } from './GraphqlResolver';

/** What a `GraphqlType` may be made without. */
export type GraphqlTypeOptions = {
  readonly description?: string | undefined;
};

/**
 * The resolvers of the fields of one object type of the schema: the script
 * type `GraphqlListener/Type`, named by the type, as `Type(Order)`, with a
 * `Field` for each field it resolves.
 */
export class GraphqlType {
  /**
   * @param id The name of the type, such as `Order`.
   * @throws Error if it has no resolvers, naming the type.
   */
  constructor(
    private readonly id: string,
    private readonly fields: readonly GraphqlResolver[],
    private readonly options: GraphqlTypeOptions = {},
  ) {
    if (!Array.isArray(fields) || fields.length === 0) {
      throw new Error(`The type '${id}' resolves no fields: it holds a Field for each field it resolves`);
    }
  }

  /** The name of the type. */
  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.options.description;
  }

  getFields(): readonly GraphqlResolver[] {
    return this.fields;
  }
}
