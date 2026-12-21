import { describe, expect, it } from '@jest/globals';
import { SECRET_MASK } from './Debugger';
import { Secrets } from './Secrets';

describe('the secrets of a script', () => {
  it('masks each secret wherever it appears, the longest first', () => {
    const secrets = new Secrets(['abc', 'abcdef', '', 'abc']);
    expect(secrets.mask('key abcdef, then abc and abcabc')).toBe(
      `key ${SECRET_MASK}, then ${SECRET_MASK} and ${SECRET_MASK}${SECRET_MASK}`,
    );
    expect(secrets.mask('nothing here')).toBe('nothing here');
  });

  it('masks a secret whatever its length', () => {
    expect(new Secrets(['7']).mask('order 17')).toBe(`order 1${SECRET_MASK}`);
  });

  it("masks the strings of a value at any depth, but not the names of its entries, which are the protocol's", () => {
    const secrets = new Secrets(['hunter2']);
    expect(secrets.deep({ hunter2: ['a hunter2', { text: 'hunter2' }, 3, null], ok: true })).toEqual({
      hunter2: [`a ${SECRET_MASK}`, { text: SECRET_MASK }, 3, null],
      ok: true,
    });
  });

  it('masks the names of entries too, and a number whose text is a secret, for a value written whole', () => {
    const secrets = new Secrets(['hunter2', '4111']);
    expect(secrets.deep({ hunter2: [4111, 41110, 'a hunter2'], pin: 4111 }, { whole: true })).toEqual({
      [SECRET_MASK]: [SECRET_MASK, 41110, `a ${SECRET_MASK}`],
      pin: SECRET_MASK,
    });
  });

  it('leaves everything as it is without secrets', () => {
    const value = { text: 'anything' };
    expect(new Secrets([]).deep(value)).toBe(value);
  });
});
