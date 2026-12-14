import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from '@jest/globals';
import type { PackageInfo } from './index';
import { readChapter } from './index';

// Chapters of packages that each test writes to a folder of its own.

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const PATH = 'skill/chapter.markdown';

// A package whose package.json names a chapter, with the text of it, unless
// it is undefined.
async function packageWith(text: string | undefined, skill: unknown = PATH): Promise<PackageInfo> {
  const directory = await mkdtemp(join(tmpdir(), 'tessere-chapter-'));
  dirs.push(directory);
  if (text !== undefined) {
    await mkdir(dirname(join(directory, PATH)), { recursive: true });
    await writeFile(join(directory, PATH), text);
  }
  return { directory, metadata: { name: '@acme/connector-sms', tessere: { skill: skill as string } } };
}

const CHAPTER = `---
description: Open it to send text messages.
---

# Text messages

A message has at most 160 characters.

## Sending one

\`\`\`bash
# This comment is no heading.
tessere test --path .
\`\`\`
`;

describe('readChapter', () => {
  it('gives the title, the description and the text of the chapter that a package.json names', async () => {
    const chapter = await readChapter(await packageWith(CHAPTER));
    expect(chapter).toEqual({
      title: 'Text messages',
      description: 'Open it to send text messages.',
      text: CHAPTER.slice(CHAPTER.indexOf('# Text messages')),
    });
  });

  it('gives none for a package whose package.json names none', async () => {
    const directory = '/nowhere';
    expect(await readChapter({ directory, metadata: {} })).toBeUndefined();
    expect(await readChapter({ directory, metadata: { tessere: { manifest: 'manifest.yaml' } } })).toBeUndefined();
  });

  it('reads a chapter saved on Windows, and gives a description of several lines as one', async () => {
    const text = '\uFEFF---\ndescription: >-\n  Open it to\n  send text.\n---\n# Text ##\n\nShort.\n';
    expect(await readChapter(await packageWith(text.replaceAll('\n', '\r\n')))).toEqual({
      title: 'Text',
      description: 'Open it to send text.',
      text: '# Text ##\n\nShort.\n',
    });
  });

  it("ignores a field of the frontmatter that it doesn't know, as a newer component's may have", async () => {
    const text = CHAPTER.replace('---\n', '---\naudience: [agents]\n');
    expect(await readChapter(await packageWith(text))).toEqual(await readChapter(await packageWith(CHAPTER)));
  });

  it('names the package and the file that is missing', async () => {
    await expect(readChapter(await packageWith(undefined))).rejects.toThrow(
      /^Cannot read the chapter of '@acme\/connector-sms', skill\/chapter\.markdown: .*no such file/,
    );
  });

  it('refuses a tessere.skill that names no file', async () => {
    for (const skill of ['', true, { file: PATH }]) {
      await expect(readChapter(await packageWith(CHAPTER, skill))).rejects.toThrow(
        `The package.json of '@acme/connector-sms' must name a file under tessere.skill, not ${JSON.stringify(skill)}`,
      );
    }
  });

  it.each([
    ['no frontmatter', '# Title\n', 'it must start with frontmatter'],
    ['frontmatter that does not end', '---\ndescription: When.\n\n# Title\n', 'it must start with frontmatter'],
    ['frontmatter that is not YAML', '---\ndescription: [When\n---\n# Title\n', "its frontmatter isn't valid YAML"],
    ['empty frontmatter', '---\n---\n# Title\n', 'its frontmatter must give a description'],
    ['frontmatter that is no object', '---\n- When.\n---\n# Title\n', 'its frontmatter must give a description'],
    ['no description', '---\ntitle: Title\n---\n# Title\n', 'its frontmatter must give a description'],
    ['an empty description', '---\ndescription: " "\n---\n# Title\n', 'its frontmatter must give a description'],
    [
      'a description that is too long',
      `---\ndescription: ${'a'.repeat(301)}\n---\n# Title\n`,
      'its description has 301 characters, more than 300',
    ],
    ['no text', '---\ndescription: When.\n---\n', 'it must give its title right after its frontmatter'],
    ['no title', '---\ndescription: When.\n---\n\n## Use\n', 'it must give its title right after its frontmatter'],
    [
      'a title only in a code fence',
      '---\ndescription: When.\n---\n~~~bash\n# Title\n~~~\n',
      'it must give its title right after its frontmatter',
    ],
    [
      'text before its title',
      '---\ndescription: When.\n---\nText.\n\n# Title\n',
      'it must give its title right after its frontmatter',
    ],
    [
      'two titles',
      '---\ndescription: When.\n---\n# Title\n\n````md\n```\n# Fenced\n````\n\n# Other\n',
      "only its title may be a heading of level 1, not '# Other' too",
    ],
  ])('refuses a chapter with %s', async (_, text, problem) => {
    await expect(readChapter(await packageWith(text))).rejects.toThrow(
      `The chapter of '@acme/connector-sms', skill/chapter.markdown, can't be used: `,
    );
    await expect(readChapter(await packageWith(text))).rejects.toThrow(problem);
  });
});
