import { readFileSync } from 'node:fs';
import { visualize } from './visualize';

const file = process.argv[2];
if (file === undefined) {
  throw new Error('Usage: node cli.js <file>');
}
console.log(visualize(readFileSync(file, 'utf8')));
