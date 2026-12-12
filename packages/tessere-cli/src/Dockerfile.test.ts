import { readFileSync } from 'node:fs';
import { describe, expect, it } from '@jest/globals';

// The CLI Distribution's Dockerfile is the Standard Distribution's, with its
// own entrypoint, the tessere-cli command (RT-001, DIST-013): an exec-form
// ENTRYPOINT can't take a build argument, so the image of each distribution
// has a file of its own. This keeps the two in step: they differ only in
// their header and in their last lines, from ENTRYPOINT on.

function body(path: string): string {
  const text = readFileSync(new URL(path, import.meta.url), 'utf8');
  return text.slice(text.indexOf('ARG NODE_VERSION'), text.indexOf('ENTRYPOINT'));
}

function tail(path: string): string {
  const text = readFileSync(new URL(path, import.meta.url), 'utf8');
  return text.slice(text.indexOf('ENTRYPOINT'));
}

describe("the CLI Distribution's Dockerfile", () => {
  it("builds the image as the Standard Distribution's does", () => {
    expect(body('../Dockerfile')).toBe(body('../../tessere/Dockerfile'));
    expect(body('../Dockerfile')).toContain('FROM node:${NODE_VERSION}-slim');
  });

  it('runs the tessere-cli command, as the scripts of apps at /app/script', () => {
    expect(tail('../Dockerfile')).toMatch(/^ENTRYPOINT \["\/usr\/bin\/tini", "--", "tessere-cli"\]\n/);
    expect(tail('../Dockerfile')).toMatch(/\nCMD \["run", "--script", "\/app\/script\/index.tess"\]\n$/);
  });
});
