import { describe, expect, it } from '@jest/globals';
import { SECRET_MASK, SENSITIVE_MASK } from './Debugger';
import { Secrets } from './Secrets';
import {
  CAPTURE_BUDGET,
  CapturedList,
  capturedAttributes,
  capturedValue,
  SESSION_BUDGET,
  sessionTelemetry,
  TELEMETRY_VALUE_LENGTH,
  tracedAttributes,
  tracedValue,
} from './TelemetryValues';

// The JSON text of a value as an attribute holds it, parsed.
function parsed(value: unknown): unknown {
  expect(typeof value).toBe('string');
  return JSON.parse(value as string);
}

describe('capturedValue', () => {
  it('gives a string, a number and a boolean as they are, and anything else as its JSON text', () => {
    expect(capturedValue('awaiting stock')).toBe('awaiting stock');
    expect(capturedValue(3)).toBe(3);
    expect(capturedValue(false)).toBe(false);
    expect(capturedValue(null)).toBe('null');
    expect(capturedValue({ id: 3, items: ['kettle'] })).toBe('{"id":3,"items":["kettle"]}');
    expect(capturedValue(['a', 'b'])).toBe('["a","b"]');
    expect(capturedValue(10n ** 20n)).toBe('100000000000000000000');
    expect(capturedValue({ at: new Date('2026-12-21T10:00:00.000Z') })).toBe('{"at":"2026-12-21T10:00:00.000Z"}');
  });

  it('gives nothing for what JSON writes as nothing, or cannot write', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(capturedValue(undefined)).toBeUndefined();
    expect(capturedValue(() => 1)).toBeUndefined();
    expect(capturedValue(cyclic)).toBeUndefined();
  });

  it('gives a binary value, at any depth, by its type and size, never byte by byte', () => {
    expect(capturedValue(Buffer.from('hello'))).toBe('‹binary 5 bytes›');
    expect(capturedValue(new Blob(['%PDF-1.7'], { type: 'application/pdf' }))).toBe(
      '‹binary application/pdf, 8 bytes›',
    );
    expect(parsed(capturedValue({ file: new Uint8Array(48_213), name: 'invoice.pdf' }))).toEqual({
      file: '‹binary 48213 bytes›',
      name: 'invoice.pdf',
    });
  });

  it("masks the script's secrets in every string, at any depth, before the value is written, so JSON's escapes can't hide one", () => {
    const secrets = new Secrets(['pa"ss\\word', 'hunter2']);
    expect(capturedValue('token hunter2', { secrets })).toBe(`token ${SECRET_MASK}`);
    const written = capturedValue({ login: { password: 'pa"ss\\word', note: ['hunter2!'] }, id: 1 }, { secrets });
    expect(written).not.toMatch(/pa\\"ss/);
    expect(parsed(written)).toEqual({ login: { password: SECRET_MASK, note: [`${SECRET_MASK}!`] }, id: 1 });
  });

  it("masks the script's secrets in the names of entries, and a number whose text is one", () => {
    const secrets = new Secrets(['hunter2', '4111']);
    const value = { tokens: { 'key hunter2': 'value' }, pin: 4111, count: 41110, list: [4111, 2] };
    expect(parsed(capturedValue(value, { secrets }))).toEqual({
      tokens: { [`key ${SECRET_MASK}`]: 'value' },
      pin: SECRET_MASK,
      count: 41110,
      list: [SECRET_MASK, 2],
    });
    expect(capturedValue(4111, { secrets })).toBe(SECRET_MASK);
    expect(tracedValue(4111, { secrets })).toBe(SECRET_MASK);
    expect(tracedValue({ hunter2: 1 }, { secrets })).toBe(`{"${SECRET_MASK}":1}`);
    expect(tracedValue([4111, 2], { secrets })).toBe(`["${SECRET_MASK}",2]`);
  });

  it('keeps what a component masked by schema as it is', () => {
    expect(parsed(capturedValue({ card: SENSITIVE_MASK, id: 3 }))).toEqual({ card: SENSITIVE_MASK, id: 3 });
  });

  describe('cuts', () => {
    it('a string at a character, with …, to the length', () => {
      expect(capturedValue('x'.repeat(5000))).toBe(`${'x'.repeat(TELEMETRY_VALUE_LENGTH - 1)}…`);
      expect(capturedValue('abcdef', { length: 4 })).toBe('abc…');
      // Never between the two halves of a character.
      expect(capturedValue('ab😀cd', { length: 4 })).toBe('ab…');
    });

    it('a number or a boolean never', () => {
      expect(capturedValue(123_456_789, { length: 3 })).toBe(123_456_789);
    });

    it('to the smaller of the length it is given and 4096', () => {
      expect(capturedValue('x'.repeat(5000), { length: 10_000 })).toHaveLength(TELEMETRY_VALUE_LENGTH);
    });

    it('a list by its structure, to valid JSON that says how many items were left out', () => {
      const items = Array.from({ length: 200 }, (_, index) => `item ${index}`);
      const written = capturedValue(items, { length: 100 }) as string;
      expect(written.length).toBeLessThanOrEqual(100);
      const list = parsed(written) as string[];
      const kept = list.slice(0, -1);
      // The first items, the last of them cut if it didn't fit whole.
      expect(kept.slice(0, -1)).toEqual(items.slice(0, kept.length - 1));
      expect(items[kept.length - 1]?.startsWith((kept.at(-1) ?? '').replace(/…$/, ''))).toBe(true);
      expect(list.at(-1)).toBe(`… ${200 - kept.length} more`);
    });

    it('an object by its structure, with an entry that says how many entries were left out', () => {
      const value = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`key${index}`, index]));
      const written = capturedValue(value, { length: 80 }) as string;
      expect(written.length).toBeLessThanOrEqual(80);
      const object = parsed(written) as Record<string, unknown>;
      const kept = Object.keys(object).filter((key) => key !== '…');
      expect(kept).toEqual(Object.keys(value).slice(0, kept.length));
      expect(object['…']).toBe(`${50 - kept.length} more`);
    });

    it('a long string inside a value, with …, keeping its text valid JSON', () => {
      const written = capturedValue({ id: 3, note: 'y'.repeat(500), tail: 'z'.repeat(20) }, { length: 60 }) as string;
      expect(written.length).toBeLessThanOrEqual(60);
      const object = parsed(written) as { id: number; note: string };
      expect(object.id).toBe(3);
      expect(object.note).toMatch(/^y+…$/);
      expect(object).toHaveProperty(['…'], '1 more');
    });

    it('a string full of escapes, counting what JSON writes', () => {
      const written = capturedValue({ text: '"\n'.repeat(100) }, { length: 50 }) as string;
      expect(written.length).toBeLessThanOrEqual(50);
      expect((parsed(written) as { text: string }).text).toMatch(/^("\n)+"?…$/);
    });

    it('nested values, at every depth', () => {
      const value = { order: { lines: Array.from({ length: 30 }, (_, index) => ({ sku: `sku-${index}`, n: index })) } };
      const written = capturedValue(value, { length: 120 }) as string;
      expect(written.length).toBeLessThanOrEqual(120);
      const lines = (parsed(written) as { order: { lines: unknown[] } }).order.lines;
      expect(lines[0]).toEqual({ sku: 'sku-0', n: 0 });
      expect(lines.at(-1)).toMatch(/^… \d+ more$/);
    });

    it('nothing that fits', () => {
      expect(capturedValue({ id: 3 }, { length: 10 })).toBe('{"id":3}');
    });

    it('to nothing when not even the mark of what was left out fits', () => {
      expect(capturedValue(['a long item', 'another'], { length: 5 })).toBeUndefined();
    });
  });
});

describe('tracedValue', () => {
  it('converts as a session value: a string, a number or a boolean as it is, a list of one as a list, and anything else as its JSON text', () => {
    expect(tracedValue('Kettle')).toBe('Kettle');
    expect(tracedValue(3)).toBe(3);
    expect(tracedValue(true)).toBe(true);
    expect(tracedValue(['a', 'b'])).toEqual(['a', 'b']);
    expect(tracedValue([1, 2])).toEqual([1, 2]);
    expect(tracedValue([1, 'a'])).toBe('[1,"a"]');
    expect(tracedValue({ id: 3 })).toBe('{"id":3}');
  });

  it('gives nothing for undefined, null, NaN and a function', () => {
    expect(tracedValue(undefined)).toBeUndefined();
    expect(tracedValue(null)).toBeUndefined();
    expect(tracedValue(Number.NaN)).toBeUndefined();
    expect(tracedValue(() => 1)).toBeUndefined();
  });

  it("masks the script's secrets, and cuts, as a captured value", () => {
    const secrets = new Secrets(['hunter2']);
    expect(tracedValue('key hunter2', { secrets })).toBe(`key ${SECRET_MASK}`);
    expect(tracedValue(['hunter2'], { secrets })).toEqual([SECRET_MASK]);
    expect(tracedValue('x'.repeat(10), { length: 5 })).toBe('xxxx…');
  });

  it('gives a list too long as its JSON text, cut by its structure', () => {
    const written = tracedValue(
      Array.from({ length: 100 }, (_, index) => index),
      { length: 40 },
    );
    expect(typeof written).toBe('string');
    expect((written as string).length).toBeLessThanOrEqual(40);
    expect((parsed(written) as unknown[]).at(-1)).toMatch(/^… \d+ more$/);
  });
});

describe('tracedAttributes', () => {
  it('gives each value as tessere.telemetry.<name>, and nothing for one that writes nothing', () => {
    expect(tracedAttributes({ order: 3, stage: 'awaiting stock', missing: undefined, none: null })).toEqual({
      'tessere.telemetry.order': 3,
      'tessere.telemetry.stage': 'awaiting stock',
    });
  });
});

describe('capturedAttributes', () => {
  it('gives each value under its name, written', () => {
    expect(
      capturedAttributes([
        ['tessere.params', { id: 3 }],
        ['tessere.result', undefined],
      ]),
    ).toEqual({ 'tessere.params': '{"id":3}' });
  });

  it('keeps to 32 attributes by default, the first captured first, and counts what it leaves out', () => {
    const entries = Array.from({ length: 40 }, (_, index) => [`a${index}`, index] as const);
    const attributes = capturedAttributes(entries);
    expect(Object.keys(attributes)).toHaveLength(CAPTURE_BUDGET.attributes + 1);
    expect(attributes.a0).toBe(0);
    expect(attributes.a31).toBe(31);
    expect(attributes).not.toHaveProperty('a32');
    expect(attributes['tessere.capture.dropped']).toBe(8);
  });

  it('keeps to the count it is given', () => {
    expect(
      capturedAttributes(
        [
          ['a', 1],
          ['b', 2],
        ],
        { attributes: 1 },
      ),
    ).toEqual({ a: 1, 'tessere.capture.dropped': 1 });
  });

  it('keeps to 32 KiB of text by default, leaving out what would pass it, but not what fits after', () => {
    const big = 'x'.repeat(4000);
    const entries: [string, unknown][] = Array.from({ length: 9 }, (_, index) => [`big${index}`, big]);
    entries.push(['small', 'ok']);
    const attributes = capturedAttributes(entries);
    // Eight of 4000 characters fit within 32768; the ninth doesn't, and the small one does.
    expect(Object.keys(attributes).filter((name) => name.startsWith('big'))).toHaveLength(8);
    expect(attributes.small).toBe('ok');
    expect(attributes['tessere.capture.dropped']).toBe(1);
  });

  it('adds no count when nothing is left out', () => {
    expect(capturedAttributes([['a', 1]])).not.toHaveProperty(['tessere.capture.dropped']);
  });

  it("masks the script's secrets and cuts each value", () => {
    expect(
      capturedAttributes([['tessere.output', { token: 'hunter2', note: 'x'.repeat(100) }]], {
        secrets: new Secrets(['hunter2']),
        length: 50,
      })['tessere.output'],
    ).toMatch(new RegExp(`^\\{"token":"${SECRET_MASK}","note":"x+…"\\}$`));
  });
});

describe('CapturedList', () => {
  it('stays a list of strings, each masked for the secrets', () => {
    expect(capturedValue(new CapturedList(['r-1', 'token hunter2']), { secrets: new Secrets(['hunter2']) })).toEqual([
      'r-1',
      `token ${SECRET_MASK}`,
    ]);
  });

  it('gives nothing for an empty list', () => {
    expect(capturedValue(new CapturedList([]))).toBeUndefined();
  });

  it('keeps within the length, cutting a string and marking those left out', () => {
    expect(capturedValue(new CapturedList(['a'.repeat(30), 'b', 'c']), { length: 30 })).toEqual([
      `${'a'.repeat(21)}…`,
      '… 2 more',
    ]);
    expect(capturedValue(new CapturedList(['abc', 'x'.repeat(40)]), { length: 20 })).toEqual([
      'abc',
      `${'x'.repeat(16)}…`,
    ]);
    expect(capturedValue(new CapturedList(['abc', 'x'.repeat(40), 'y']), { length: 20 })).toEqual(['abc', '… 2 more']);
    expect(capturedValue(new CapturedList(['ab', 'cd']), { length: 10 })).toEqual(['ab', 'cd']);
  });
});

describe('sessionTelemetry', () => {
  it("gives the session's id and each of its values, written as a traced value is, in its order", () => {
    const session = Object.freeze({
      id: 'f3c1',
      requestId: 'r-1',
      attempt: 2,
      vip: true,
      tags: ['a', 'b'],
      customer: { id: 7 },
      none: null,
    });
    const { attributes, dropped } = sessionTelemetry(session);
    expect(Object.entries(attributes)).toEqual([
      ['tessere.session.id', 'f3c1'],
      ['tessere.session.requestId', 'r-1'],
      ['tessere.session.attempt', 2],
      ['tessere.session.vip', true],
      ['tessere.session.tags', ['a', 'b']],
      ['tessere.session.customer', '{"id":7}'],
    ]);
    expect(dropped).toEqual([]);
    expect(Object.isFrozen(attributes)).toBe(true);
  });

  it("masks the script's secrets and cuts each value", () => {
    const secrets = new Secrets(['s3cr3t-token']);
    const { attributes } = sessionTelemetry(
      { id: 'f3c1', token: 'Bearer s3cr3t-token', note: 'x'.repeat(100) },
      { secrets, length: 20 },
    );
    expect(attributes['tessere.session.token']).toBe(`Bearer ${SECRET_MASK}`);
    expect(attributes['tessere.session.note']).toBe(`${'x'.repeat(19)}…`);
    expect(attributes['tessere.session.id']).toBe('f3c1');
  });

  it('keeps 16 values, the first first, and names those it leaves out', () => {
    const values = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`v${index}`, index]));
    const { attributes, dropped } = sessionTelemetry({ id: 'f3c1', ...values });
    expect(SESSION_BUDGET.values).toBe(16);
    expect(Object.keys(attributes)).toHaveLength(17);
    expect(attributes['tessere.session.v15']).toBe(15);
    expect(dropped).toEqual([
      'tessere.session.v16',
      'tessere.session.v17',
      'tessere.session.v18',
      'tessere.session.v19',
    ]);
  });

  it('keeps 4 KiB of text, leaving out what would pass it, but not what fits after', () => {
    const { attributes, dropped } = sessionTelemetry({
      id: 'f3c1',
      first: 'a'.repeat(3000),
      second: 'b'.repeat(2000),
      third: 'c'.repeat(1000),
    });
    expect(SESSION_BUDGET.size).toBe(4096);
    expect(Object.keys(attributes)).toEqual(['tessere.session.id', 'tessere.session.first', 'tessere.session.third']);
    expect(dropped).toEqual(['tessere.session.second']);
  });
});
