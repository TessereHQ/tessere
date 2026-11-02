export interface IResolver {
  resolve(context: unknown, util: unknown): Promise<unknown>;
}
