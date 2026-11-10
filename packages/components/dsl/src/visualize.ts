import { NodeKind } from './Node';
import type { Node } from './Node';
import { Parser } from './Parser';
import { Tokenizer, TokenType } from './Tokenizer';

function describeNode(node: Node): string {
  switch (node.kind) {
    case NodeKind.Collection:
      return `COLLECTION: ${node.name}`;
    case NodeKind.Import:
      return `IMPORT: ${node.path ?? ''}`;
    case NodeKind.Instance:
      return `INSTANCE: ${node.name}${node.id !== null ? `(${node.id})` : ''}`;
  }
}

function displayNode(node: Node, depth: number, output: string[]): void {
  const indent = '  '.repeat(depth);
  output.push(`${indent}├─ ${describeNode(node)}`);

  if (node.attributes.length > 0) {
    output.push(`${indent}│  Attributes:`);
    for (const attribute of node.attributes) {
      output.push(
        `${indent}│    • ${attribute.name} = ${attribute.value.toString()}`,
      );
    }
  }
  if (node.children.length > 0) {
    output.push(`${indent}│  Children:`);
    for (const child of node.children) displayNode(child, depth + 2, output);
  }
}

export function visualize(source: string): string {
  const output = ['=== Token Visualization ==='];
  const tokenizer = new Tokenizer(source);
  let token;
  do {
    token = tokenizer.getNextToken();
    output.push(token.toString());
  } while (token.type !== TokenType.NULL);

  const nodes = new Parser(source).parse();
  output.push(
    '',
    '=== AST Visualization ===',
    `Total nodes: ${nodes.length}`,
    '',
  );
  nodes.forEach((node, index) => {
    if (index > 0) output.push('');
    displayNode(node, 0, output);
  });
  return output.join('\n');
}
