// The parts of the CoffeeScript compiler's API that the engine uses, which
// ships without types.
declare module 'coffeescript' {
  type LocationData = {
    first_line: number;
    first_column: number;
  };

  // A token's tag, such as 'IDENTIFIER' or 'WHILE', its text and location.
  // The compiler marks the tokens it adds itself, such as implicit braces.
  type Token = [string, string, LocationData] & { generated?: boolean };

  type CodeFragment = {
    code: string;
    locationData?: LocationData;
  };

  type CompileOptions = {
    bare: boolean;
    // Names already declared, which the compiler must not declare again.
    locals: readonly string[];
    // Names the code uses, which the compiler must not give its own variables.
    referencedVars: readonly string[];
  };

  type Root = {
    body: { makeReturn(): void };
    compileToFragments(options: CompileOptions): CodeFragment[];
  };

  const CoffeeScript: {
    tokens(source: string): Token[];
    nodes(tokens: Token[]): Root;
  };

  export default CoffeeScript;
  export type { CodeFragment, LocationData, Token };
}
